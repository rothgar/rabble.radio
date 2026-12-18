package radio.rabble.android

import android.Manifest
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat
import io.livekit.android.AudioOptions
import io.livekit.android.AudioType
import io.livekit.android.ConnectOptions
import io.livekit.android.LiveKit
import io.livekit.android.LiveKitOverrides
import io.livekit.android.events.RoomEvent
import io.livekit.android.events.collect
import io.livekit.android.room.Room
import io.livekit.android.room.participant.Participant
import io.livekit.android.room.track.RemoteAudioTrack
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import livekit.org.webrtc.PeerConnection
import org.json.JSONObject
import radio.rabble.android.data.ApiException
import radio.rabble.android.data.Diagnostics
import radio.rabble.android.data.JoinResponse
import radio.rabble.android.data.MicPreference
import radio.rabble.android.data.PublicHost
import radio.rabble.android.data.Show
import radio.rabble.android.data.UserSummary
import radio.rabble.android.ui.RoomMember
import radio.rabble.android.ui.RoomState

private const val STAGE_POLL_MS = 4000L

/**
 * What a `space_updated` data message carries, after the `has()`/`isNull()`
 * checks that distinguish "field absent" from "field cleared" (extracted so
 * the parsing is testable without a live Room). `host` is set
 * separately, from a `host_changed` message, and applied through the same
 * patch mechanism.
 */
data class ShowPatch(
    val title: String? = null,
    val descriptionSet: Boolean = false,
    val description: String? = null,
    val tags: List<String>? = null,
    val musicMoodSet: Boolean = false,
    val musicMood: String? = null,
    val musicOnStageSet: Boolean = false,
    val musicOnStage: Boolean = false,
    val saveToPdsSet: Boolean = false,
    val saveToPds: Boolean = false,
    val host: PublicHost? = null,
)

/** The one name-resolution chain for a host, shared by the notification, the join flow and ShowScreen's own invite dialog: a non-blank display name, else `@handle`, else the caller's fallback. */
fun hostDisplayName(host: PublicHost?, fallback: String): String =
    host?.displayName?.takeIf { it.isNotBlank() }
        ?: host?.handle?.takeIf { it.isNotBlank() }?.let { "@$it" }
        ?: fallback

fun applyShowPatch(show: Show, patch: ShowPatch): Show = show.copy(
    title = patch.title ?: show.title,
    description = if (patch.descriptionSet) patch.description else show.description,
    tags = patch.tags ?: show.tags,
    musicMood = if (patch.musicMoodSet) patch.musicMood else show.musicMood,
    musicOnStage = if (patch.musicOnStageSet) patch.musicOnStage else show.musicOnStage,
    saveToPds = if (patch.saveToPdsSet) patch.saveToPds else show.saveToPds,
    host = patch.host ?: show.host,
)

private fun parseShowPatch(msg: JSONObject): ShowPatch {
    val tags = msg.optJSONArray("tags")?.let { arr -> List(arr.length()) { arr.getString(it) } }
    return ShowPatch(
        title = if (msg.has("title")) msg.optString("title") else null,
        descriptionSet = msg.has("description"),
        description = if (msg.has("description") && !msg.isNull("description")) msg.optString("description") else null,
        tags = tags,
        musicMoodSet = msg.has("musicMood"),
        musicMood = if (msg.has("musicMood") && !msg.isNull("musicMood")) msg.optString("musicMood") else null,
        musicOnStageSet = msg.has("musicOnStage"),
        musicOnStage = msg.optBoolean("musicOnStage"),
        saveToPdsSet = msg.has("saveToPds"),
        saveToPds = msg.optBoolean("saveToPds"),
    )
}

/** One message off the room's data channel, already typed from its raw JSON. */
internal sealed interface RoomDataMessage {
    /**
     * [onAir] is null when the field was absent, so the caller can keep the
     * current value rather than default to false (a malformed message must
     * not flip every listener off-air). [reason] is `"duration_limit"`
     * when this end was the duration cap, whichever
     * client's countdown (or the cron backstop) actually ended it; null for
     * a normal manual end or a go-on-air.
     */
    data class OnAirChanged(val onAir: Boolean?, val reason: String? = null) : RoomDataMessage
    data class SpaceUpdated(val patch: ShowPatch) : RoomDataMessage
    data class StageRemoved(val identity: String) : RoomDataMessage
    data class StageInvite(val identity: String) : RoomDataMessage
    data class StageRoleChanged(val identity: String) : RoomDataMessage
    data class StageInviteDeclined(val identity: String) : RoomDataMessage
    data class Reaction(val did: String, val emoji: String) : RoomDataMessage
    /** `host` only; whether this came from the server (not a participant) is checked by the caller. */
    data class HostChanged(val host: PublicHost) : RoomDataMessage
    /** A co-host was removed or left; the caller checks it is addressed to them and came from the server. */
    data class CohostRemoved(val identity: String) : RoomDataMessage
    data object Unknown : RoomDataMessage
}

internal fun parseRoomDataMessage(raw: String): RoomDataMessage {
    val msg = runCatching { JSONObject(raw) }.getOrNull() ?: return RoomDataMessage.Unknown
    return when (msg.optString("type")) {
        "on_air_changed" -> RoomDataMessage.OnAirChanged(
            onAir = if (msg.has("onAir")) msg.optBoolean("onAir") else null,
            reason = msg.optString("reason").ifEmpty { null },
        )
        "space_updated" -> RoomDataMessage.SpaceUpdated(parseShowPatch(msg))
        "stage_removed" -> RoomDataMessage.StageRemoved(msg.optString("identity"))
        "stage_invite" -> RoomDataMessage.StageInvite(msg.optString("identity"))
        "stage_role_changed" -> RoomDataMessage.StageRoleChanged(msg.optString("identity"))
        "stage_invite_declined" -> RoomDataMessage.StageInviteDeclined(msg.optString("identity"))
        "reaction" -> RoomDataMessage.Reaction(did = msg.optString("did"), emoji = msg.optString("emoji", "❤️"))
        "host_changed" -> msg.optJSONObject("host")?.let { RoomDataMessage.HostChanged(PublicHost.fromJson(it)) } ?: RoomDataMessage.Unknown
        "cohost_removed" -> RoomDataMessage.CohostRemoved(msg.optString("identity"))
        else -> RoomDataMessage.Unknown
    }
}

