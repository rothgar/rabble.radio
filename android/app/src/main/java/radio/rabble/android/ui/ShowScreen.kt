package radio.rabble.android.ui

import android.Manifest
import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.border
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.runtime.mutableStateMapOf
import radio.rabble.android.data.Diagnostics
import radio.rabble.android.data.Me
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import radio.rabble.android.data.Music
import radio.rabble.android.data.Replay
import radio.rabble.android.data.WeeklyShowUsage
import radio.rabble.android.Reminders
import androidx.compose.material.icons.filled.Album
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.LocalBar
import androidx.compose.material.icons.filled.MusicNote
import androidx.compose.material.icons.filled.NotificationsActive
import androidx.compose.material.icons.filled.PersonAdd
import androidx.compose.material.icons.filled.Psychology
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material3.Slider
import android.media.AudioAttributes
import android.media.MediaPlayer
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.AlertDialog
import androidx.compose.ui.zIndex
import androidx.compose.material.icons.automirrored.filled.ExitToApp
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.material3.Surface
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import radio.rabble.android.R
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import radio.rabble.android.RabbleApp
import radio.rabble.android.applyShowPatch
import radio.rabble.android.hostDisplayName
import radio.rabble.android.data.ApiException
import radio.rabble.android.data.JoinResponse
import radio.rabble.android.data.PlanBadge
import radio.rabble.android.data.RabbleApi
import radio.rabble.android.data.RecordingEntry
import radio.rabble.android.data.Show

sealed interface ShowState {
    data object Loading : ShowState
    data class Ready(val show: Show) : ShowState
    data class Failed(val message: String) : ShowState
}

/** One person in the room as the UI shows them. Anonymous listeners are counted, not listed. */
data class RoomMember(
    val identity: String,
    val name: String,
    val avatarUrl: String?,
    val isHost: Boolean,
    val onStage: Boolean,
    val speaking: Boolean,
    val micOn: Boolean,
    val isLocal: Boolean,
    /** Audience member asking to speak (LiveKit participant attribute `hand`). */
    val handRaised: Boolean = false,
    /** The avatar-ring mark for a paid plan: from the profile
     *  cache (GET /api/users) for everyone except the local participant,
     *  whose own ring always comes from their own join response instead,
     *  never the bulk oracle (REVIEW.md, SpaceRoom mergedProfiles note). */
    val planBadge: PlanBadge? = null,
)

/** The ON STAGE grid: every on-stage member except the host, who already has their own row in the header. */
internal fun stageMembers(members: List<RoomMember>): List<RoomMember> = members.filter { it.onStage && !it.isHost }

/**
 * The host's plan stage cap is reached: disables every
 * Invite button (accepting a raised hand is the same action) and explains
 * why, with an upgrade hint only when the host is on Free — Plus and Pro
 * share the same cap. Mirrors `SpaceRoom.tsx`'s own `stageCap`: occupancy is
 * on-stage members (which already includes the host) plus this session's
 * pending invites, a live proxy for `src/lib/stage.ts`'s host-plus-speakers-
 * plus-invites count — this is only ever a soft, client-side gate, and the
 * server enforces the real cap regardless of what this adds up to.
 */
internal data class StageCap(val limit: Int, val isFreeHost: Boolean)

internal fun stageCapFor(room: RoomState.Connected): StageCap? {
    val limit = room.join.maxStageSize ?: return null
    val occupancy = room.members.count { it.onStage } + room.invited.size
    if (occupancy < limit) return null
    return StageCap(limit, room.join.hostPlan == "free")
}

/** Which prompt a non-live, non-host viewer sees, from the show's status alone. */
internal enum class OffAirPrompt { SCHEDULED, JOIN, NOTIFY }

internal fun offAirPromptFor(status: String): OffAirPrompt = when (status) {
    "scheduled" -> OffAirPrompt.SCHEDULED
    "active" -> OffAirPrompt.JOIN
    else -> OffAirPrompt.NOTIFY
}

/**
 * Which screen a show's status gets (issue #966): the room, or the ended
 * page — a page about what already aired, with no join, listen or studio
 * button for anyone, host included.
 */
internal enum class ShowScreenKind { ROOM, ENDED }

internal fun showScreenKindFor(status: String): ShowScreenKind = when (status) {
    "ended", "expired" -> ShowScreenKind.ENDED
    else -> ShowScreenKind.ROOM
}

/** The status pill of an off-air show: ended and expired both read "Ended". */
internal enum class OffAirPill { OFF_AIR, ENDED, RAW }

internal fun offAirPillFor(status: String): OffAirPill = when (status) {
    "active", "live" -> OffAirPill.OFF_AIR
    "ended", "expired" -> OffAirPill.ENDED
    else -> OffAirPill.RAW
}

/**
 * Whether joining [targetShowId] should ask first instead of swapping rooms
 * silently: [holderRoom] is the app-wide session's own state,
 * which outlives any one screen, so this is true exactly when it is
 * connected as host to some *other* show (mirroring
 * `ActiveRoomProvider.join()`'s gate on web).
 */
internal fun shouldConfirmShowSwitch(holderRoom: RoomState, targetShowId: String): Boolean =
    holderRoom is RoomState.Connected && holderRoom.join.role == "host" && holderRoom.showId != targetShowId

/**
 * Whether no one but us is left on stage in a show the LiveKit webhook would
 * act on if we left — live, or off air (whether or not it ever aired): only
 * a still-`scheduled` show is excluded, since the webhook never ends or
 * deletes one before its start time. Mirrors the web's
 * own `lastOnStage` (`SpaceRoom.tsx`), which likewise drops the on-air gate
 * and keeps only the `scheduled` one.
 */
internal fun isLastOnStage(holderRoom: RoomState): Boolean =
    holderRoom is RoomState.Connected && !holderRoom.scheduled && holderRoom.members.count { it.onStage } <= 1

/**
 * Whether leaving now deletes [show] instead of leaving it open to come back
 * to: it has never gone on air (no session yet, and not `scheduled`, mirroring
 * the LiveKit webhook's own delete condition) and no one else
 * is left on stage — the webhook's own `stageIsEmpty`, not an
 * empty room: a listener or anonymous listener still present doesn't keep a
 * never-aired show alive. Takes precedence over [isLastOnStage], which only
 * applies to a show that is currently live.
 */
internal fun deletesShowOnLeave(holderRoom: RoomState, show: Show?): Boolean =
    holderRoom is RoomState.Connected &&
        holderRoom.join.role == "host" &&
        !holderRoom.onAir &&
        show != null &&
        show.sessionCount == 0 &&
        show.status != "scheduled" &&
        holderRoom.members.count { it.onStage } <= 1

/**
 * A reaction in flight. `origin` is the centre of the sender's avatar in
 * root coordinates (px); null when their tile is not on screen, in which
 * case it rises from the bottom centre.
 */
data class FloatingEmoji(
    val id: Long,
    val emoji: String,
    val origin: Offset?,
    val jitter: Int,
)

/** How long a reaction stays on screen, in ms. */
private const val REACTION_FLOAT_MS = 3200

sealed interface RoomState {
    data object Idle : RoomState
    /** [showId] is which show this is joining, so a screen for a different show (the holder outlives any one screen) reads it as [Idle] instead. */
    data class Joining(val showId: String) : RoomState
    data class Connected(
        val showId: String,
        val join: JoinResponse,
        /** The connected show's title, so a different screen can name it in its own "leave this show?" gate without fetching the show itself. */
        val title: String = "",
        val members: List<RoomMember> = emptyList(),
        val anonymousListeners: Int = 0,
        val micOn: Boolean = false,
        val onAir: Boolean = false,
        /** Before its scheduled start time; flips false for good once the show goes live, since nothing reschedules one back. */
        val scheduled: Boolean = false,
        val stageBusy: Boolean = false,
        val notice: String? = null,
        /** Someone other than us is publishing audio (so pre-show music should yield). */
        val remoteAudio: Boolean = false,
        /** Our own raised hand (audience only). */
        val handRaised: Boolean = false,
        /** Audience members the host has already invited this session. */
        val invited: Set<String> = emptySet(),
        /** A pending invite from the host awaiting our accept/decline. */
        val invitePending: Boolean = false,
        /** Epoch millis the duration cap will end this show, or null off air or unlimited. Drives the room's countdown. */
        val endsAt: Long? = null,
        /** The cap behind [endsAt], for the "reached its N-minute limit" message. */
        val maxShowMinutes: Int? = null,
        /** Set once this show just ended for hitting its duration cap, cleared the moment it's back on air. */
        val limitReachedMinutes: Int? = null,
        /**
         * Epoch millis the weekly listen limit will
         * disconnect this listener, computed once from the join response's
         * `listenSecondsLeft` and kept across a reconnect at the same show
         * (mirrors ListenLimitBanner.tsx measuring from its own mount time).
         * Null when unlimited, host or on stage.
         */
        val listenLimitEndsAt: Long? = null,
        /**
         * Epoch millis the anonymous listener's five-minute budget (issue
         * #865) runs out, or null when not an anonymous listener or the show
         * is off air (the budget is only metered while on air, matching the
         * server). Set when the show goes on air, cleared when it goes off.
         */
        val anonLimitEndsAt: Long? = null,
        /**
         * When the show last went off air (issue #865), so the anonymous
         * budget deadline can be pushed forward by the off-air gap when it
         * comes back on air — no budget is metered while off air, so the
         * countdown must not run down during the gap. Null while on air.
         */
        val anonOffAirSinceMs: Long? = null,
        /**
         * Set once the server told us we were removed as a co-host.
         * Overrides the (possibly stale) show's co-host list so the
         * "you are a host" UI clears without a refetch.
         */
        val removedAsCoHost: Boolean = false,
    ) : RoomState
    /** [showId]: as [Joining]. [code]/[resetsAt] carry a `weekly_listen_limit` refusal's reset time for the pre-join card. */
    data class Failed(val showId: String, val message: String, val code: String? = null, val resetsAt: String? = null) : RoomState
    /**
     * Access to this show was revoked mid-session: a 404 from an
     * access-gated endpoint (reactions, stage, remind, follow). Unlike [Failed]
     * there is nothing to retry — the user is blocked or no longer invited, so
     * the screen surfaces a terminal no-access state rather than a re-join.
     */
    data class NoAccess(val showId: String, val message: String) : RoomState
}

private val REACTIONS = listOf("👍", "❤️", "😂", "🎉", "👏")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ShowScreen(app: RabbleApp, showId: String, sessionVersion: Int, onLogin: () -> Unit, onBack: () -> Unit, onOpenMe: () -> Unit = {}, onOpenHost: (String) -> Unit = {}, autoJoin: Boolean = false) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var state by remember { mutableStateOf<ShowState>(ShowState.Loading) }
    var reload by remember { mutableStateOf(0) }
    // The holder is one application-wide session: read as Idle
    // whenever it is mid-join, connected or failed for a *different* show,
    // so this screen never renders another show's stage, dialogs or errors.
    val holderRoom by app.roomHolder.state.collectAsStateWithLifecycle()
    val room: RoomState = when (val r = holderRoom) {
        is RoomState.Joining -> if (r.showId == showId) r else RoomState.Idle
        is RoomState.Connected -> if (r.showId == showId) r else RoomState.Idle
        is RoomState.Failed -> if (r.showId == showId) r else RoomState.Idle
        is RoomState.NoAccess -> if (r.showId == showId) r else RoomState.Idle
        RoomState.Idle -> RoomState.Idle
    }
    var signedIn by remember { mutableStateOf(false) }
    var floating by remember { mutableStateOf<List<FloatingEmoji>>(emptyList()) }
    var confirmSwitchShow by remember { mutableStateOf(false) }
    var autoJoined by remember { mutableStateOf(false) }
    var reminded by remember { mutableStateOf(false) }
    var remindBusy by remember { mutableStateOf(false) }
    var hostFollowing by remember { mutableStateOf(false) }
    var hostFollowBusy by remember { mutableStateOf(false) }
    var showFollowing by remember { mutableStateOf(false) }
    var showFollowBusy by remember { mutableStateOf(false) }
    /** The listener the host is choosing a block scope for, or null. */
    var blockTarget by remember { mutableStateOf<RoomMember?>(null) }
    val notifPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }

    fun toggleRemind() {
        if (remindBusy) return
        remindBusy = true
        val next = !reminded
        scope.launch {
            try {
                reminded = app.api.remind(showId, next)
                if (reminded && !Reminders.canPost(context)) notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
                if (reminded) Reminders.schedule(context.applicationContext)
            } catch (e: Exception) {
                if (e is ApiException && e.status == 404) app.roomHolder.accessRevoked()
                else Diagnostics.event("remind_failed", e.message ?: "")
            } finally {
                remindBusy = false
            }
        }
    }

    /** "Follow this host" for every show they go live on, not just this one. */
    fun toggleHostFollow(hostDid: String) {
        if (hostFollowBusy) return
        hostFollowBusy = true
        val next = !hostFollowing
        scope.launch {
            try {
                hostFollowing = app.api.followHost(hostDid, next)
                if (hostFollowing && !Reminders.canPost(context)) notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
                if (hostFollowing) Reminders.schedule(context.applicationContext)
            } catch (e: Exception) {
                Diagnostics.event("host_follow_failed", e.message ?: "")
            } finally {
                hostFollowBusy = false
            }
        }
    }

    /** "Follow this show": notified only when this exact named show goes live. */
    fun toggleShowFollow(showId: String) {
        if (showFollowBusy) return
        showFollowBusy = true
        val next = !showFollowing
        scope.launch {
            try {
                showFollowing = app.api.followShow(showId, next)
                if (showFollowing && !Reminders.canPost(context)) notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
                if (showFollowing) Reminders.schedule(context.applicationContext)
            } catch (e: Exception) {
                if (e is ApiException && e.status == 404) app.roomHolder.accessRevoked()
                else Diagnostics.event("show_follow_failed", e.message ?: "")
            } finally {
                showFollowBusy = false
            }
        }
    }

    var claiming by remember { mutableStateOf(false) }

    var moodBusy by remember { mutableStateOf(false) }
    fun setMusicMood(mood: String?) {
        if (moodBusy) return
        moodBusy = true
        scope.launch {
            try {
                state = ShowState.Ready(app.api.setMusicMood(showId, mood))
            } catch (e: Exception) {
                Diagnostics.event("music_mood_failed", e.message ?: "")
            } finally {
                moodBusy = false
            }
        }
    }

    var musicStageBusy by remember { mutableStateOf(false) }
    /** Host only: move music on/off the stage while live, without changing the mood. */
    fun setMusicOnStage(onStage: Boolean) {
        if (musicStageBusy) return
        musicStageBusy = true
        scope.launch {
            try {
                state = ShowState.Ready(app.api.setMusicOnStage(showId, onStage))
            } catch (e: Exception) {
                Diagnostics.event("music_stage_failed", e.message ?: "")
            } finally {
                musicStageBusy = false
            }
        }
    }

    /**
     * The stage tile's "Remove from stage" action always asks for mood =
     * null; while live that must not erase the mood (so inviting it back
     * can restore the exact mood automatically), only move it to the
     * audience. Mirrors SpaceRoom.tsx's handleMusicMoodChange.
     */
    fun pickMusicMood(mood: String?) {
        val onAirNow = (room as? RoomState.Connected)?.onAir ?: false
        val onStageNow = (state as? ShowState.Ready)?.show?.musicOnStage ?: true
        if (mood == null && onAirNow && onStageNow) {
            setMusicOnStage(false)
        } else {
            setMusicMood(mood)
        }
    }

    /** Centre of each member's avatar (root px), kept fresh by MemberTile. */
    val avatarCentres = remember { mutableStateMapOf<String, Offset>() }
    var overlayOrigin by remember { mutableStateOf(Offset.Zero) }
    var overlayHeight by remember { mutableStateOf(0) }

    LaunchedEffect(showId) { Diagnostics.screen = "show/$showId" }

    var me by remember { mutableStateOf<Me?>(null) }
    LaunchedEffect(sessionVersion) {
        me = if (app.session.hasSession()) runCatching { app.api.me() }.getOrNull() else null
    }
    LaunchedEffect(showId, reload, sessionVersion) {
        state = ShowState.Loading
        signedIn = app.session.hasSession()
        state = try {
            val show = app.api.show(showId)
            app.roomHolder.setCoHostDids(showId, show.coHosts.map { it.did }.toSet())
            reminded = show.reminded
            hostFollowing = show.hostSubscribed
            showFollowing = show.showFollowed
            ShowState.Ready(show)
        } catch (e: Exception) {
            ShowState.Failed(e.message ?: context.getString(R.string.show_error_load))
        }
    }

    /** Float an emoji up from a member's avatar in the stage/audience area for ~1.6s. */
    fun spawnReaction(emoji: String, identity: String) {
        val id = System.nanoTime()
        floating = floating + FloatingEmoji(id, emoji, avatarCentres[identity], jitter = ((id / 7) % 61).toInt() - 30)
        scope.launch {
            delay(REACTION_FLOAT_MS.toLong() + 100)
            floating = floating.filterNot { it.id == id }
        }
    }

    // The room itself (connection, event collector, stage poll) lives in
    // RoomHolder at application scope, so it survives this
    // composable leaving composition — switching apps or locking the phone no
    // longer tears it down. These callbacks are the only data the holder
    // cannot derive itself: a cosmetic show-field/host update and a reaction
    // to float, both only while this screen is actually on screen; anything
    // missed while backgrounded is picked back up by the show reload above.
    DisposableEffect(Unit) {
        app.roomHolder.setScreenCallbacks(
            showId = showId,
            onShowPatch = { patch ->
                (state as? ShowState.Ready)?.let { ready -> state = ShowState.Ready(applyShowPatch(ready.show, patch)) }
            },
            onReaction = { emoji, identity -> spawnReaction(emoji, identity) },
            onShowUpdated = { updated ->
                app.roomHolder.setCoHostDids(showId, updated.coHosts.map { it.did }.toSet())
                state = ShowState.Ready(updated)
            },
        )
        onDispose { app.roomHolder.clearScreenCallbacks(showId) }
    }

    val micPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) app.roomHolder.onMicPermissionGranted()
    }
    fun requestMicPermission() { micPermission.launch(Manifest.permission.RECORD_AUDIO) }

    fun startJoin() {
        val show = (state as? ShowState.Ready)?.show
        app.roomHolder.joinShow(
            showId = showId,
            title = show?.title.orEmpty(),
            hostName = hostDisplayName(show?.host, context.getString(R.string.show_host_fallback)),
            hostDid = show?.host?.did,
            showIsLive = show?.isLive ?: false,
            showScheduled = show?.status == "scheduled",
            requestMicPermission = ::requestMicPermission,
        )
    }

    /**
     * A host already connected to a different show is about to leave it in
     * silence (mirroring `ActiveRoomProvider.join()`'s gate on
     * web) — ask first, reusing `confirmLeave`'s copy and
     * behaviour below, and only swap once they confirm.
     */
    fun joinShow() {
        if (shouldConfirmShowSwitch(holderRoom, showId)) {
            confirmSwitchShow = true
            return
        }
        startJoin()
    }

    /**
     * Become the host of a hostless placeholder show: posts the
     * `claim` stage action, then re-runs the normal join flow, which now
     * resolves the caller as the host (mirrors SpacePageClient.tsx's
     * handleClaim).
     */
    fun claimHost() {
        if (claiming) return
        claiming = true
        scope.launch {
            try {
                app.api.stageAction(showId, "claim")
                // We are the new host: refresh before joining, so our own
                // room doesn't open still showing the stale hostless
                // placeholder until a reload.
                runCatching { app.api.show(showId) }.getOrNull()?.let { state = ShowState.Ready(it) }
                joinShow()
            } catch (e: Exception) {
                Diagnostics.event("claim_host_failed", e.message ?: "")
            } finally {
                claiming = false
            }
        }
    }

    fun leave() {
        app.roomHolder.leave()
    }

    fun toggleMic() {
        app.roomHolder.toggleMic(::requestMicPermission)
    }

    /** Audience: ask to speak. Everyone sees the `hand` participant attribute; the host gets a list. */
    fun toggleHand() {
        app.roomHolder.toggleHand()
    }

    /** Host: invite an audience member to the stage. */
    fun invite(identity: String) {
        app.roomHolder.invite(showId, identity)
    }

    /** The on-stage share tile: same share sheet as the Me screen's. */
    fun share(show: Show) {
        val url = show.shareableUrl.ifEmpty { app.api.absolute("/show/${show.id}") }
        val send = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_SUBJECT, show.title)
            putExtra(Intent.EXTRA_TEXT, context.getString(R.string.share_show_text, show.title, url))
        }
        context.startActivity(Intent.createChooser(send, context.getString(R.string.share_show_chooser_title)))
    }

    /**
     * `leave`: step down from the stage, reconnecting with an audience
     * token. `accept`/`decline`: answer a pending stage invite; accept
     * reconnects on stage, muted, the same as `leave` reconnects off it.
     */
    fun stage(action: String) {
        app.roomHolder.stage(showId, action, ::requestMicPermission)
    }

    /**
     * Host only. Flips the show on or off air; the server opens or closes
     * the audience's audio. Runs in the holder's own scope, not
     * this composable's, so navigating away right after tapping it still
     * reaches the server; the `onShowUpdated` callback passed to
     * `setScreenCallbacks` above applies the result back to this screen's
     * own state while it's mounted (and registered for this showId) to
     * receive it.
     */
    fun setOnAir(onAir: Boolean) {
        if (room !is RoomState.Connected) return
        app.roomHolder.setOnAir(showId, onAir)
    }

    /** Host only, while on air: the room's own countdown just reached zero — end the show the same way the end-show control does, but tagged so everyone sees why. */
    fun endShowForDurationLimit() {
        if (room !is RoomState.Connected) return
        app.roomHolder.setOnAir(showId, false, reason = "duration_limit")
    }

    /** Audience only: the weekly listen limit's own countdown just reached zero — disconnect, landing on the same refused-join message a fresh join would get. */
    fun leaveForListenLimit() {
        val current = room as? RoomState.Connected ?: return
        app.roomHolder.leaveForListenLimit(showId, context.getString(R.string.listen_limit_reached), current.join.listenLimitResetsAt)
    }

    /** Audience only: the anonymous five-minute budget (issue #865) just ran out — disconnect, landing on the sign-in prompt a refused join would show. */
    fun leaveForAnonLimit() {
        if (room !is RoomState.Connected) return
        app.roomHolder.leaveForAnonLimit(showId, context.getString(R.string.anon_listen_reached))
    }

    fun react(emoji: String) {
        val current = room as? RoomState.Connected ?: return
        spawnReaction(emoji, current.join.identity)
        scope.launch {
            try {
                app.api.react(showId, emoji)
            } catch (e: ApiException) {
                // A 404 means our access was revoked; other errors are transient.
                if (e.status == 404) app.roomHolder.accessRevoked()
            } catch (e: Exception) {
                // Transient error: ignore, as before.
            }
        }
    }

    LaunchedEffect(state) {
        val current = state
        // An ended show has no room to join into; the deep link just shows its recordings.
        if (autoJoin && !autoJoined && current is ShowState.Ready && room == RoomState.Idle &&
            showScreenKindFor(current.show.status) != ShowScreenKind.ENDED
        ) {
            autoJoined = true
            joinShow()
        }
    }

    // A listener bounced for the anonymous budget (issue #865) lands in a
    // Failed(anonymous_limit) state with a sign-in prompt; once they sign in,
    // drop them straight back into this show's audience — the app's equivalent
    // of the web's ?listen=1 auto-join after the sign-in redirect. Keyed on
    // [state] too so it waits until the show has loaded before re-joining.
    LaunchedEffect(signedIn, state) {
        if (signedIn && state is ShowState.Ready) {
            val bounced = app.roomHolder.state.value
            if (bounced is RoomState.Failed && bounced.code == "anonymous_limit") joinShow()
        }
    }

    // "Is this my show?" mirrors the web's isShowHost predicate:
    // the owner, an accepted co-host, or a connection already holding the host
    // role. The co-host branch is what lets an accepted co-host see the off-air
    // host controls, not just a listener's view.
    val currentShow = (state as? ShowState.Ready)?.show
    val selfDid = me?.did
    // Once the server tells us we were removed as a co-host we are
    // no longer a host, even though a stale fetch may still list us as one.
    val removedAsCoHost = (room as? RoomState.Connected)?.removedAsCoHost == true
    val isHostOfShow = !removedAsCoHost && (
        (room as? RoomState.Connected)?.join?.role == "host" ||
            (selfDid != null && currentShow != null &&
                (selfDid == currentShow.host.did || currentShow.coHosts.any { it.did == selfDid }))
        )
    // Audience leaves quietly; the stage is warned when they are the last one and leaving ends the show.
    val connectedRoom = room as? RoomState.Connected
    val selfOnStage = connectedRoom != null && connectedRoom.join.role != "audience"
    val lastOnStage = connectedRoom != null && !connectedRoom.scheduled && selfOnStage && connectedRoom.members.count { it.onStage } <= 1
    val leaveDeletesShow = deletesShowOnLeave(room, (state as? ShowState.Ready)?.show)

    var confirmLeave by remember { mutableStateOf(false) }
    if (confirmLeave) {
        AlertDialog(
            onDismissRequest = { confirmLeave = false },
            title = { Text(stringResource(R.string.show_leave_title)) },
            text = {
                Text(
                    when {
                        !selfOnStage -> stringResource(R.string.show_leave_body_listener)
                        leaveDeletesShow -> stringResource(R.string.show_leave_body_deletes)
                        lastOnStage -> stringResource(R.string.show_leave_body_last_on_stage)
                        else -> stringResource(R.string.show_leave_body_stage)
                    }
                )
            },
            confirmButton = {
                TextButton(onClick = { confirmLeave = false; leave(); onBack() }, modifier = Modifier.height(44.dp)) { Text(stringResource(R.string.action_leave), color = RabbleColors.LiveText) }
            },
            dismissButton = { TextButton(onClick = { confirmLeave = false }, modifier = Modifier.height(44.dp)) { Text(stringResource(R.string.action_stay)) } },
        )
    }

    if (confirmSwitchShow) {
        val hosted = holderRoom as? RoomState.Connected
        val hostedLastOnStage = isLastOnStage(holderRoom)
        val targetTitle = (state as? ShowState.Ready)?.show?.title.orEmpty()
        AlertDialog(
            onDismissRequest = { confirmSwitchShow = false },
            title = { Text(stringResource(R.string.show_switch_title, hosted?.title.orEmpty())) },
            text = {
                Text(
                    if (hostedLastOnStage) stringResource(R.string.show_switch_body_last_on_stage, targetTitle)
                    else stringResource(R.string.show_switch_body_stage, targetTitle)
                )
            },
            confirmButton = {
                TextButton(onClick = { confirmSwitchShow = false; startJoin() }, modifier = Modifier.height(44.dp)) { Text(stringResource(R.string.action_join)) }
            },
            dismissButton = { TextButton(onClick = { confirmSwitchShow = false }, modifier = Modifier.height(44.dp)) { Text(stringResource(R.string.action_stay)) } },
        )
    }

    if (connectedRoom?.invitePending == true) {
        val host = (state as? ShowState.Ready)?.show?.host
        val hostName = hostDisplayName(host, stringResource(R.string.show_host_fallback))
        val saveToPds = (state as? ShowState.Ready)?.show?.saveToPds == true
        AlertDialog(
            onDismissRequest = {},
            title = { Text(stringResource(R.string.show_invite_title, hostName)) },
            text = {
                Column {
                    Text(stringResource(R.string.show_invite_body))
                    if (saveToPds) {
                        Text(
                            stringResource(R.string.show_pds_notice_invite),
                            color = RabbleColors.TextSecondary,
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(top = 8.dp),
                        )
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { stage("accept") }, enabled = !connectedRoom.stageBusy, modifier = Modifier.height(44.dp)) { Text(stringResource(R.string.show_join_stage)) }
            },
            dismissButton = {
                TextButton(onClick = { stage("decline") }, enabled = !connectedRoom.stageBusy, modifier = Modifier.height(44.dp)) { Text(stringResource(R.string.action_not_now)) }
            },
        )
    }

    // Host's block dialog: mirrors the web's block dialog, letting
    // the host pick "this show only" or "all AT apps" (which also writes an
    // app.bsky.graph.block record on the server).
    val blockTargetMember = blockTarget
    if (blockTargetMember != null) {
        AlertDialog(
            onDismissRequest = { blockTarget = null },
            title = { Text(stringResource(R.string.show_block_title, blockTargetMember.name)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(stringResource(R.string.show_block_body), color = RabbleColors.TextSecondary)
                    TextButton(
                        onClick = { app.roomHolder.block(showId, blockTargetMember.identity, "network"); blockTarget = null },
                        modifier = Modifier.fillMaxWidth().height(44.dp),
                    ) {
                        Text(stringResource(R.string.show_block_network), color = RabbleColors.LiveText)
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { app.roomHolder.block(showId, blockTargetMember.identity, "show"); blockTarget = null }, modifier = Modifier.height(44.dp)) {
                    Text(stringResource(R.string.show_block_show_only), color = RabbleColors.LiveText)
                }
            },
            dismissButton = {
                TextButton(onClick = { blockTarget = null }, modifier = Modifier.height(44.dp)) {
                    Text(stringResource(R.string.action_cancel))
                }
            },
        )
    }

    Scaffold(
        containerColor = RabbleColors.Bg,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = RabbleColors.Bg),
                actions = {
                    FeedbackAction(app.api, showId)
                },
                navigationIcon = {
                    IconButton(onClick = { if (room is RoomState.Connected) confirmLeave = true else onBack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
                title = {
                    // The header echoes the show going on/off air once, alongside the on-air
                    // button's own mark, and repeats signal-in while this listener's own join is
                    // connecting. Mounted only once the show has actually loaded, so its first
                    // composition's `active` is the real isLive value — composing it earlier, while
                    // the show is still loading, would seed it from a placeholder `false` and play
                    // a spurious signal-out the moment the real (already-live) value arrived.
                    val known = (state as? ShowState.Ready)?.show?.isLive ?: connectedRoom?.onAir
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (known != null) {
                            val onAirNow = connectedRoom?.onAir ?: known
                            val headerMoment = rememberSignalMoment(active = onAirNow)
                            AnimatedMonogram(moment = headerMoment, connecting = room is RoomState.Joining, size = 24.dp)
                        } else {
                            Monogram(size = 24.dp)
                        }
                        Text(
                            (state as? ShowState.Ready)?.show?.title ?: stringResource(R.string.show_title_fallback),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                },
            )
        },
        bottomBar = {
            // Pinned: reactions are always one tap away, and leaving asks first.
            (room as? RoomState.Connected)?.let { c ->
                ReactionBar(
                    onReact = ::react,
                    onLeave = { confirmLeave = true },
                    handRaised = if (!c.join.anonymous && c.join.role == "audience") c.handRaised else null,
                    onToggleHand = ::toggleHand,
                )
            }
        },
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding).onGloballyPositioned {
            overlayOrigin = it.positionInRoot()
            overlayHeight = it.size.height
        }) {
            when (val s = state) {
                ShowState.Loading -> Loading()
                is ShowState.Failed -> ErrorPanel(s.message) { reload++ }
                is ShowState.Ready -> {
                    if (showScreenKindFor(s.show.status) == ShowScreenKind.ENDED) {
                        EndedShowView(show = s.show, api = app.api, onOpenHost = onOpenHost)
                    } else {
                        val connected = room as? RoomState.Connected
                        val replay = s.show.replay
                        val showReplay = replay != null && connected == null && !(connected?.onAir ?: s.show.isLive)
                        // Top box: title, host, on-air state and the stage.
                        val topBox: @Composable () -> Unit = {
                            StudioBox(
                                s.show,
                                onAir = connected?.onAir ?: s.show.isLive,
                                room = connected,
                                avatarCentres = avatarCentres,
                                baseUrl = app.baseUrl,
                                isHost = isHostOfShow,
                                moodBusy = moodBusy || musicStageBusy,
                                onMusicPick = ::pickMusicMood,
                                signedIn = signedIn,
                                hostFollowing = hostFollowing,
                                hostFollowBusy = hostFollowBusy,
                                onToggleHostFollow = { toggleHostFollow(s.show.host.did) },
                                onToggleMic = ::toggleMic,
                                onShare = { share(s.show) },
                                onInvite = ::invite,
                                onToggleOnAir = { setOnAir(!(connected?.onAir ?: false)) },
                                onStepDown = { stage("leave") },
                                onOpenHost = onOpenHost,
                                onTapMember = if (isHostOfShow) { { m -> blockTarget = m } } else null,
                            )
                            if (showReplay && replay != null) {
                                // Off air with a recording: play it instead of opening an empty stage.
                                ReplayPanel(
                                    title = s.show.title,
                                    subtitle = stringResource(R.string.show_replay_subtitle),
                                    replay = replay,
                                    audioUrl = app.api.absolute(replay.audioUrl),
                                )
                                if (room is RoomState.Failed) Text((room as RoomState.Failed).message, color = RabbleColors.LiveText)
                                if (isHostOfShow) {
                                    OutlinedButton(onClick = ::joinShow, enabled = room !is RoomState.Joining, modifier = Modifier.fillMaxWidth().height(48.dp)) {
                                        Text(if (room is RoomState.Joining) stringResource(R.string.action_opening_ellipsis) else stringResource(R.string.show_open_studio))
                                    }
                                }
                            }
                            if (!showReplay) RoomPanel(
                                show = s.show,
                                room = room,
                                signedIn = signedIn,
                                isHost = isHostOfShow,
                                weeklyShowUsage = me?.weeklyShowUsage,
                                reminded = reminded,
                                remindBusy = remindBusy,
                                onToggleRemind = ::toggleRemind,
                                hostFollowing = hostFollowing,
                                hostFollowBusy = hostFollowBusy,
                                onToggleHostFollow = { toggleHostFollow(s.show.host.did) },
                                showFollowing = showFollowing,
                                showFollowBusy = showFollowBusy,
                                onToggleShowFollow = { toggleShowFollow(s.show.id) },
                                claiming = claiming,
                                onClaim = ::claimHost,
                                onJoin = ::joinShow,
                                onDurationLimitReached = ::endShowForDurationLimit,
                                onListenLimitReached = ::leaveForListenLimit,
                                onAnonLimitReached = ::leaveForAnonLimit,
                                onLogin = onLogin,
                                onOpenMe = onOpenMe,
                            )
                        }
                        // Below: who is listening.
                        val bottom: @Composable () -> Unit = {
                            if (connected != null) {
                                if (isHostOfShow) RaisedHandsPanel(connected, onInvite = ::invite)
                                AudiencePanel(
                                    connected,
                                    avatarCentres,
                                    musicGuest = s.show.musicMood != null && connected.onAir && !s.show.musicOnStage,
                                    isHost = isHostOfShow,
                                    onInviteMusic = { setMusicOnStage(true) },
                                    onTapMember = if (isHostOfShow) { { m -> blockTarget = m } } else null,
                                )
                            } else if (isWideScreen() && !showReplay) {
                                Card {
                                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Text(stringResource(R.string.show_section_the_room), style = MaterialTheme.typography.labelSmall, color = RabbleColors.TextSecondary, fontWeight = FontWeight.SemiBold)
                                        Text(
                                            if (room is RoomState.Joining) stringResource(R.string.status_connecting_ellipsis) else stringResource(R.string.show_room_preview_body),
                                            color = RabbleColors.TextSecondary,
                                        )
                                    }
                                }
                            }
                        }
                        if (isWideScreen()) {
                            // Unfolded: stage, music and controls on the left, the audience on the right.
                            Row(
                                Modifier.fillMaxSize().widthIn(max = ContentMaxWidth).align(Alignment.TopCenter).padding(horizontal = 24.dp),
                                horizontalArrangement = Arrangement.spacedBy(24.dp),
                            ) {
                                Column(
                                    Modifier.weight(1f).fillMaxHeight().verticalScroll(rememberScrollState()),
                                    verticalArrangement = Arrangement.spacedBy(16.dp),
                                ) { topBox(); Spacer(Modifier.height(24.dp)) }
                                Column(
                                    Modifier.weight(1f).fillMaxHeight().verticalScroll(rememberScrollState()),
                                    verticalArrangement = Arrangement.spacedBy(16.dp),
                                ) { bottom(); Spacer(Modifier.height(24.dp)) }
                            }
                        } else {
                            Column(
                                Modifier
                                    .fillMaxSize()
                                    .padding(horizontal = 16.dp)
                                    .verticalScroll(rememberScrollState()),
                                verticalArrangement = Arrangement.spacedBy(16.dp),
                            ) {
                                topBox()
                                bottom()
                                Spacer(Modifier.height(24.dp))
                            }
                        }
                    }
                }
            }
            // Reactions float above everything, including the scrolled content.
            Box(Modifier.fillMaxSize().zIndex(1f)) {
                val reduceMotion = isReduceMotionEnabled()
                floating.forEach { FloatingReaction(it, overlayOrigin, overlayHeight, reduceMotion) }
            }
        }
    }
}