/** A LiveKit participant distilled to what [buildRoomMembers] needs, so the mapping is testable without a real Room. */
internal data class ParticipantSnapshot(
    val identity: String,
    val isLocal: Boolean,
    /** The SDK's own display name for the participant, if it set one. */
    val name: String?,
    val canPublish: Boolean,
    val speaking: Boolean,
    val micOn: Boolean,
    val handRaised: Boolean,
    val hasAudioPublication: Boolean,
)

internal data class RoomMembersResult(
    val members: List<RoomMember>,
    val anonymousListeners: Int,
    val remoteAudio: Boolean,
)

/**
 * Whether a participant reads as on-stage. Right after joining, LiveKit can report a
 * `permissions` object that is already present but still has `canPublish = false` while it
 * finishes syncing (`REVIEW.md`, the same window iOS guards against in `ShowModel.swift`), so
 * for the local participant the join role is OR'd in rather than only used as a fallback when
 * `permissions` is entirely absent.
 */
internal fun participantCanPublish(sdkCanPublish: Boolean?, isLocal: Boolean, role: String): Boolean =
    if (isLocal) (sdkCanPublish ?: false) || role != "audience" else sdkCanPublish ?: false

/**
 * Whether [identity] still holds a host seat in [show] — the show's host or an
 * accepted co-host. Used to verify a `cohost_removed` signal
 * against the server before demoting, so a forged packet can't knock a real
 * host out of the host UI.
 */
internal fun isStillHostOf(show: Show, identity: String): Boolean =
    show.host.did == identity || show.coHosts.any { it.did == identity }

/**
 * The signed-in (DID) participants currently speaking, sorted so the same
 * set always compares equal regardless of participant order. Anonymous
 * participants have no DID and are left out (mirrors the web reporter,
 * issue #1060).
 */
internal fun activeSpeakerDids(snapshots: List<ParticipantSnapshot>): List<String> =
    snapshots.filter { it.speaking && it.identity.startsWith("did:") }
        .map { it.identity }
        .sorted()

/**
 * The role a person drops to once a confirmed `cohost_removed` clears their
 * host state. They keep the stage (and its mute/step-down controls) as a
 * `speaker` when they still hold a seat, and are demoted to `audience` only
 * when the seat is gone too.
 */
internal fun roleAfterCohostRemoval(stillHoldsSeat: Boolean): String =
    if (stillHoldsSeat) "speaker" else "audience"

/**
 * Applies a confirmed co-host removal to [state], but only if the connected
 * room is still the show the removal was for. The check runs at the moment
 * of the write, not before the stage-status fetch that precedes it: that
 * fetch is an await, the user can switch rooms while it is in flight, and a
 * stale result must not demote a different room we have since joined.
 */
internal fun applyCohostRemoval(
    state: RoomState.Connected,
    showId: String,
    stillHoldsSeat: Boolean,
): RoomState.Connected {
    if (state.showId != showId) return state
    return state.copy(
        join = state.join.copy(role = roleAfterCohostRemoval(stillHoldsSeat)),
        removedAsCoHost = true,
    )
}

/**
 * Whether a `cohost_removed` signal is worth acting on at all. It must come
 * from the server (a null sender), name us, and we must currently be a host —
 * the owner, an accepted co-host in the roster, or hosting in the room. A
 * stage speaker or a plain listener was never a co-host, so a forged packet
 * naming them (a departed participant's in-flight message also resolves to a
 * null sender) must not knock them out of their seat.
 */
internal fun shouldVerifyCohostRemoval(
    senderIsServer: Boolean,
    signalIdentity: String,
    joinIdentity: String,
    isHost: Boolean,
): Boolean = senderIsServer && signalIdentity == joinIdentity && isHost

/**
 * Whether [identity] is an accepted co-host of the show the session is
 * currently in. The roster is only trusted for the show it was loaded for
 * ([rosterShowId]); a roster left over from a different show must not grant
 * host recognition here, or a co-host of one show could be treated as a
 * co-host of another and a forged `cohost_removed` would pass the gate.
 */
internal fun isCoHostOfCurrentShow(
    rosterShowId: String?,
    currentShowId: String?,
    roster: Set<String>,
    identity: String,
): Boolean = rosterShowId != null && rosterShowId == currentShowId && roster.contains(identity)

/** Rebuilds the member list from a snapshot of the LiveKit room plus the profile cache (extracted from ShowScreen so it survives a composable unmount). */
internal fun buildRoomMembers(
    participants: List<ParticipantSnapshot>,
    hostDid: String?,
    profiles: Map<String, UserSummary>,
    join: JoinResponse,
    fallbackName: String,
): RoomMembersResult {
    var anonymous = 0
    val members = participants.mapNotNull { p ->
        if (p.identity.startsWith("anon:")) {
            anonymous++
            return@mapNotNull null
        }
        if (p.isLocal && join.anonymous) return@mapNotNull null
        val profile = profiles[p.identity]
        val name = profile?.displayName?.takeIf { it.isNotBlank() }
            ?: profile?.handle?.let { "@$it" }
            ?: (if (p.isLocal) join.displayName ?: "@${join.handle}" else p.name?.takeIf { it.isNotBlank() })
            ?: fallbackName
        RoomMember(
            identity = p.identity,
            name = name,
            avatarUrl = profile?.avatarUrl ?: if (p.isLocal) join.avatarUrl else null,
            isHost = p.identity == hostDid,
            onStage = p.canPublish,
            speaking = p.speaking,
            micOn = p.micOn,
            isLocal = p.isLocal,
            handRaised = !p.canPublish && p.handRaised,
            // Unlike name/avatar, the local participant's own badge is never
            // read from the bulk profile cache, even once it lands: a
            // cross-surface mismatch between the two resolvers would leak
            // which admin is masked as a paid tier (REVIEW.md, SpaceRoom
            // mergedProfiles note).
            planBadge = if (p.isLocal) join.planBadge else profile?.planBadge,
        )
    }.sortedWith(compareByDescending<RoomMember> { it.isHost }.thenByDescending { it.onStage }.thenBy { it.name })
    val remoteAudio = participants.any { !it.isLocal && it.hasAudioPublication }
    return RoomMembersResult(members = members, anonymousListeners = anonymous, remoteAudio = remoteAudio)
}