/**
 * The stage box — called the studio in the app's own copy ("Open the
 * studio", "wait in the studio") since the studio redesign, which gave it the on-air
 * control and the mute/step-down row that used to sit in a separate "You're
 * hosting" panel below, and an outline that itself carries the show's on-air
 * state: `live` at 2dp on air, the ordinary `border` at 1.5dp off air. Only
 * the colour cross-fades (`state-change`, 150ms); the width snaps, since it
 * is not one of the three ambient animations DESIGN.md allows.
 */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun StudioBox(
    show: Show,
    onAir: Boolean,
    room: RoomState.Connected?,
    avatarCentres: MutableMap<String, Offset>,
    baseUrl: String,
    isHost: Boolean,
    moodBusy: Boolean,
    onMusicPick: (String?) -> Unit,
    signedIn: Boolean,
    hostFollowing: Boolean,
    hostFollowBusy: Boolean,
    onToggleHostFollow: () -> Unit,
    onToggleMic: () -> Unit,
    onShare: () -> Unit,
    onInvite: (String) -> Unit,
    onToggleOnAir: () -> Unit,
    onStepDown: () -> Unit,
    onOpenHost: (String) -> Unit,
    onTapMember: ((RoomMember) -> Unit)?,
) {
    val outlineColor by androidx.compose.animation.animateColorAsState(
        targetValue = if (onAir) RabbleColors.Live else RabbleColors.Border,
        animationSpec = tween(150),
        label = "studio_outline_color",
    )
    Card(outlineColor = outlineColor, outlineWidth = if (onAir) 2.dp else 1.5.dp) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (onAir) {
                    LiveBadge()
                } else {
                    when (offAirPillFor(show.status)) {
                        OffAirPill.OFF_AIR -> Pill(stringResource(R.string.pill_off_air))
                        OffAirPill.ENDED -> Pill(stringResource(R.string.pill_ended))
                        OffAirPill.RAW -> Pill(show.status.replaceFirstChar { it.uppercase() })
                    }
                }
                Spacer(Modifier.weight(1f))
                Text(stringResource(R.string.count_listening, room?.let { it.members.count { m -> !m.onStage } + it.anonymousListeners } ?: show.listenerCount), color = RabbleColors.TextSecondary, style = MaterialTheme.typography.labelSmall)
            }
            Text(show.title, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
            Row(verticalAlignment = Alignment.CenterVertically) {
                // The host no longer has a MemberTile of their own (above), which is
                // what used to report this position for floating reactions.
                Box(
                    modifier = Modifier.onGloballyPositioned { coords ->
                        val pos = coords.positionInRoot()
                        avatarCentres[show.host.did] = Offset(pos.x + coords.size.width / 2f, pos.y)
                    },
                ) {
                    if (isHost) {
                        HostSelfMicAvatarButton(show.host, onStage = room != null && room.join.role != "audience", micOn = room?.micOn ?: false, onToggleMic = onToggleMic, size = 28)
                    } else {
                        HostAvatarButton(show.host, signedIn, hostFollowing, hostFollowBusy, onToggleHostFollow, 28)
                    }
                }
                Spacer(Modifier.width(8.dp))
                // The host's own Rabble page (mirroring web's
                // internalProfileHref on SpeakerCard): a separate
                // clickable from the avatar's own follow/mic toggle above.
                Text(
                    show.host.displayName ?: "@${show.host.handle}",
                    color = RabbleColors.TextSecondary,
                    modifier = Modifier.clickable(role = Role.Button) { onOpenHost(show.host.did) },
                )
            }
            if (show.tags.isNotEmpty()) Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { show.tags.forEach { Pill(it) } }

            // The stage lives in the top box. Empty seats are drawn as placeholders.
            // Music shows up on stage like any other guest: visible to everyone once
            // a mood is set, and to the host beforehand too so there's a tile to tap
            // to pick one. The host is excluded here: the row above already shows
            // their avatar and name.
            Text(stringResource(R.string.show_section_on_stage), style = MaterialTheme.typography.labelSmall, color = RabbleColors.TextSecondary, fontWeight = FontWeight.SemiBold)
            if (show.saveToPds) {
                Text(
                    stringResource(R.string.show_pds_notice_stage),
                    color = RabbleColors.TextSecondary,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            val stage = room?.members?.let(::stageMembers) ?: emptyList()
            val musicTile: (@Composable () -> Unit)? = room?.let { r ->
                // musicOnStage only matters while live: off air, music is always on
                // stage once a mood is set (there is no audience placement to fall
                // back to). Mirrors SpaceRoom.tsx's Inner.
                val musicStaysOnStage = !r.onAir || show.musicOnStage
                if ((show.musicMood != null && musicStaysOnStage) || (isHost && !r.onAir)) {
                    {
                        MusicTile(
                            baseUrl = baseUrl,
                            spaceId = show.id,
                            moodId = show.musicMood,
                            active = show.musicMood != null && musicStaysOnStage && (!r.onAir || !r.remoteAudio),
                            canPick = isHost,
                            busy = moodBusy,
                            onPick = onMusicPick,
                            isLive = r.onAir,
                        )
                    }
                } else null
            }
            if (stage.isEmpty() && musicTile == null) {
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    repeat(3) { PlaceholderSeat() }
                }
                Text(
                    if (room == null) stringResource(R.string.show_stage_empty_guest) else stringResource(R.string.show_stage_empty_member),
                    color = RabbleColors.TextTertiary,
                    style = MaterialTheme.typography.labelSmall,
                )
            } else {
                // Pseudo-host tiles (mirroring SpaceRoom.tsx's ShareEntry/
                // StageInviteEntry): a share tile for everyone, and a host-only invite
                // tile that disappears once the stage reaches the plan's cap.
                val cap = room?.let(::stageCapFor)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    musicTile?.invoke()
                    stage.forEach { m -> MemberTile(m, large = true, onAvatarCentre = { c -> avatarCentres[m.identity] = c }, onTap = onTapMember?.let { cb -> { cb(m) } }) }
                    ShareStageTile(onShare = onShare)
                    if (isHost && room != null && cap == null) {
                        InviteStageTile(
                            audience = room.members.filter { !it.onStage },
                            invited = room.invited,
                            onInvite = onInvite,
                        )
                    }
                }
            }

            // The studio's own controls: only once connected.
            // The divider is what keeps the on-air toggle from reading as a
            // caption on the last stage tile.
            if (room != null) {
                HorizontalDivider(color = RabbleColors.Divider)
                if (room.join.role == "host") {
                    Button(
                        onClick = onToggleOnAir,
                        enabled = !room.stageBusy,
                        modifier = Modifier.fillMaxWidth().height(52.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = if (room.onAir) RabbleColors.SurfaceRaised else RabbleColors.Live,
                            contentColor = RabbleColors.Text,
                        ),
                    ) {
                        SignalMark(moment = rememberSignalMoment(active = room.onAir), size = 20.dp)
                        Spacer(Modifier.width(8.dp))
                        Text(
                            when {
                                room.stageBusy -> stringResource(R.string.action_working_ellipsis)
                                room.onAir -> stringResource(R.string.show_go_off_air)
                                else -> stringResource(R.string.show_go_on_air)
                            },
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
                if (room.join.role != "audience") {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(onClick = onToggleMic, modifier = Modifier.weight(1f).height(48.dp)) {
                            Text(if (room.micOn) stringResource(R.string.show_mute_mic) else stringResource(R.string.show_unmute_mic))
                        }
                        if (room.join.role == "speaker") {
                            OutlinedButton(onClick = onStepDown, enabled = !room.stageBusy, modifier = Modifier.weight(1f).height(48.dp)) {
                                Text(stringResource(R.string.show_step_down))
                            }
                        }
                    }
                }
            }
        }
    }
}

/** An empty seat on the stage: a faint avatar-sized circle. */
@Composable
private fun PlaceholderSeat() {
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.width(80.dp)) {
        Box(
            Modifier
                .size(64.dp)
                .clip(CircleShape)
                .background(RabbleColors.SurfaceRaised.copy(alpha = 0.6f))
                .border(1.dp, RabbleColors.TextTertiary.copy(alpha = 0.6f), CircleShape),
            contentAlignment = Alignment.Center,
        ) { Text("👤", fontSize = 22.sp, modifier = Modifier.alpha(0.35f)) }
        Spacer(Modifier.height(4.dp))
        Text(stringResource(R.string.show_call_in), style = MaterialTheme.typography.labelSmall, color = RabbleColors.TextTertiary)
    }
}

/**
 * Pseudo-host tile in the on-stage grid: a share action
 * next to the speakers, discoverable without opening the Me screen.
 */
@Composable
private fun ShareStageTile(onShare: () -> Unit) {
    val desc = stringResource(R.string.show_share_tile_desc)
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.width(80.dp)) {
        PlanRing(badge = null, avatarSize = 64) {
            Box(
                modifier = Modifier
                    .size(64.dp)
                    .clip(CircleShape)
                    .background(RabbleColors.Accent)
                    .clickable(role = Role.Button, onClick = onShare)
                    .semantics { contentDescription = desc },
                contentAlignment = Alignment.Center,
            ) { Icon(Icons.Filled.Share, contentDescription = null, tint = RabbleColors.TextOnAccent) }
        }
        Spacer(Modifier.height(4.dp))
        Text(stringResource(R.string.action_share), style = MaterialTheme.typography.labelSmall, color = RabbleColors.Text)
    }
}

/**
 * Host-only pseudo-host tile in the on-stage grid: search
 * the current audience and invite one to the stage, without scrolling down
 * to the raised-hands panel. The caller hides it once the stage reaches the
 * plan's cap (the raised-hands panel's own Invite buttons stay, disabled).
 */
@Composable
private fun InviteStageTile(audience: List<RoomMember>, invited: Set<String>, onInvite: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val desc = stringResource(R.string.show_invite_to_stage_title)
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.width(80.dp)) {
        PlanRing(badge = null, avatarSize = 64) {
            Box(
                modifier = Modifier
                    .size(64.dp)
                    .clip(CircleShape)
                    .background(RabbleColors.Surface)
                    .border(1.dp, RabbleColors.Border, CircleShape)
                    .clickable(role = Role.Button) { open = true }
                    .semantics { contentDescription = desc },
                contentAlignment = Alignment.Center,
            ) { Icon(Icons.Filled.PersonAdd, contentDescription = null, tint = RabbleColors.Text) }
        }
        Spacer(Modifier.height(4.dp))
        Text(stringResource(R.string.action_invite), style = MaterialTheme.typography.labelSmall, color = RabbleColors.Text)
    }
    if (open) {
        StageInviteDialog(
            audience = audience,
            invited = invited,
            onInvite = { identity -> onInvite(identity); open = false },
            onDismiss = { open = false },
        )
    }
}