/**
 * Mirrors SpaceRoom.tsx's FALLBACK_MAX_SHOW_MINUTES: the duration cap
 * a client that never learned the host's actual limit assumes
 * for the "reached its N-minute limit" message, duplicated rather than
 * fetched from the server since this fires from a locally-reasoned state
 * change.
 */
private const val FALLBACK_MAX_SHOW_MINUTES = 75

/** Parses an ISO-8601 instant (`endsAt`) to epoch millis, or null for an absent, off-air or unlimited value. */
internal fun parseIsoMillis(iso: String?): Long? =
    iso?.let { runCatching { java.time.Instant.parse(it).toEpochMilli() }.getOrNull() }

/**
 * What `limitReachedMinutes` becomes after an on-air transition (extracted
 * for testing without a live Room, following the session's pattern): going
 * back on air clears it; ending with `reason ==
 * "duration_limit"` sets it, falling back to the default cap if this
 * client never learned the host's own; anything else leaves it alone.
 */
internal fun nextLimitReachedMinutes(current: Int?, maxShowMinutes: Int?, nextOnAir: Boolean, reason: String?): Int? = when {
    nextOnAir -> null
    reason == "duration_limit" -> maxShowMinutes ?: FALLBACK_MAX_SHOW_MINUTES
    else -> current
}

/**
 * The anonymous listener's five-minute budget (issue #865) as of a
 * on-air/off-air transition. [endsAtMillis] is the epoch millis the budget
 * runs out, or null when there is no countdown to run (not an anonymous
 * listener, or off air). [offAirSinceMillis] records when the show last went
 * off air so the next on-air transition can push the deadline forward by the
 * gap — the budget is only metered while on air (matching the server, which
 * closes the listener's listen interval when the show goes off air), so no
 * budget is used during the gap and the countdown must not run down in it.
 * [nowMillis] is injected so the result is testable without a live clock.
 */
internal data class AnonBudget(
    val endsAtMillis: Long?,
    val offAirSinceMillis: Long?,
)

internal fun anonBudget(
    anonymous: Boolean,
    budgetSeconds: Int?,
    prevOnAir: Boolean,
    nextOnAir: Boolean,
    prevEndsAtMillis: Long?,
    prevOffAirSinceMillis: Long?,
    nowMillis: Long,
): AnonBudget {
    if (!anonymous || budgetSeconds == null) return AnonBudget(null, null)
    val budgetMillis = budgetSeconds * 1000L
    return when {
        // Went on air this transition.
        nextOnAir && !prevOnAir -> {
            val endsAt = when {
                // Resuming after an off-air gap: push the frozen deadline
                // forward by the gap — no budget was metered while off air, so
                // the run-out slips by exactly the gap rather than restarting
                // from the full join-time budget.
                prevEndsAtMillis != null && prevOffAirSinceMillis != null ->
                    prevEndsAtMillis + (nowMillis - prevOffAirSinceMillis)
                // A deadline already exists but we have no off-air marker to
                // advance it by; keep it rather than restart from full budget.
                prevEndsAtMillis != null -> prevEndsAtMillis
                // First time on air: the full budget runs from now.
                else -> nowMillis + budgetMillis
            }
            AnonBudget(endsAt, null)
        }
        // Already on air: the deadline is a fixed instant, keep it (or (re)start
        // it if a reconnect dropped it).
        nextOnAir -> AnonBudget(prevEndsAtMillis ?: nowMillis + budgetMillis, null)
        // Went off air this transition: freeze the deadline and record when,
        // so the next on-air transition can advance it by the gap.
        prevOnAir -> AnonBudget(prevEndsAtMillis, nowMillis)
        // Off air and staying off air: nothing changes.
        else -> AnonBudget(prevEndsAtMillis, prevOffAirSinceMillis)
    }
}

/** Picks the foreground service type a connected session needs: speakers and the host capture the mic, everyone else only plays audio. */
internal fun foregroundServiceTypeFor(publishing: Boolean): Int =
    if (publishing) {
        android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
    } else {
        android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
    }

/**
 * Owns the LiveKit [Room] connection, its event collector and the stage poll
 * at application scope, so switching apps or locking the phone
 * no longer tears the room down the way `remember`/`DisposableEffect` in
 * ShowScreen used to. A [RoomForegroundService] keeps the process and the
 * audio session alive for as long as this holder is connected; [setScreenCallbacks]
 * is how ShowScreen is told about a cosmetic update or a reaction only while
 * it is on screen, so one missed while backgrounded is simply not replayed —
 * the next `GET /spaces/<id>` on remount picks the title back up.
 */