@Composable
private fun StageInviteDialog(
    audience: List<RoomMember>,
    invited: Set<String>,
    onInvite: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    var query by remember { mutableStateOf("") }
    val candidates = audience.filter { it.identity !in invited }
    val matches = candidates.filter { it.name.contains(query.trim(), ignoreCase = true) }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = RabbleColors.Surface,
        title = { Text(stringResource(R.string.show_invite_to_stage_title), color = RabbleColors.Text) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    // One line only: a wrapping label grows the field past
                    // 56dp on narrow phones; it ellipsizes instead.
                    label = {
                        Text(
                            stringResource(R.string.show_invite_search_placeholder),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    },
                    placeholder = {
                        Text(
                            stringResource(R.string.show_invite_search_placeholder),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    },
                    leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (matches.isEmpty()) {
                    Text(
                        when {
                            audience.isEmpty() -> stringResource(R.string.show_invite_no_listeners)
                            candidates.isEmpty() -> stringResource(R.string.show_invite_all_invited)
                            else -> stringResource(R.string.show_invite_no_matches)
                        },
                        color = RabbleColors.TextSecondary,
                        style = MaterialTheme.typography.bodySmall,
                    )
                } else {
                    Column(
                        Modifier.heightIn(max = 280.dp).verticalScroll(rememberScrollState()),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        matches.forEach { m ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 44.dp)
                                    .clickable(role = Role.Button) { onInvite(m.identity) }
                                    .padding(horizontal = 4.dp, vertical = 6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                PlanRing(m.planBadge, 32) { Avatar(name = m.name, avatarUrl = m.avatarUrl, size = 32) }
                                Text(m.name, color = RabbleColors.Text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(onClick = onDismiss, modifier = Modifier.height(44.dp)) { Text(stringResource(R.string.action_cancel)) } },
    )
}

/**
 * Whether the room panel has anything left to show for a connected room
 * now that the on-air control and the mute/step-down row live
 * in the studio box, what's left is notices — the anonymous line, the
 * duration and listen-limit countdowns once they're inside their own
 * 10-minute window, the off-air body (and, with it, the limit-reached line
 * and the weekly usage notice, both off-air only), and any server notice.
 * [now] is the caller's own clock rather than the system clock, so this
 * stays pure and unit-testable on the JVM, the same as [stageMembers] and
 * [offAirPromptFor].
 */
internal fun roomPanelHasContent(room: RoomState.Connected, now: Long): Boolean {
    val onStage = room.join.role != "audience"
    if (room.join.anonymous) return true
    if (room.onAir && room.endsAt != null && room.endsAt - now <= DURATION_COUNTDOWN_MS) return true
    if (!onStage && room.listenLimitEndsAt != null && room.listenLimitEndsAt - now <= LISTEN_LIMIT_COUNTDOWN_MS) return true
    if (!room.onAir) return true
    if (room.notice != null) return true
    return false
}

@Composable
private fun RoomPanel(
    show: Show,
    room: RoomState,
    signedIn: Boolean,
    isHost: Boolean,
    weeklyShowUsage: WeeklyShowUsage?,
    reminded: Boolean,
    remindBusy: Boolean,
    onToggleRemind: () -> Unit,
    hostFollowing: Boolean,
    hostFollowBusy: Boolean,
    onToggleHostFollow: () -> Unit,
    showFollowing: Boolean,
    showFollowBusy: Boolean,
    onToggleShowFollow: () -> Unit,
    claiming: Boolean,
    onClaim: () -> Unit,
    onJoin: () -> Unit,
    onDurationLimitReached: () -> Unit,
    onListenLimitReached: () -> Unit,
    onAnonLimitReached: () -> Unit,
    onLogin: () -> Unit,
    onOpenMe: () -> Unit,
) {
    val onDescription = stringResource(R.string.state_on)
    val offDescription = stringResource(R.string.state_off)
    // "you are tuned in": fires once, the moment the join/listen button is pressed.
    var joinTapped by remember { mutableStateOf(false) }
    // The panel is notices only now that the on-air control and the stage
    // row live in the studio box: ticked so a countdown banner
    // entering its last-10-minutes window still shows the card, not just a
    // recomposition triggered by something else.
    var now by remember { mutableStateOf(System.currentTimeMillis()) }
    LaunchedEffect(room is RoomState.Connected) {
        while (room is RoomState.Connected) {
            now = System.currentTimeMillis()
            delay(1000)
        }
    }
    if (room is RoomState.Connected && !roomPanelHasContent(room, now)) return
    Card {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            when (room) {
                RoomState.Idle, is RoomState.Failed -> {
                    if (room is RoomState.Failed) {
                        Text(room.message, color = RabbleColors.LiveText)
                        // Weekly listen limit: shown next to the
                        // refused-join message, with the reset time and — no
                        // payment flow yet — a link to the account
                        // page instead, mirroring SpacePageClient.tsx's listenLimitNotice.
                        if (room.code == "weekly_listen_limit") {
                            room.resetsAt?.let {
                                Text(
                                    stringResource(R.string.listen_limit_resets_at, formatWhen(it)),
                                    color = RabbleColors.TextSecondary,
                                    style = MaterialTheme.typography.bodySmall,
                                )
                            }
                            OutlinedButton(onClick = onOpenMe, modifier = Modifier.fillMaxWidth().height(44.dp)) {
                                Text(stringResource(R.string.listen_limit_upgrade_link))
                            }
                        }
                        // Anonymous listener whose five-minute budget is used up
                        // (issue #865): the message above explains it, this is the
                        // way back in. Signing in re-joins the same show's audience.
                        if (room.code == "anonymous_limit" && !signedIn) {
                            Button(onClick = onLogin, modifier = Modifier.fillMaxWidth().height(48.dp)) {
                                Text(stringResource(R.string.action_sign_in))
                            }
                        }
                    }
                    if (signedIn && show.host.isSystem) {
                        // Hostless placeholder show: any signed-in viewer
                        // can become its host, live or off air alike.
                        Text(stringResource(R.string.show_hostless_notice), color = RabbleColors.TextSecondary)
                        Button(onClick = onClaim, enabled = !claiming, modifier = Modifier.fillMaxWidth().height(48.dp)) {
                            Text(if (claiming) stringResource(R.string.show_becoming_host) else stringResource(R.string.show_become_host))
                        }
                    }
                    if (!show.isLive && !isHost) {
                        // Scheduled, just off air, or ended: three different prompts.
                        val offAirPrompt = offAirPromptFor(show.status)
                        val offAir = offAirPrompt == OffAirPrompt.JOIN
                        Text(
                            when (offAirPrompt) {
                                OffAirPrompt.SCHEDULED -> show.scheduledAt?.let { stringResource(R.string.show_not_started_scheduled, formatWhen(it)) } ?: stringResource(R.string.show_not_started)
                                OffAirPrompt.JOIN -> stringResource(R.string.show_off_air_join_prompt)
                                OffAirPrompt.NOTIFY -> stringResource(R.string.show_off_air_notify_prompt)
                            },
                            color = RabbleColors.TextSecondary,
                        )
                        if (!offAir) {
                            if (signedIn) {
                                Button(
                                    onClick = onToggleRemind,
                                    enabled = !remindBusy,
                                    modifier = Modifier.fillMaxWidth().height(48.dp)
                                        .semantics { stateDescription = if (reminded) onDescription else offDescription },
                                ) {
                                    Icon(if (reminded) Icons.Filled.NotificationsActive else Icons.Outlined.Notifications, contentDescription = null)
                                    Spacer(Modifier.width(8.dp))
                                    Text(if (remindBusy) stringResource(R.string.action_saving_ellipsis) else if (reminded) stringResource(R.string.show_notified_on) else stringResource(R.string.show_notify_me))
                                }
                                Text(
                                    if (reminded) stringResource(R.string.show_notify_on_body)
                                    else stringResource(R.string.show_notify_off_body),
                                    color = RabbleColors.TextTertiary,
                                    style = MaterialTheme.typography.bodySmall,
                                )
                            } else {
                                OutlinedButton(onClick = onLogin, modifier = Modifier.fillMaxWidth().height(48.dp)) { Text(stringResource(R.string.show_sign_in_notify)) }
                            }
                        }
                        if (signedIn && !show.host.isSystem) {
                            val hostName = show.host.displayName ?: "@${show.host.handle}"
                            OutlinedButton(
                                onClick = onToggleHostFollow,
                                enabled = !hostFollowBusy,
                                modifier = Modifier.fillMaxWidth().height(48.dp)
                                    .semantics { stateDescription = if (hostFollowing) onDescription else offDescription },
                            ) {
                                Icon(if (hostFollowing) Icons.Filled.NotificationsActive else Icons.Outlined.Notifications, contentDescription = null)
                                Spacer(Modifier.width(8.dp))
                                Text(if (hostFollowBusy) stringResource(R.string.action_saving_ellipsis) else if (hostFollowing) stringResource(R.string.show_following_host, hostName) else stringResource(R.string.show_follow_host, hostName))
                            }
                            Text(
                                if (hostFollowing) stringResource(R.string.show_host_follow_on_body, hostName)
                                else stringResource(R.string.show_host_follow_off_body, hostName),
                                color = RabbleColors.TextTertiary,
                                style = MaterialTheme.typography.bodySmall,
                            )
                        }
                        if (signedIn && show.isNamedShow) {
                            OutlinedButton(
                                onClick = onToggleShowFollow,
                                enabled = !showFollowBusy,
                                modifier = Modifier.fillMaxWidth().height(48.dp)
                                    .semantics { stateDescription = if (showFollowing) onDescription else offDescription },
                            ) {
                                Icon(if (showFollowing) Icons.Filled.NotificationsActive else Icons.Outlined.Notifications, contentDescription = null)
                                Spacer(Modifier.width(8.dp))
                                Text(if (showFollowBusy) stringResource(R.string.action_saving_ellipsis) else if (showFollowing) stringResource(R.string.show_following_host, show.title) else stringResource(R.string.show_follow_host, show.title))
                            }
                            Text(
                                if (showFollowing) stringResource(R.string.show_follow_on_body, show.title)
                                else stringResource(R.string.show_follow_off_body, show.title),
                                color = RabbleColors.TextTertiary,
                                style = MaterialTheme.typography.bodySmall,
                            )
                        }
                        if (offAir) {
                            // Off air, not scheduled: every listener, signed in or anonymous, can
                            // join early and sit in the audience ready for on air.
                            Button(onClick = onJoin, modifier = Modifier.fillMaxWidth().height(48.dp)) {
                                Text(stringResource(R.string.action_join))
                            }
                            Text(
                                stringResource(R.string.show_off_air_join_caption),
                                color = RabbleColors.TextTertiary,
                                style = MaterialTheme.typography.bodySmall,
                            )
                            if (!signedIn) {
                                // Join replaced the anonymous viewer's only reminder affordance
                                // here; keep a way to sign in so this screen isn't a dead end.
                                OutlinedButton(onClick = onLogin, modifier = Modifier.fillMaxWidth().height(48.dp)) {
                                    Text(stringResource(R.string.action_sign_in))
                                }
                            }
                        }
                    } else if (!signedIn) {
                        Text(
                            stringResource(R.string.show_anon_listen_body),
                            color = RabbleColors.TextSecondary,
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(onClick = { joinTapped = true; onJoin() }, modifier = Modifier.weight(1f).height(48.dp)) {
                                SignalMark(moment = if (joinTapped) SignalMoment.In else SignalMoment.Quiet, size = 18.dp)
                                Spacer(Modifier.width(8.dp))
                                Text(stringResource(R.string.action_listen))
                            }
                            OutlinedButton(onClick = onLogin, modifier = Modifier.weight(1f).height(48.dp)) { Text(stringResource(R.string.action_sign_in)) }
                        }
                    } else {
                        Text(
                            if (show.isLive) stringResource(R.string.show_join_live_body) else stringResource(R.string.show_join_offair_body),
                            color = RabbleColors.TextSecondary,
                        )
                        Button(onClick = { joinTapped = true; onJoin() }, modifier = Modifier.fillMaxWidth().height(48.dp)) {
                            SignalMark(moment = if (joinTapped) SignalMoment.In else SignalMoment.Quiet, size = 18.dp)
                            Spacer(Modifier.width(8.dp))
                            Text(stringResource(R.string.action_join))
                        }
                    }
                }
                is RoomState.NoAccess -> Text(room.message, color = RabbleColors.LiveText)
                is RoomState.Joining -> Text(stringResource(R.string.status_connecting_ellipsis), color = RabbleColors.TextSecondary)
                is RoomState.Connected -> {
                    val onStage = room.join.role != "audience"
                    // The only one of the four status lines that carries information
                    // the rest of the screen does not: everyone else's role now reads
                    // from the studio's own controls and their tile on stage or in
                    // LISTENING.
                    if (room.join.anonymous) {
                        Text(
                            stringResource(R.string.show_status_anonymous),
                            color = RabbleColors.TextSecondary,
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                    if (room.onAir) {
                        ShowDurationBanner(
                            endsAtMillis = room.endsAt,
                            onLimitReached = if (room.join.role == "host") onDurationLimitReached else null,
                        )
                    }
                    if (!onStage) {
                        if (room.join.anonymous) {
                            // An anonymous listener's binding constraint is their
                            // five-minute budget (issue #865), not the weekly cap:
                            // it's metered only while on air, so the banner (and
                            // its countdown) shows only then.
                            if (room.onAir) {
                                AnonListenLimitBanner(endsAtMillis = room.anonLimitEndsAt, onLimitReached = onAnonLimitReached)
                            }
                        } else {
                            ListenLimitBanner(endsAtMillis = room.listenLimitEndsAt, onLimitReached = onListenLimitReached)
                        }
                    }
                    if (!room.onAir) {
                        if (room.join.role == "host" && room.limitReachedMinutes != null) {
                            Text(
                                stringResource(R.string.show_limit_reached, room.limitReachedMinutes),
                                color = RabbleColors.LiveText,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                        Text(
                            when {
                                room.join.role == "host" -> stringResource(R.string.show_offair_host_body)
                                onStage -> stringResource(R.string.show_offair_stage_body)
                                else -> stringResource(R.string.show_offair_audience_body)
                            },
                            color = RabbleColors.TextSecondary,
                            style = MaterialTheme.typography.bodySmall,
                        )
                        if (room.join.role == "host") {
                            weeklyShowUsage?.let { WeeklyShowUsageNotice(it) }
                        }
                    }
                    room.notice?.let { Text(it, color = RabbleColors.TextSecondary, style = MaterialTheme.typography.bodySmall) }
                }
            }
        }
    }
}

/** Host only: audience members asking to speak, each with an invite button. */
@Composable
private fun RaisedHandsPanel(room: RoomState.Connected, onInvite: (String) -> Unit) {
    val hands = room.members.filter { !it.onStage && it.handRaised }
    if (hands.isEmpty()) return
    val stageCap = stageCapFor(room)
    Card {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(stringResource(R.string.show_raised_hands_section, hands.size), style = MaterialTheme.typography.labelSmall, color = RabbleColors.Accent2Dark, fontWeight = FontWeight.SemiBold)
            if (stageCap != null) {
                Text(
                    stringResource(R.string.show_stage_full, stageCap.limit) +
                        if (stageCap.isFreeHost) " " + stringResource(R.string.show_stage_full_upgrade_hint) else "",
                    color = RabbleColors.TextSecondary,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            hands.forEach { m ->
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    PlanRing(m.planBadge, 36) { Avatar(name = m.name, avatarUrl = m.avatarUrl, size = 36) }
                    Text(
                        "✋ " + m.name,
                        color = RabbleColors.Text,
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (m.identity in room.invited) {
                        Text(stringResource(R.string.show_invited_status), color = RabbleColors.TextSecondary, style = MaterialTheme.typography.labelMedium)
                    } else {
                        Button(onClick = { onInvite(m.identity) }, enabled = stageCap == null, modifier = Modifier.height(44.dp)) { Text(stringResource(R.string.action_invite)) }
                    }
                }
            }
        }
    }
}

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun AudiencePanel(
    room: RoomState.Connected,
    avatarCentres: MutableMap<String, Offset>,
    /** Music removed from stage while live; shown last, like a listener. */
    musicGuest: Boolean,
    isHost: Boolean,
    onInviteMusic: () -> Unit,
    onTapMember: ((RoomMember) -> Unit)?,
) {
    val audience = room.members.filter { !it.onStage }
    val listening = audience.size + room.anonymousListeners
    Card {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(stringResource(R.string.show_listening_section, listening), style = MaterialTheme.typography.labelSmall, color = RabbleColors.TextSecondary, fontWeight = FontWeight.SemiBold)
            if (audience.isEmpty() && !musicGuest) {
                Text(
                    if (room.anonymousListeners > 0) stringResource(R.string.show_anon_listening_count, room.anonymousListeners) else stringResource(R.string.show_audience_empty),
                    color = RabbleColors.TextSecondary,
                )
            } else {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    audience.forEach { m -> MemberTile(m, large = false, onAvatarCentre = { c -> avatarCentres[m.identity] = c }, onTap = onTapMember?.let { cb -> { cb(m) } }) }
                    if (musicGuest) MusicListenerTile(isHost = isHost, onInvite = onInviteMusic)
                }
                if (room.anonymousListeners > 0) {
                    Text(stringResource(R.string.show_anon_listening_suffix, room.anonymousListeners), color = RabbleColors.TextSecondary, style = MaterialTheme.typography.labelSmall)
                }
            }
        }
    }
}

/**
 * Music parked in the audience/listening list after the host removes it
 * from the stage while live. Visible to everyone; only
 * the host gets the Invite control that puts it back on stage with the
 * same mood automatically.
 */
@Composable
private fun MusicListenerTile(isHost: Boolean, onInvite: () -> Unit) {
    val description = if (isHost) stringResource(R.string.show_music_invite_desc) else stringResource(R.string.music_label)
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .width(60.dp)
            .then(if (isHost) Modifier.clickable(role = Role.Button, onClick = onInvite) else Modifier)
            .clearAndSetSemantics {
                contentDescription = description
            },
    ) {
        PlanRing(badge = null, avatarSize = 44) {
            Box(
                modifier = Modifier.size(44.dp).clip(CircleShape).background(RabbleColors.Ink),
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Filled.MusicNote, contentDescription = null, tint = RabbleColors.TextOnInk)
            }
        }
        Spacer(Modifier.height(4.dp))
        Text(
            if (isHost) stringResource(R.string.action_invite) else stringResource(R.string.music_label),
            style = MaterialTheme.typography.labelSmall,
            color = if (isHost) RabbleColors.Accent else RabbleColors.Text,
            fontWeight = if (isHost) FontWeight.SemiBold else FontWeight.Normal,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
        )
    }
}

@Composable
private fun MemberTile(member: RoomMember, large: Boolean, onAvatarCentre: (Offset) -> Unit, onTap: (() -> Unit)? = null) {
    val size = if (large) 64 else 44
    val you = stringResource(R.string.member_you)
    val suffixHost = stringResource(R.string.member_suffix_host)
    val suffixHandRaised = stringResource(R.string.member_suffix_hand_raised)
    val suffixMuted = stringResource(R.string.member_suffix_muted)
    val description = buildString {
        append(if (member.isLocal) you else member.name)
        if (member.isHost) append(suffixHost)
        if (member.handRaised) append(suffixHandRaised)
        if (member.onStage && !member.micOn) append(suffixMuted)
    }
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .width((size + 16).dp)
            .then(if (onTap != null) Modifier.clickable(role = Role.Button, onClick = onTap) else Modifier)
            .clearAndSetSemantics { contentDescription = description },
    ) {
        PlanRing(member.planBadge, size) {
            Box(
                contentAlignment = Alignment.BottomEnd,
                modifier = Modifier.onGloballyPositioned { coords ->
                    val pos = coords.positionInRoot()
                    onAvatarCentre(Offset(pos.x + coords.size.width / 2f, pos.y))
                },
            ) {
                Avatar(
                    name = member.name,
                    avatarUrl = member.avatarUrl,
                    size = size,
                    ring = if (member.speaking) RabbleColors.Success else null,
                )
                if (member.onStage && !member.micOn) {
                    Box(
                        Modifier
                            .size(18.dp)
                            .clip(RoundedCornerShape(9.dp))
                            .background(RabbleColors.Surface),
                        contentAlignment = Alignment.Center,
                    ) { Text("🔇", fontSize = 10.sp) }
                }
                if (member.handRaised) {
                    Box(
                        Modifier
                            .size(20.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(RabbleColors.Highlight)
                            .border(1.dp, RabbleColors.Border, RoundedCornerShape(10.dp)),
                        contentAlignment = Alignment.Center,
                    ) { Text("✋", fontSize = 11.sp) }
                }
            }
        }
        Spacer(Modifier.height(4.dp))
        Text(
            if (member.isLocal) you else member.name,
            style = MaterialTheme.typography.labelSmall,
            color = RabbleColors.Text,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
        )
        if (member.isHost) {
            Text(stringResource(R.string.member_host_label), style = MaterialTheme.typography.labelSmall, color = RabbleColors.Accent)
        }
    }
}

/** Pinned to the bottom of the show: one tap to react, and an exit that asks first. */
@Composable
private fun ReactionBar(
    onReact: (String) -> Unit,
    onLeave: () -> Unit,
    /** null hides the hand button (anonymous listeners and the stage). */
    handRaised: Boolean? = null,
    onToggleHand: () -> Unit = {},
) {
    Surface(color = RabbleColors.Surface, tonalElevation = 3.dp) {
        Row(
            Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 12.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.SpaceEvenly,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val onDescription = stringResource(R.string.state_on)
            val offDescription = stringResource(R.string.state_off)
            REACTIONS.forEach { emoji ->
                val reactDescription = stringResource(R.string.show_react_with, emoji)
                Box(
                    Modifier
                        .size(52.dp)
                        .clip(CircleShape)
                        .background(RabbleColors.SurfaceRaised)
                        .clickable(role = Role.Button) { onReact(emoji) }
                        .clearAndSetSemantics { contentDescription = reactDescription },
                    contentAlignment = Alignment.Center,
                ) {
                    Text(emoji, fontSize = 26.sp, color = RabbleColors.Text)
                }
            }
            if (handRaised != null) {
                val handDescription = if (handRaised) stringResource(R.string.show_lower_hand) else stringResource(R.string.show_raise_hand)
                Box(
                    Modifier
                        .size(52.dp)
                        .clip(CircleShape)
                        .background(if (handRaised) RabbleColors.Highlight else RabbleColors.SurfaceRaised)
                        .border(if (handRaised) 2.dp else 0.dp, if (handRaised) RabbleColors.Border else RabbleColors.SurfaceRaised, CircleShape)
                        .clickable(role = Role.Button, onClick = onToggleHand)
                        .clearAndSetSemantics {
                            contentDescription = handDescription
                            stateDescription = if (handRaised) onDescription else offDescription
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Text("✋", fontSize = 26.sp)
                }
            }
            Box(
                Modifier
                    .size(52.dp)
                    .clip(CircleShape)
                    .background(RabbleColors.Live.copy(alpha = 0.18f))
                    .clickable(role = Role.Button, onClick = onLeave),
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.AutoMirrored.Filled.ExitToApp, contentDescription = stringResource(R.string.show_leave_desc), tint = RabbleColors.LiveText)
            }
        }
    }
}

/**
 * The chip's opacity, scale and how far through its rise/drift it is, at one
 * point in its lifetime. With reduced motion it holds at full strength and
 * never moves; [FloatingReaction] still keeps it on screen for the same
 * [REACTION_FLOAT_MS] window, just without animating it there.
 */
internal data class ReactionMotion(val alpha: Float, val scale: Float, val motion: Float)

internal fun reactionMotion(progress: Float, reduceMotion: Boolean): ReactionMotion {
    if (reduceMotion) return ReactionMotion(alpha = 1f, scale = 1f, motion = 0f)
    val p = progress
    // Pop in over the first 8%, hold solid until 60%, then fade out.
    val alpha = when {
        p < 0.08f -> p / 0.08f
        p < 0.6f -> 1f
        else -> (1f - p) / 0.4f
    }
    val scale = when {
        p < 0.15f -> 1.35f - 0.35f * (p / 0.15f)
        else -> 1f - 0.05f * ((p - 0.15f) / 0.85f)
    }
    return ReactionMotion(alpha = alpha, scale = scale, motion = p)
}

/**
 * How far left of the avatar's x-centre the chip's box should sit so the
 * chip itself — [chipWidthDp] wide, measured, not guessed — ends up
 * centred there. Pulled out of [FloatingReaction] beside [reactionMotion]
 * because the chip's width is exactly what last went stale here: it
 * was a hardcoded offset sized for the old name+avatar pill, left behind
 * when the chip shrank to the bare emoji.
 */
internal fun reactionChipXOffset(chipWidthDp: Float): Float = -chipWidthDp / 2f

/**
 * Where a chip starts for a sender whose avatar centre sits at [yDp] in an
 * [overlayHeightDp]-tall overlay, or null for the bottom-centre fallback. A
 * tile that has just scrolled past the bottom edge keeps its column: the
 * chip starts just above the bottom, no higher than 38dp above the tile, so
 * it still reads as rising from the sender (mirrors the web's bounded lift).
 * [allowLift] is false under reduced motion, where the chip never moves and
 * a start position behind the bottom bar would stay invisible for its whole
 * life, so that case falls back to the always-visible bottom-centre rise.
 */
internal fun reactionStartY(yDp: Dp, overlayHeightDp: Dp, allowLift: Boolean = true): Dp? = when {
    yDp in 140.dp..overlayHeightDp -> yDp - 56.dp
    allowLift && yDp - overlayHeightDp in 0.dp..40.dp -> (overlayHeightDp - 20.dp).coerceAtLeast(yDp - 38.dp)
    else -> null
}

/**
 * An emoji rising from the top of someone's avatar in the people panel and
 * fading out, like the web room. Positions are root px, converted back to
 * dp for the offset modifier.
 */
@Composable
private fun FloatingReaction(item: FloatingEmoji, overlayOrigin: Offset, overlayHeight: Int, reduceMotion: Boolean) {
    val progress = remember(item.id) { Animatable(0f) }
    LaunchedEffect(item.id, reduceMotion) {
        if (!reduceMotion) progress.animateTo(1f, animationSpec = tween(REACTION_FLOAT_MS, easing = LinearEasing))
    }
    val motion = reactionMotion(progress.value, reduceMotion)
    val alpha = motion.alpha
    val scale = motion.scale
    val drift = (item.jitter * motion.motion).dp
    val density = LocalDensity.current
    // Starts at 0 for the chip's first frame, before onGloballyPositioned below
    // has measured it; that frame renders at alpha ~0 (reactionMotion's pop-in),
    // so the brief, uncentred offset it produces is not visible.
    var chipWidthPx by remember(item.id) { mutableStateOf(0) }
    val chip: @Composable () -> Unit = {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier
                .onGloballyPositioned { chipWidthPx = it.size.width }
                .alpha(alpha)
                .scale(scale)
                .clip(RoundedCornerShape(999.dp))
                .background(RabbleColors.SurfaceRaised)
                .border(1.dp, RabbleColors.TextTertiary, RoundedCornerShape(999.dp))
                .padding(horizontal = 8.dp, vertical = 4.dp),
        ) {
            Text(item.emoji, fontSize = 28.sp)
        }
    }
    // Rise from the sender's avatar when there is room above it; an avatar
    // at the top of the screen (the host's, usually) has none, so those
    // reactions rise from the bottom bar instead and stay visible.
    val origin = item.origin
    val yDp = origin?.let { with(density) { (it.y - overlayOrigin.y).toDp() } }
    val overlayHeightDp = with(density) { overlayHeight.toDp() }
    // Under reduced motion the chip never moves, so a start position behind
    // the bottom bar would stay invisible: the lift is disabled and those
    // tiles use the always-visible bottom-centre fallback instead.
    val startY = yDp?.let { reactionStartY(it, overlayHeightDp, allowLift = !reduceMotion) }
    if (origin != null && yDp != null && startY != null) {
        val xDp = with(density) { (origin.x - overlayOrigin.x).toDp() }
        val room = (yDp - 60.dp).coerceAtMost(220.dp)
        val rise = room * motion.motion
        val chipWidthDp = with(density) { chipWidthPx.toDp() }
        Box(Modifier.offset(x = xDp + reactionChipXOffset(chipWidthDp.value).dp + drift, y = startY - rise)) { chip() }
    } else {
        val rise = (motion.motion * 260).dp
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
            Box(Modifier.offset(x = drift, y = (-16).dp - rise)) { chip() }
        }
    }
}

internal fun formatWhen(iso: String, locale: java.util.Locale = java.util.Locale.getDefault()): String = runCatching {
    val t = java.time.OffsetDateTime.parse(iso)
    t.atZoneSameInstant(java.time.ZoneId.systemDefault())
        .format(
            java.time.format.DateTimeFormatter.ofLocalizedDateTime(
                java.time.format.FormatStyle.MEDIUM,
                java.time.format.FormatStyle.SHORT,
            ).withLocale(locale),
        )
}.getOrDefault(iso)

private const val DURATION_COUNTDOWN_MS = 10 * 60 * 1000L
private const val DURATION_WARNING_MS = 5 * 60 * 1000L

/**
 * Duration cap countdown: renders nothing more than 10
 * minutes before [endsAtMillis], a plain status inside that window, a
 * warning inside the last 5 minutes — mirroring ShowDurationBanner.tsx.
 * [onLimitReached] fires once, the moment it reaches zero; only the host's
 * call site passes one, so only the host's own client ends the show.
 */
@Composable
private fun ShowDurationBanner(endsAtMillis: Long?, onLimitReached: (() -> Unit)? = null) {
    if (endsAtMillis == null) return
    var now by remember(endsAtMillis) { mutableStateOf(System.currentTimeMillis()) }
    // Keyed on endsAtMillis alone: onLimitReached is
    // a fresh `::method` reference on every recomposition of the host
    // screen (a member joining, the stage poll), which would otherwise
    // restart this effect — resetting `fired` — and fire the host's own
    // end-of-show call a second time right as its own setOnAir() busy-state
    // triggers that very recomposition. rememberUpdatedState always calls
    // the latest callback without restarting the loop.
    val latestOnLimitReached by rememberUpdatedState(onLimitReached)
    LaunchedEffect(endsAtMillis) {
        var fired = false
        while (true) {
            now = System.currentTimeMillis()
            if (!fired && now >= endsAtMillis) {
                fired = true
                latestOnLimitReached?.invoke()
            }
            delay(1000)
        }
    }
    val remaining = endsAtMillis - now
    if (remaining > DURATION_COUNTDOWN_MS) return
    val warning = remaining <= DURATION_WARNING_MS
    Text(
        if (remaining > 0) stringResource(R.string.show_duration_ends_in, formatRemaining(remaining)) else stringResource(R.string.show_duration_reached_limit),
        color = if (warning) RabbleColors.LiveText else RabbleColors.TextSecondary,
        fontWeight = if (warning) FontWeight.SemiBold else FontWeight.Normal,
    )
}

private const val LISTEN_LIMIT_COUNTDOWN_MS = 10 * 60 * 1000L
private const val LISTEN_LIMIT_WARNING_MS = 5 * 60 * 1000L

/**
 * Weekly listen limit countdown: same shape as
 * [ShowDurationBanner] — renders nothing more than 10 minutes before
 * [endsAtMillis], a plain status inside that window, a warning inside the
 * last 5 minutes — mirroring ListenLimitBanner.tsx. [onLimitReached] fires
 * once, at zero, so the audience client can disconnect itself rather than
 * waiting on the server's cron backstop.
 */
@Composable
private fun ListenLimitBanner(endsAtMillis: Long?, onLimitReached: (() -> Unit)? = null) {
    if (endsAtMillis == null) return
    var now by remember(endsAtMillis) { mutableStateOf(System.currentTimeMillis()) }
    val latestOnLimitReached by rememberUpdatedState(onLimitReached)
    LaunchedEffect(endsAtMillis) {
        var fired = false
        while (true) {
            now = System.currentTimeMillis()
            if (!fired && now >= endsAtMillis) {
                fired = true
                latestOnLimitReached?.invoke()
            }
            delay(1000)
        }
    }
    val remaining = endsAtMillis - now
    if (remaining > LISTEN_LIMIT_COUNTDOWN_MS) return
    val warning = remaining <= LISTEN_LIMIT_WARNING_MS
    Text(
        if (remaining > 0) stringResource(R.string.listen_limit_remaining, formatRemaining(remaining)) else stringResource(R.string.listen_limit_reached),
        color = if (warning) RabbleColors.LiveText else RabbleColors.TextSecondary,
        fontWeight = if (warning) FontWeight.SemiBold else FontWeight.Normal,
    )
}

/**
 * The anonymous listener's five-minute budget countdown (issue #865). Unlike
 * [ListenLimitBanner] it is always inside its own (five-minute) warning window,
 * so it is always shown in the warning style; it fires [onLimitReached] once,
 * at zero, so the client can drop the listener onto the sign-in prompt.
 * Mirrors the `anonymous` variant of ListenLimitBanner.tsx.
 */
@Composable
private fun AnonListenLimitBanner(endsAtMillis: Long?, onLimitReached: (() -> Unit)? = null) {
    if (endsAtMillis == null) return
    var now by remember(endsAtMillis) { mutableStateOf(System.currentTimeMillis()) }
    val latestOnLimitReached by rememberUpdatedState(onLimitReached)
    LaunchedEffect(endsAtMillis) {
        var fired = false
        while (true) {
            now = System.currentTimeMillis()
            if (!fired && now >= endsAtMillis) {
                fired = true
                latestOnLimitReached?.invoke()
            }
            delay(1000)
        }
    }
    val remaining = endsAtMillis - now
    Text(
        if (remaining > 0) stringResource(R.string.anon_listen_remaining, formatRemaining(remaining)) else stringResource(R.string.anon_listen_reached),
        color = RabbleColors.LiveText,
        fontWeight = FontWeight.SemiBold,
    )
}

private fun formatRemaining(ms: Long): String {
    val totalSeconds = ((ms + 999) / 1000).coerceAtLeast(0)
    val minutes = totalSeconds / 60
    val seconds = totalSeconds % 60
    return "%d:%02d".format(minutes, seconds)
}

private fun formatClock(ms: Int): String {
    val total = ms / 1000
    val h = total / 3600
    val m = (total % 3600) / 60
    val s = total % 60
    return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%d:%02d".format(m, s)
}

/**
 * Plays a finished show's recording with the platform MediaPlayer. The
 * audio URL redirects to a short-lived signed object URL; MediaPlayer
 * follows it and streams with range requests, so seeking works.
 */
/**
 * One glyph per mood so a guest's tile is recognizable at a glance; moods
 * without a listed icon (or no mood picked) fall back to MusicNote. Mirrors
 * MOOD_ICONS in src/components/MusicCard.tsx.
 */
private val MOOD_ICONS: Map<String, ImageVector> = mapOf(
    "lounge" to Icons.Filled.LocalBar,
    "upbeat" to Icons.Filled.AutoAwesome,
    "focus" to Icons.Filled.Psychology,
    "groove" to Icons.Filled.Album,
)

/**
 * Pre-show music: plays the mood's tracks locally while [active] (off air,
 * or on air with nobody publishing audio, as in the demo shows). Each phone
 * runs its own player; nothing goes into the room or the recording. Hosts
 * pick the mood here while off air.
 */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun MusicTile(
    baseUrl: String,
    spaceId: String,
    moodId: String?,
    active: Boolean,
    canPick: Boolean,
    busy: Boolean,
    onPick: (String?) -> Unit,
    isLive: Boolean = false,
) {
    val context = LocalContext.current
    val mood = Music.mood(moodId)
    val playlist = remember(moodId, spaceId) { mood?.let { Music.playlist(it, spaceId) } ?: emptyList() }
    var index by remember(moodId) { mutableStateOf(0) }
    val track = if (playlist.isEmpty()) null else playlist[index % playlist.size]
    val url = track?.let { Music.url(baseUrl, it) }
    val playing = active && url != null
    var error by remember { mutableStateOf<String?>(null) }
    val player = remember { MediaPlayer() }
    var preparedUrl by remember { mutableStateOf<String?>(null) }
    var menuOpen by remember { mutableStateOf(false) }

    DisposableEffect(Unit) {
        player.setAudioAttributes(
            AudioAttributes.Builder().setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).setUsage(AudioAttributes.USAGE_MEDIA).build()
        )
        onDispose { runCatching { player.release() } }
    }
    LaunchedEffect(playing, url) {
        if (!playing || url == null) {
            runCatching { if (player.isPlaying) player.pause() }
            return@LaunchedEffect
        }
        if (url == preparedUrl) {
            runCatching { player.start() }
            return@LaunchedEffect
        }
        runCatching {
            player.reset()
            preparedUrl = null
            player.setOnPreparedListener { mp ->
                preparedUrl = url
                mp.setVolume(0.35f, 0.35f)
                mp.start()
            }
            player.setOnCompletionListener { if (playlist.isNotEmpty()) index = (index + 1) % playlist.size }
            player.setOnErrorListener { _, what, extra ->
                error = context.getString(R.string.show_music_error, what, extra)
                true
            }
            player.setDataSource(url)
            player.prepareAsync()
        }.onFailure { error = it.message }
    }

    val musicActionsDescription = (if (canPick) stringResource(R.string.show_music_actions_desc) else stringResource(R.string.music_label)) +
        if (!playing) stringResource(R.string.member_suffix_muted) else ""
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.width(80.dp)) {
        PlanRing(badge = null, avatarSize = 64) {
            Box(contentAlignment = Alignment.BottomEnd) {
                Box(
                    modifier = Modifier
                        .size(64.dp)
                        .clip(CircleShape)
                        .background(RabbleColors.Ink)
                        .then(if (canPick) Modifier.clickable(role = Role.Button) { menuOpen = true } else Modifier)
                        .semantics {
                            contentDescription = musicActionsDescription
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        mood?.let { MOOD_ICONS[it.id] } ?: Icons.Filled.MusicNote,
                        contentDescription = null,
                        tint = RabbleColors.TextOnInk,
                    )
                }
                if (!playing) {
                    Box(
                        Modifier
                            .size(18.dp)
                            .clip(RoundedCornerShape(9.dp))
                            .background(RabbleColors.Surface)
                            .clearAndSetSemantics {},
                        contentAlignment = Alignment.Center,
                    ) { Text("🔇", fontSize = 10.sp) }
                }
                if (canPick) {
                    DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                        Text(
                            if (isLive) stringResource(R.string.show_music_live_note) else stringResource(R.string.show_music_preshow_note),
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp).width(220.dp),
                            style = MaterialTheme.typography.labelSmall,
                            color = RabbleColors.TextTertiary,
                        )
                        Music.MOODS.forEach { m ->
                            DropdownMenuItem(
                                text = { Text(m.label) },
                                enabled = !busy,
                                trailingIcon = { if (m.id == mood?.id) Text("✓") },
                                onClick = { onPick(m.id); menuOpen = false },
                                modifier = Modifier.semantics { selected = m.id == mood?.id },
                            )
                        }
                        if (mood != null) {
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.show_music_remove), color = RabbleColors.WarningText) },
                                enabled = !busy,
                                onClick = { onPick(null); menuOpen = false },
                            )
                        }
                    }
                }
            }
        }
        Spacer(Modifier.height(4.dp))
        Text(
            track?.guestName ?: stringResource(R.string.music_label),
            style = MaterialTheme.typography.labelSmall,
            color = RabbleColors.Text,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
        )
        Text(
            mood?.label ?: stringResource(R.string.show_music_none),
            style = MaterialTheme.typography.labelSmall,
            color = RabbleColors.TextSecondary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
        )
        if (track != null) {
            val nowPlayingPrefix = stringResource(R.string.show_now_playing_prefix)
            val nextUpPrefix = stringResource(R.string.show_next_up_prefix)
            Text(
                buildAnnotatedString {
                    append(if (playing) nowPlayingPrefix else nextUpPrefix)
                    withLink(LinkAnnotation.Url(track.licenseUrl)) {
                        withStyle(SpanStyle(textDecoration = TextDecoration.Underline)) {
                            append(track.license)
                        }
                    }
                },
                style = MaterialTheme.typography.labelSmall,
                color = RabbleColors.TextTertiary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                textAlign = TextAlign.Center,
            )
        }
        error?.let {
            Text(it, color = RabbleColors.LiveText, style = MaterialTheme.typography.labelSmall, textAlign = TextAlign.Center)
        }
    }
}

/**
 * Plays one finished recording. Shared by the show screen (off air, with a
 * [subtitle] saying so) and the Me screen's following-feed episode list
 * (no subtitle: these episodes aren't necessarily off air right
 * now, just published).
 */
@Composable
internal fun ReplayPanel(title: String, subtitle: String?, replay: Replay, audioUrl: String) {
    val context = LocalContext.current
    val openRecordingError = stringResource(R.string.show_replay_error_open)
    val player = remember(audioUrl) { MediaPlayer() }
    var prepared by remember(audioUrl) { mutableStateOf(false) }
    var playing by remember(audioUrl) { mutableStateOf(false) }
    var durationMs by remember(audioUrl) { mutableStateOf((replay.durationSeconds ?: 0) * 1000) }
    var positionMs by remember(audioUrl) { mutableStateOf(0) }
    var error by remember(audioUrl) { mutableStateOf<String?>(null) }
    var loading by remember(audioUrl) { mutableStateOf(false) }

    DisposableEffect(audioUrl) {
        player.setAudioAttributes(
            AudioAttributes.Builder().setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).setUsage(AudioAttributes.USAGE_MEDIA).build()
        )
        player.setOnPreparedListener { mp ->
            prepared = true
            loading = false
            if (mp.duration > 0) durationMs = mp.duration
            mp.start()
            playing = true
        }
        player.setOnCompletionListener { playing = false; positionMs = durationMs }
        player.setOnErrorListener { _, what, extra ->
            loading = false
            error = context.getString(R.string.show_replay_error, what, extra)
            true
        }
        onDispose { runCatching { player.release() } }
    }

    LaunchedEffect(playing) {
        while (playing) {
            positionMs = runCatching { player.currentPosition }.getOrDefault(positionMs)
            delay(500)
        }
    }

    fun toggle() {
        error = null
        if (!prepared) {
            if (loading) return
            loading = true
            runCatching {
                player.reset()
                player.setDataSource(audioUrl)
                player.prepareAsync()
            }.onFailure { loading = false; error = it.message ?: openRecordingError }
            return
        }
        if (playing) {
            player.pause()
            playing = false
        } else {
            // A finished recording leaves the playhead at the end; MediaPlayer.start()
            // there just re-completes instead of restarting on most Android versions.
            if (positionMs >= durationMs && durationMs > 0) {
                runCatching { player.seekTo(0) }
                positionMs = 0
            }
            player.start()
            playing = true
        }
    }

    Card {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            val playbackPositionDescription = stringResource(R.string.show_playback_position_desc)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Pill(stringResource(R.string.pill_replay))
                if (subtitle != null) {
                    Spacer(Modifier.width(8.dp))
                    Text(subtitle, color = RabbleColors.TextSecondary, style = MaterialTheme.typography.bodySmall)
                }
            }
            Text(stringResource(R.string.show_replay_listen_to, title), color = RabbleColors.Text)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Button(onClick = ::toggle, modifier = Modifier.size(56.dp), contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp)) {
                    Icon(if (playing) Icons.Filled.Pause else Icons.Filled.PlayArrow, contentDescription = if (playing) stringResource(R.string.action_pause) else stringResource(R.string.action_play))
                }
                Column(Modifier.weight(1f)) {
                    Slider(
                        value = if (durationMs > 0) positionMs.toFloat() / durationMs else 0f,
                        onValueChange = { f ->
                            if (prepared && durationMs > 0) {
                                positionMs = (f * durationMs).toInt()
                                player.seekTo(positionMs)
                            }
                        },
                        enabled = prepared && durationMs > 0,
                        modifier = Modifier.semantics {
                            contentDescription = playbackPositionDescription
                            stateDescription = "${formatClock(positionMs)} of ${formatClock(durationMs)}"
                        },
                    )
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(formatClock(positionMs), color = RabbleColors.TextSecondary, style = MaterialTheme.typography.labelSmall)
                        Text(if (loading) stringResource(R.string.status_loading_ellipsis) else formatClock(durationMs), color = RabbleColors.TextSecondary, style = MaterialTheme.typography.labelSmall)
                    }
                }
            }
            val meta = listOfNotNull(
                replay.startedAt.takeIf { it.isNotBlank() }?.let { stringResource(R.string.show_recorded_at, formatWhen(it)) },
                replay.sizeBytes?.let { "%.1f MB".format(it / 1048576.0) },
            ).joinToString(" · ")
            if (meta.isNotEmpty()) Text(meta, color = RabbleColors.TextTertiary, style = MaterialTheme.typography.labelSmall)
            error?.let { Text(it, color = RabbleColors.LiveText, style = MaterialTheme.typography.bodySmall) }
        }
    }
}