class RoomHolder(private val app: RabbleApp) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val _state = MutableStateFlow<RoomState>(RoomState.Idle)
    val state: StateFlow<RoomState> = _state.asStateFlow()

    private var lkRoom: Room? = null
    private var roomCallMode = false
    private var eventJob: Job? = null
    private var pollJob: Job? = null
    private var joinJob: Job? = null
    private var currentShowId: String? = null
    private var hostDid: String? = null
    // The show's accepted co-hosts, pushed by the screen that holds the loaded
    // show. Lets the cohost_removed gate recognise a co-host whose join role is
    // not yet "host" (e.g. promoted while already connected) without a refetch.
    // Tied to the show it was loaded for ([coHostDidsShowId]) so a roster left
    // over from a different show can never grant host recognition here.
    private var coHostDids: Set<String> = emptySet()
    private var coHostDidsShowId: String? = null
    private var lastReportedSpeakers: List<String>? = null
    private var profiles: Map<String, UserSummary> = emptyMap()
    private var sessionTitle: String = ""
    private var sessionHostName: String = ""
    private var outputMuted = false

    // Which show ShowScreen registered these for, and the callbacks
    // themselves: a screen for show B must never receive show A's cosmetic
    // patch, reaction or setOnAir result just because it happened to be the
    // last screen mounted while the holder was still connected to A (the
    // single app-wide session has one callback slot, but that slot's owner
    // and the holder's currently connected show can differ for a moment).
    // Dispatch below is gated on callbackShowId ==
    // currentShowId, not just on the callback being non-null.
    private var callbackShowId: String? = null
    private var onShowPatchCb: ((ShowPatch) -> Unit)? = null
    private var onReactionCb: ((emoji: String, identity: String) -> Unit)? = null
    private var onShowUpdatedCb: ((Show) -> Unit)? = null

    /** ShowScreen calls this once while mounted, for its own [showId]. */
    fun setScreenCallbacks(
        showId: String,
        onShowPatch: ((ShowPatch) -> Unit)?,
        onReaction: ((emoji: String, identity: String) -> Unit)?,
        onShowUpdated: ((Show) -> Unit)?,
    ) {
        callbackShowId = showId
        onShowPatchCb = onShowPatch
        onReactionCb = onReaction
        onShowUpdatedCb = onShowUpdated
    }

    /** ShowScreen calls this on dispose, for the same [showId] it registered with. */
    fun clearScreenCallbacks(showId: String) {
        if (callbackShowId != showId) return
        callbackShowId = null
        onShowPatchCb = null
        onReactionCb = null
        onShowUpdatedCb = null
    }

    /**
     * The accepted co-hosts of [showId], pushed by the screen that loaded that
     * show. Lets the cohost_removed gate recognise a co-host whose join role is
     * not yet "host" (e.g. promoted while already connected) without an extra
     * refetch. The roster is remembered together with the show it came from so
     * it is only trusted while that show is the one we are connected to.
     */
    fun setCoHostDids(showId: String, dids: Set<String>) {
        coHostDids = dids
        coHostDidsShowId = showId
    }

    private fun notifyShowPatch(patch: ShowPatch) {
        if (callbackShowId == currentShowId) onShowPatchCb?.invoke(patch)
    }

    private fun notifyReaction(emoji: String, identity: String) {
        if (callbackShowId == currentShowId) onReactionCb?.invoke(emoji, identity)
    }

    private fun notifyShowUpdated(show: Show) {
        if (callbackShowId == currentShowId) onShowUpdatedCb?.invoke(show)
    }

    fun hasMicPermission(): Boolean =
        ContextCompat.checkSelfPermission(app, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    fun updateConnected(transform: (RoomState.Connected) -> RoomState.Connected) {
        (_state.value as? RoomState.Connected)?.let { _state.value = transform(it) }
    }

    fun joinShow(
        showId: String,
        title: String,
        hostName: String,
        hostDid: String?,
        showIsLive: Boolean,
        showScheduled: Boolean,
        requestMicPermission: () -> Unit,
    ) {
        // One application-wide session: joining a different
        // show than whatever this holder already holds — connected, still
        // joining, or failed — tears that one down first, cancelling its
        // own in-flight join too, so its audio and notification never keep
        // running under a different show's screen.
        if (currentShowId != null && currentShowId != showId) {
            joinJob?.cancel()
            lkRoom?.disconnect()
            stopSession()
        }
        currentShowId = showId
        this.hostDid = hostDid
        sessionTitle = title
        sessionHostName = hostName
        _state.value = RoomState.Joining(showId)
        joinJob = scope.launch {
            try {
                val join = app.api.join(showId)
                val onStage = join.role != "audience"
                // A host who last left their mic off (saved preference)
                // stays muted here too: no permission prompt either,
                // since nothing is about to auto-enable.
                if (onStage && MicPreference.isEnabled(app) && !hasMicPermission()) requestMicPermission()
                connectWith(showId, join, enableMic = onStage, showIsLive = showIsLive, showScheduled = showScheduled)
                startStagePoll(showId)
            } catch (e: ApiException) {
                _state.value = RoomState.Failed(showId, e.message ?: e.code, code = e.code, resetsAt = e.resetsAt)
                Diagnostics.event("room_failed", e.message ?: e.code)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val message = e.message ?: app.getString(R.string.show_error_connect)
                _state.value = RoomState.Failed(showId, message)
                Diagnostics.event("room_failed", message)
            }
        }
    }

    fun leave() {
        currentShowId = null
        joinJob?.cancel()
        lkRoom?.disconnect()
        stopSession()
        _state.value = RoomState.Idle
    }

    /**
     * The audience's own weekly-listen-limit countdown just
     * reached zero: disconnect the same as [leave], but land on the refused-
     * join message a fresh join would get, with the reset time, instead of
     * [RoomState.Idle] (mirrors SpaceRoom.tsx's handleListenLimitReached).
     */
    fun leaveForListenLimit(showId: String, message: String, resetsAt: String?) {
        if (currentShowId != showId) return
        currentShowId = null
        joinJob?.cancel()
        lkRoom?.disconnect()
        stopSession()
        _state.value = RoomState.Failed(showId, message, code = "weekly_listen_limit", resetsAt = resetsAt)
    }

    /**
     * The anonymous listener's five-minute budget (issue #865) just ran out:
     * disconnect the same as [leaveForListenLimit], but land on the
     * sign-in-prompt state a refused join would, so the listener can sign in
     * to keep listening rather than being dropped to a generic error.
     */
    fun leaveForAnonLimit(showId: String, message: String) {
        if (currentShowId != showId) return
        currentShowId = null
        joinJob?.cancel()
        lkRoom?.disconnect()
        stopSession()
        _state.value = RoomState.Failed(showId, message, code = "anonymous_limit")
    }

    fun onMicPermissionGranted() {
        val current = _state.value as? RoomState.Connected ?: return
        if (current.micOn) return
        scope.launch {
            lkRoom?.localParticipant?.setMicrophoneEnabled(true)
            updateConnected { it.copy(micOn = true) }
            updateForegroundService()
            // The deferred half of a deliberate toggleMic() unmute (permission
            // was missing, now granted): the preference must be written here
            // too, not just in toggleMic's own direct path.
            MicPreference.setEnabled(app, true)
        }
    }

    fun toggleMic(requestMicPermission: () -> Unit) {
        val current = _state.value as? RoomState.Connected ?: return
        if (!current.micOn && !hasMicPermission()) {
            requestMicPermission()
            return
        }
        scope.launch {
            val next = !current.micOn
            lkRoom?.localParticipant?.setMicrophoneEnabled(next)
            updateConnected { it.copy(micOn = next) }
            updateForegroundService()
            MicPreference.setEnabled(app, next)
        }
    }

    /** Audience: ask to speak. */
    fun toggleHand() {
        val current = _state.value as? RoomState.Connected ?: return
        if (current.join.anonymous || current.join.role != "audience") return
        val next = !current.handRaised
        updateConnected { it.copy(handRaised = next) }
        lkRoom?.localParticipant?.updateAttributes(mapOf("hand" to if (next) "1" else ""))
        Diagnostics.event("hand", if (next) "raised" else "lowered")
    }

    /** Host: invite an audience member to the stage. */
    fun invite(showId: String, identity: String) {
        updateConnected { it.copy(invited = it.invited + identity, notice = null) }
        scope.launch {
            try {
                app.api.inviteToStage(showId, identity)
            } catch (e: Exception) {
                updateConnected {
                    it.copy(invited = it.invited - identity, notice = e.message ?: app.getString(R.string.show_error_invite))
                }
            }
        }
    }

    /**
     * Host: block a listener. [scope] is `"show"` (this show
     * only) or `"network"` (also block on Bluesky / all AT apps). The server
     * kicks them from the room, so LiveKit drops them and they fall out of
     * the member list on their own — no local bookkeeping needed on success.
     */
    fun block(showId: String, identity: String, blockScope: String) {
        scope.launch {
            try {
                app.api.blockListener(showId, identity, blockScope)
            } catch (e: Exception) {
                updateConnected { it.copy(notice = e.message ?: app.getString(R.string.show_error_block)) }
            }
        }
    }

    /**
     * `leave`: step down from the stage, reconnecting with an audience
     * token. `accept`/`decline`: answer a pending stage invite.
     */
    fun stage(showId: String, action: String, requestMicPermission: () -> Unit) {
        val current = _state.value as? RoomState.Connected ?: return
        updateConnected { it.copy(stageBusy = true, notice = null) }
        scope.launch {
            try {
                val result = app.api.stageAction(showId, action)
                val token = result.token
                val wsUrl = result.wsUrl
                if (token != null && wsUrl != null) {
                    val role = result.role ?: "audience"
                    val goingOnStage = role != "audience"
                    val autoEnableMic = goingOnStage && action != "accept"
                    if (autoEnableMic && !hasMicPermission()) requestMicPermission()
                    lkRoom?.disconnect()
                    connectWith(showId, current.join.copy(token = token, wsUrl = wsUrl, role = role), enableMic = autoEnableMic, showIsLive = current.onAir, showScheduled = current.scheduled)
                    updateConnected {
                        it.copy(stageBusy = false, notice = if (goingOnStage) app.getString(R.string.show_notice_on_stage) else null)
                    }
                } else {
                    updateConnected { it.copy(stageBusy = false, invitePending = false) }
                }
            } catch (e: ApiException) {
                // A 404 means our access was revoked; other
                // errors are transient and just surface as a notice.
                if (e.status == 404) {
                    accessRevoked()
                } else {
                    updateConnected {
                        it.copy(stageBusy = false, invitePending = false, notice = e.message ?: app.getString(R.string.show_error_stage_action))
                    }
                }
            } catch (e: Exception) {
                updateConnected {
                    it.copy(stageBusy = false, invitePending = false, notice = e.message ?: app.getString(R.string.show_error_stage_action))
                }
            }
        }
    }

    /**
     * Host only. Flips the show on or off air; runs in this holder's own
     * scope, not the screen's, so a host backgrounding or navigating away
     * right after tapping it (now that doing so no longer tears the room
     * down) still reaches the server and settles [RoomState.Connected]
     * correctly instead of being cancelled mid-flight. The server's full
     * Show is carried back to the screen through [notifyShowUpdated], only
     * while it is the one mounted for this [showId].
     */
    fun setOnAir(showId: String, onAir: Boolean, reason: String? = null) {
        updateConnected { it.copy(stageBusy = true, notice = null) }
        scope.launch {
            try {
                val result = app.api.setOnAir(showId, onAir, reason)
                val nowLive = result.show.isLive
                updateConnected {
                    it.copy(
                        onAir = nowLive,
                        scheduled = it.scheduled && !nowLive,
                        stageBusy = false,
                        notice = if (nowLive) app.getString(R.string.show_notice_on_air) else app.getString(R.string.show_notice_off_air_stopped),
                        endsAt = if (nowLive) parseIsoMillis(result.endsAt) else it.endsAt,
                        maxShowMinutes = if (nowLive) result.maxShowMinutes else it.maxShowMinutes,
                        limitReachedMinutes = nextLimitReachedMinutes(it.limitReachedMinutes, it.maxShowMinutes, nowLive, reason),
                    )
                }
                notifyShowUpdated(result.show)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                updateConnected { it.copy(stageBusy = false, notice = e.message ?: app.getString(R.string.show_error_on_air_state)) }
            }
        }
    }

    /** Lock-screen / notification mute: silences what this device plays back, never the local mic (the owner's decision that a backgrounded speaker keeps publishing). */
    fun setMuted(muted: Boolean) {
        outputMuted = muted
        applyMuteToAllRemoteAudio()
        updateForegroundService()
    }

    private fun applyMuteToAllRemoteAudio() {
        lkRoom?.remoteParticipants?.values?.forEach { participant ->
            participant.audioTrackPublications.forEach { (_, track) ->
                (track as? RemoteAudioTrack)?.setVolume(if (outputMuted) 0.0 else 1.0)
            }
        }
    }

    private suspend fun connectWith(showId: String, join: JoinResponse, enableMic: Boolean, showIsLive: Boolean, showScheduled: Boolean) {
        val callMode = join.role != "audience"
        if (lkRoom == null || callMode != roomCallMode) {
            lkRoom?.let { old ->
                eventJob?.cancel()
                old.disconnect()
                old.release()
            }
            val next = createRoom(callMode)
            lkRoom = next
            roomCallMode = callMode
            startEventCollection(next)
        }
        val room = lkRoom!!
        room.connect(join.wsUrl, join.token, connectOptionsFor(join))
        val micOn = enableMic && MicPreference.isEnabled(app) && hasMicPermission()
        if (micOn) room.localParticipant.setMicrophoneEnabled(true)
        val previous = _state.value as? RoomState.Connected
        _state.value = withAnonDeadline(
            prevOnAir = previous?.onAir ?: false,
            RoomState.Connected(
                showId = showId,
                join = join,
                title = sessionTitle,
                micOn = micOn,
                onAir = previous?.onAir ?: showIsLive,
                scheduled = previous?.scheduled ?: showScheduled,
                endsAt = parseIsoMillis(join.endsAt) ?: previous?.endsAt,
                maxShowMinutes = join.maxShowMinutes ?: previous?.maxShowMinutes,
                limitReachedMinutes = previous?.limitReachedMinutes,
                listenLimitEndsAt = previous?.listenLimitEndsAt
                    ?: join.listenSecondsLeft?.let { System.currentTimeMillis() + it * 1000L },
                anonLimitEndsAt = previous?.anonLimitEndsAt,
                anonOffAirSinceMs = previous?.anonOffAirSinceMs,
            ),
        )
        if (previous == null) outputMuted = false
        applyMuteToAllRemoteAudio()
        refreshMembers()
        updateForegroundService()
    }

    /**
     * Applies the anonymous-listen-budget deadline (issue #865) to [next]
     * based on the on-air transition from [prevOnAir]. The budget is only
     * metered while the show is on air (matching the server), so the
     * countdown runs while on air and is frozen across off-air gaps; a
     * signed-in listener has no budget and is returned untouched.
     */
    private fun withAnonDeadline(prevOnAir: Boolean, next: RoomState.Connected): RoomState.Connected {
        val budget = anonBudget(
            anonymous = next.join.anonymous,
            budgetSeconds = next.join.anonymousSecondsLeft,
            prevOnAir = prevOnAir,
            nextOnAir = next.onAir,
            prevEndsAtMillis = next.anonLimitEndsAt,
            prevOffAirSinceMillis = next.anonOffAirSinceMs,
            nowMillis = System.currentTimeMillis(),
        )
        return next.copy(
            anonLimitEndsAt = budget.endsAtMillis,
            anonOffAirSinceMs = budget.offAirSinceMillis,
        )
    }

    private fun startStagePoll(showId: String) {
        if (pollJob?.isActive == true) return
        pollJob = scope.launch {
            while (true) {
                val current = _state.value as? RoomState.Connected ?: break
                if (!current.join.anonymous) {
                    try {
                        val status = app.api.stageStatus(showId)
                        updateConnected { it.copy(onAir = status.onAir, scheduled = it.scheduled && !status.onAir, invitePending = status.pendingInviteFrom != null) }
                    } catch (e: ApiException) {
                        // A 404 means our access to this show was revoked:
                        // stop polling and surface the no-access state.
                        // Any other status is a transient error we can ignore.
                        if (e.status == 404) {
                            accessRevoked()
                            break
                        }
                    } catch (e: Exception) {
                        // A transient network or parse error (a dropped
                        // connection, a malformed body): ignore it and keep
                        // polling, as the old runCatching did. A network blip
                        // is not a revocation, and must not crash the app.
                    }
                }
                delay(STAGE_POLL_MS)
            }
        }
    }

    /**
     * Our access to this show was revoked (a 404 from an access-gated endpoint).
     * Tear the session down and surface the no-access state instead
     * of treating it as a transient, retryable error. Idempotent.
     */
    fun accessRevoked() {
        if (_state.value is RoomState.NoAccess) return
        val showId = currentShowId ?: return
        currentShowId = null
        joinJob?.cancel()
        lkRoom?.disconnect()
        stopSession()
        _state.value = RoomState.NoAccess(showId, app.getString(R.string.show_no_access))
        Diagnostics.event("access_revoked", "404 from an access-gated endpoint")
    }

    /**
     * Whether the server now refuses us access to [showId] (a 404 from an
     * access-gated endpoint). A network failure or any other error
     * is not treated as a revocation — that is a normal disconnect, not a block.
     */
    private suspend fun accessRevokedOnServer(showId: String): Boolean {
        return try {
            app.api.stageStatus(showId)
            false
        } catch (e: ApiException) {
            e.status == 404
        } catch (e: Exception) {
            false
        }
    }

    private fun startEventCollection(room: Room) {
        eventJob = scope.launch {
            room.events.collect { event ->
                // A reconnect (stage(), or this same method's own room swap)
                // disconnects the old room and only then installs the new
                // one's collector; the old room's own Disconnected can still
                // be dispatched after that swap (REVIEW.md: event dispatch
                // order across two Room instances is not guaranteed). Acting
                // on it here would tear down the session that replaced it.
                if (event is RoomEvent.Disconnected && lkRoom !== room) return@collect
                handleRoomEvent(event)
            }
        }
    }

    private fun handleRoomEvent(event: RoomEvent) {
        when (event) {
            is RoomEvent.Connected,
            is RoomEvent.ParticipantConnected,
            is RoomEvent.ParticipantDisconnected,
            is RoomEvent.ActiveSpeakersChanged,
            is RoomEvent.TrackMuted,
            is RoomEvent.TrackUnmuted,
            is RoomEvent.TrackPublished,
            is RoomEvent.TrackUnpublished,
            is RoomEvent.ParticipantPermissionsChanged,
            is RoomEvent.ParticipantAttributesChanged -> refreshMembers()
            is RoomEvent.TrackSubscribed -> {
                (event.track as? RemoteAudioTrack)?.setVolume(if (outputMuted) 0.0 else 1.0)
                refreshMembers()
            }
            is RoomEvent.DataReceived -> handleData(event)
            is RoomEvent.Disconnected -> {
                val wasConnected = _state.value is RoomState.Connected
                val showId = currentShowId
                currentShowId = null
                stopSession()
                if (wasConnected) {
                    // Drop to Idle now so the UI never lingers on a stale
                    // connected/live view while we work out what happened.
                    // A disconnect can mean our access was
                    // revoked (a block or an audience change evicted us) or
                    // just a normal disconnect; the probe below only ever
                    // upgrades this to NoAccess on a 404, never downgrades it.
                    _state.value = RoomState.Idle
                    if (showId != null) {
                        scope.launch {
                            if (accessRevokedOnServer(showId)) {
                                // Only surface the no-access state if we're
                                // still idle. If the user has since re-joined
                                // (a fresh currentShowId, no longer Idle),
                                // don't stomp that live session.
                                if (_state.value is RoomState.Idle && currentShowId == null) {
                                    _state.value = RoomState.NoAccess(showId, app.getString(R.string.show_no_access))
                                    Diagnostics.event("access_revoked", "detected on disconnect")
                                }
                            }
                        }
                    }
                }
            }
            else -> Unit
        }
    }

    private fun handleData(event: RoomEvent.DataReceived) {
        val current = _state.value as? RoomState.Connected ?: return
        when (val msg = parseRoomDataMessage(String(event.data))) {
            is RoomDataMessage.OnAirChanged -> updateConnected {
                val nextOnAir = msg.onAir ?: it.onAir
                withAnonDeadline(
                    prevOnAir = it.onAir,
                    it.copy(
                        onAir = nextOnAir,
                        scheduled = it.scheduled && !nextOnAir,
                        limitReachedMinutes = nextLimitReachedMinutes(it.limitReachedMinutes, it.maxShowMinutes, nextOnAir, msg.reason),
                    ),
                )
            }
            is RoomDataMessage.SpaceUpdated -> {
                msg.patch.title?.let { sessionTitle = it; updateForegroundService() }
                notifyShowPatch(msg.patch)
            }
            is RoomDataMessage.StageRemoved ->
                if (msg.identity == current.join.identity) {
                    updateConnected { it.copy(notice = app.getString(R.string.show_notice_moved_to_audience)) }
                }
            is RoomDataMessage.StageInvite ->
                if (msg.identity == current.join.identity) {
                    updateConnected { it.copy(invitePending = true) }
                }
            is RoomDataMessage.StageRoleChanged -> updateConnected {
                it.copy(
                    invited = it.invited - msg.identity,
                    invitePending = if (msg.identity == current.join.identity) false else it.invitePending,
                )
            }
            is RoomDataMessage.StageInviteDeclined -> updateConnected {
                it.copy(
                    invited = it.invited - msg.identity,
                    invitePending = if (msg.identity == current.join.identity) false else it.invitePending,
                )
            }
            is RoomDataMessage.Reaction ->
                if (msg.did.isNotEmpty() && msg.did != current.join.identity) {
                    notifyReaction(msg.emoji, msg.did)
                }
            // Same server-broadcast-only check as before the move (never forgeable by a speaker).
            is RoomDataMessage.HostChanged -> if (event.participant == null) {
                hostDid = msg.host.did
                sessionHostName = hostDisplayName(msg.host, app.getString(R.string.show_host_fallback))
                updateConnected { it.copy(notice = app.getString(R.string.show_notice_host_changed, sessionHostName)) }
                notifyShowPatch(ShowPatch(host = msg.host))
                refreshMembers()
                updateForegroundService()
            }
            // We were removed as a co-host (or left). A null
            // sender is not proof this came from the server: a departed
            // participant's in-flight message also resolves to a null sender,
            // so a stage speaker could otherwise forge it to
            // knock a real host out of the host UI. Verify against the server
            // before dropping our host state.
            is RoomDataMessage.CohostRemoved ->
                if (
                    shouldVerifyCohostRemoval(
                        senderIsServer = event.participant == null,
                        signalIdentity = msg.identity,
                        joinIdentity = current.join.identity,
                        isHost = current.join.role == "host" ||
                            isCoHostOfCurrentShow(coHostDidsShowId, currentShowId, coHostDids, current.join.identity),
                    )
                ) {
                    verifyCoHostRemoval(currentShowId, current.join.identity)
                }
            RoomDataMessage.Unknown -> Unit
        }
    }

    /**
     * A `cohost_removed` signal addressed to us arrived. A null
     * sender is not proof it came from the server: a departed participant's
     * in-flight message also resolves to a null sender, so a
     * stage speaker could otherwise forge it to knock a real host out of the
     * host UI. Verify against the server before demoting: refetch the show and
     * only drop our host state if the server confirms we are no longer the
     * host or a co-host. A forged packet can name any identity, so never trust
     * the signal alone.
     */
    private fun verifyCoHostRemoval(showId: String?, identity: String?) {
        if (showId == null || identity == null) return
        scope.launch {
            val fresh = try {
                app.api.show(showId)
            } catch (e: Exception) {
                // Can't verify right now; keep the current state. A later
                // refetch or reconnect reconciles, and the server has already
                // revoked our LiveKit grant.
                return@launch
            }
            if (isStillHostOf(fresh, identity)) return@launch
            // A kept seat (owner-granted, still on the server's stage) means
            // we stay a speaker, not a demoted audience member. Ask the
            // server authoritatively rather than trusting the capped
            // on-stage list in the show payload.
            val stillHoldsSeat = try {
                app.api.stageStatus(showId).onStage
            } catch (e: Exception) {
                false
            }
            // The show check lives in applyCohostRemoval, at the write: this
            // fetch is an await, and the room can change while it is in
            // flight.
            updateConnected { applyCohostRemoval(it, showId, stillHoldsSeat) }
        }
    }

    private fun refreshMembers() {
        val current = _state.value as? RoomState.Connected ?: return
        val room = lkRoom ?: return
        val everyone: List<Participant> = listOf(room.localParticipant) + room.remoteParticipants.values
        val snapshots = everyone.mapNotNull { p ->
            val id = p.identity?.value ?: return@mapNotNull null
            val isLocal = p === room.localParticipant
            ParticipantSnapshot(
                identity = id,
                isLocal = isLocal,
                name = p.name,
                canPublish = participantCanPublish(p.permissions?.canPublish, isLocal, current.join.role),
                speaking = p.isSpeaking,
                micOn = p.isMicrophoneEnabled,
                handRaised = p.attributes["hand"] == "1",
                hasAudioPublication = p.audioTrackPublications.isNotEmpty(),
            )
        }
        reportActiveSpeakers(snapshots)
        val result = buildRoomMembers(snapshots, hostDid, profiles, current.join, app.getString(R.string.member_fallback_listener))
        val localCanPublish = result.members.any { it.isLocal && it.onStage }
        updateConnected {
            it.copy(
                members = result.members,
                anonymousListeners = result.anonymousListeners,
                remoteAudio = result.remoteAudio,
                handRaised = it.handRaised && !localCanPublish,
            )
        }
        if (current.handRaised && localCanPublish) room.localParticipant.updateAttributes(mapOf("hand" to ""))
        val missing = result.members.map { it.identity }.filter { it !in profiles }
        if (missing.isNotEmpty()) {
            scope.launch {
                runCatching { app.api.users(missing) }.getOrNull()?.let { found ->
                    profiles = profiles + found.associateBy { it.did }
                    profiles = profiles + missing.filter { it !in profiles }.associateWith { UserSummary(it, "") }
                    refreshMembers()
                }
            }
        }
        (_state.value as? RoomState.Connected)?.let { connected ->
            Diagnostics.setRoom(
                showId = currentShowId ?: "",
                role = connected.join.role,
                connected = true,
                onAir = connected.onAir,
                micOn = connected.micOn,
                members = connected.members.size,
                anonymousListeners = connected.anonymousListeners,
                invitePending = connected.invitePending,
            )
        }
    }

    /**
     * Report the set of signed-in participants currently speaking whenever
     * it changes (issue #1060), so the server's speaker timeline can align
     * the transcript. Best-effort: a failed report (offline, show just
     * ended, ...) is swallowed, mirroring the web reporter.
     */
    private fun reportActiveSpeakers(snapshots: List<ParticipantSnapshot>) {
        val speakers = activeSpeakerDids(snapshots)
        if (speakers == lastReportedSpeakers) return
        lastReportedSpeakers = speakers
        val showId = currentShowId ?: return
        scope.launch {
            runCatching { app.api.reportActiveSpeakers(showId, speakers) }
        }
    }

    private fun stopSession() {
        eventJob?.cancel(); eventJob = null
        pollJob?.cancel(); pollJob = null
        joinJob?.cancel(); joinJob = null
        lkRoom?.release()
        lkRoom = null
        roomCallMode = false
        outputMuted = false
        profiles = emptyMap()
        hostDid = null
        coHostDids = emptySet()
        coHostDidsShowId = null
        lastReportedSpeakers = null
        Diagnostics.clearRoom()
        stopForegroundService()
    }

    private fun updateForegroundService() {
        val current = _state.value as? RoomState.Connected ?: return
        // Android 14+ throws SecurityException from startForeground() for a
        // microphone-typed service unless RECORD_AUDIO is actually granted.
        // role != "audience" is not enough: stage("accept") joins muted
        // without ever asking for the permission, and joinShow
        // proceeds even when the user denies the prompt it fired. micOn only
        // ever becomes true once setMicrophoneEnabled(true) has actually run
        // with the permission granted (connectWith, onMicPermissionGranted,
        // toggleMic), so it is both the safe gate and the accurate one: a
        // muted speaker is not capturing audio either.
        RoomForegroundService.start(
            app,
            title = sessionTitle,
            host = sessionHostName,
            publishing = current.micOn,
            muted = outputMuted,
        )
    }

    private fun stopForegroundService() {
        RoomForegroundService.stop(app)
    }

    /**
     * Listeners get a room in media mode, so the show and the pre-show music follow the
     * phone's media volume like a podcast app would. Anyone publishing a microphone gets
     * call mode instead, which is what turns on the hardware echo cancellation.
     */
    private fun createRoom(callMode: Boolean): Room =
        LiveKit.create(
            app.applicationContext,
            overrides = LiveKitOverrides(
                audioOptions = AudioOptions(
                    audioOutputType = if (callMode) AudioType.CallAudioType() else AudioType.MediaAudioType(),
                ),
            ),
        )

    /**
     * Relay credentials from the join response replace the SFU's own ICE list so
     * devices off the homelab LAN can reach the room through Cloudflare TURN.
     */
    private fun connectOptionsFor(join: JoinResponse): ConnectOptions {
        if (join.iceServers.isEmpty()) return ConnectOptions()
        val servers = join.iceServers.map { s ->
            PeerConnection.IceServer.builder(s.urls).apply {
                s.username?.let { setUsername(it) }
                s.credential?.let { setPassword(it) }
            }.createIceServer()
        }
        return ConnectOptions(rtcConfig = PeerConnection.RTCConfiguration(servers))
    }
}