/**
 * The screen for a show that is over (issue #966): a page about what
 * already aired, not a room to enter. No join, listen or studio control
 * for anyone, host included — just the show's past recordings, newest
 * first, or an empty state.
 */
@Composable
private fun EndedShowView(show: Show, api: RabbleApi, onOpenHost: (String) -> Unit) {
    Column(
        Modifier
            .fillMaxSize()
            .padding(horizontal = 16.dp)
            .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Card {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Pill(stringResource(R.string.pill_ended))
                Text(show.title, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    HostAvatar(show.host, 28)
                    Spacer(Modifier.width(8.dp))
                    Text(
                        show.host.displayName ?: "@${show.host.handle}",
                        color = RabbleColors.TextSecondary,
                        modifier = Modifier.clickable(role = Role.Button) { onOpenHost(show.host.did) },
                    )
                }
                if (show.tags.isNotEmpty()) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { show.tags.forEach { Pill(it) } }
                }
            }
        }
        if (show.recordings.isEmpty()) {
            Card {
                Text(stringResource(R.string.show_no_recordings), color = RabbleColors.TextSecondary)
            }
        } else {
            RecordingsList(recordings = show.recordings, api = api)
        }
        Spacer(Modifier.height(24.dp))
    }
}

/**
 * An ended show's recording list (issue #966): every past recording,
 * newest first (the server's order), each playable, published episodes
 * badged. One [MediaPlayer] serves the whole list, so a long history does
 * not create a player per row.
 */
@Composable
private fun RecordingsList(recordings: List<RecordingEntry>, api: RabbleApi) {
    val context = LocalContext.current
    val openRecordingError = stringResource(R.string.show_replay_error_open)
    val player = remember { MediaPlayer() }
    var currentId by remember { mutableStateOf<String?>(null) }
    var prepared by remember { mutableStateOf(false) }
    var playing by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(false) }
    var positionMs by remember { mutableStateOf(0) }
    var durationMs by remember { mutableStateOf(0) }
    var error by remember { mutableStateOf<String?>(null) }

    DisposableEffect(Unit) {
        player.setAudioAttributes(
            AudioAttributes.Builder()
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .build()
        )
        onDispose { runCatching { player.release() } }
    }

    LaunchedEffect(playing) {
        while (playing) {
            positionMs = runCatching { player.currentPosition }.getOrDefault(positionMs)
            delay(500)
        }
    }

    fun toggle(entry: RecordingEntry) {
        error = null
        val id = entry.replay.recordingId
        if (currentId == id && prepared) {
            if (playing) {
                player.pause()
                playing = false
            } else {
                // A finished recording leaves the playhead at the end; MediaPlayer.start()
                // there just re-completes instead of restarting on most Android versions.
                if (positionMs >= durationMs && durationMs > 0) {
                    runCatching { player.seekTo(0) }
                    positionMs = 0
                }
                player.start()
                playing = true
            }
            return
        }
        runCatching {
            player.reset()
            prepared = false
            loading = true
            player.setOnPreparedListener { mp ->
                prepared = true
                loading = false
                if (mp.duration > 0) durationMs = mp.duration
                mp.start()
            }
            player.setOnCompletionListener {
                playing = false
                positionMs = durationMs
            }
            player.setOnErrorListener { _, what, extra ->
                loading = false
                error = context.getString(R.string.show_replay_error, what, extra)
                true
            }
            player.setDataSource(api.absolute(entry.replay.audioUrl))
            player.prepareAsync()
        }.onFailure {
            loading = false
            error = it.message ?: openRecordingError
        }
        currentId = id
        playing = true
        positionMs = 0
        durationMs = (entry.replay.durationSeconds ?: 0) * 1000
    }

    Card {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            SectionLabel(stringResource(R.string.show_recordings_section, recordings.size))
            recordings.forEachIndexed { index, entry ->
                RecordingRow(
                    entry = entry,
                    active = currentId == entry.replay.recordingId,
                    playing = playing && currentId == entry.replay.recordingId,
                    enabled = prepared,
                    positionMs = positionMs,
                    durationMs = durationMs,
                    onToggle = { toggle(entry) },
                    onSeek = { f ->
                        if (prepared && durationMs > 0) {
                            positionMs = (f * durationMs).toInt()
                            runCatching { player.seekTo(positionMs) }
                        }
                    },
                )
                if (index != recordings.lastIndex) HorizontalDivider(color = RabbleColors.Divider)
            }
            error?.let { Text(it, color = RabbleColors.LiveText, style = MaterialTheme.typography.bodySmall) }
        }
    }
}

/**
 * One row of an ended show's recording list: the recording's date is its
 * label (recordings carry no title), a badge marks a published podcast
 * episode, and the row being played gets a seek bar.
 */
@Composable
private fun RecordingRow(
    entry: RecordingEntry,
    active: Boolean,
    playing: Boolean,
    enabled: Boolean,
    positionMs: Int,
    durationMs: Int,
    onToggle: () -> Unit,
    onSeek: (Float) -> Unit,
) {
    val replay = entry.replay
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Button(
            onClick = onToggle,
            modifier = Modifier.size(48.dp),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp),
        ) {
            Icon(
                if (playing) Icons.Filled.Pause else Icons.Filled.PlayArrow,
                contentDescription = if (playing) stringResource(R.string.action_pause) else stringResource(R.string.action_play),
            )
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    formatWhen(replay.startedAt),
                    style = MaterialTheme.typography.bodyMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (entry.published) {
                    Box(
                        Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(RabbleColors.AccentMuted)
                            .padding(horizontal = 8.dp, vertical = 2.dp),
                    ) {
                        Text(
                            stringResource(R.string.episode_badge),
                            color = RabbleColors.Accent2Dark,
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
                replay.durationSeconds?.let {
                    Text(formatClock(it * 1000), color = RabbleColors.TextSecondary, style = MaterialTheme.typography.labelSmall)
                }
            }
            if (active) {
                val positionDesc = stringResource(R.string.show_playback_position_desc)
                Slider(
                    value = if (durationMs > 0) positionMs.toFloat() / durationMs else 0f,
                    onValueChange = onSeek,
                    enabled = enabled,
                    modifier = Modifier.semantics {
                        contentDescription = positionDesc
                        stateDescription = "${formatClock(positionMs)} of ${formatClock(durationMs)}"
                    },
                )
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(formatClock(positionMs), color = RabbleColors.TextSecondary, style = MaterialTheme.typography.labelSmall)
                    Text(formatClock(durationMs), color = RabbleColors.TextSecondary, style = MaterialTheme.typography.labelSmall)
                }
            }
        }
    }
}
