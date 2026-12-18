package radio.rabble.android

import android.content.pm.ServiceInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import radio.rabble.android.data.JoinResponse
import radio.rabble.android.data.PlanBadge
import radio.rabble.android.data.PublicHost
import radio.rabble.android.data.Show
import radio.rabble.android.data.UserSummary
import radio.rabble.android.ui.RoomState

class RoomHolderTest {

    // parseRoomDataMessage

    @Test
    fun `parses on_air_changed`() {
        val msg = parseRoomDataMessage("""{"type":"on_air_changed","onAir":true}""")
        assertEquals(RoomDataMessage.OnAirChanged(true), msg)
    }

    @Test
    fun `on_air_changed with the field absent is null, not false, so the caller keeps the current value`() {
        val msg = parseRoomDataMessage("""{"type":"on_air_changed"}""")
        assertEquals(RoomDataMessage.OnAirChanged(null), msg)
    }

    @Test
    fun `on_air_changed carries the duration_limit reason`() {
        val msg = parseRoomDataMessage("""{"type":"on_air_changed","onAir":false,"reason":"duration_limit"}""")
        assertEquals(RoomDataMessage.OnAirChanged(false, "duration_limit"), msg)
    }

    @Test
    fun `on_air_changed with no reason parses it as null, not the server's manual end`() {
        val msg = parseRoomDataMessage("""{"type":"on_air_changed","onAir":false}""")
        assertEquals(RoomDataMessage.OnAirChanged(false, null), msg)
    }

    // parseIsoMillis

    @Test
    fun `parseIsoMillis parses an ISO instant to epoch millis`() {
        assertEquals(1796130900000L, parseIsoMillis("2026-12-01T13:15:00Z"))
    }

    @Test
    fun `parseIsoMillis is null for a null or unparseable string`() {
        assertNull(parseIsoMillis(null))
        assertNull(parseIsoMillis("not a date"))
    }

    // nextLimitReachedMinutes

    @Test
    fun `nextLimitReachedMinutes clears once the show is back on air`() {
        assertNull(nextLimitReachedMinutes(current = 75, maxShowMinutes = 75, nextOnAir = true, reason = null))
    }

    @Test
    fun `nextLimitReachedMinutes sets the cap when ending for duration_limit`() {
        assertEquals(75, nextLimitReachedMinutes(current = null, maxShowMinutes = 75, nextOnAir = false, reason = "duration_limit"))
    }

    @Test
    fun `nextLimitReachedMinutes falls back to the default cap when this client never learned the host's own`() {
        assertEquals(75, nextLimitReachedMinutes(current = null, maxShowMinutes = null, nextOnAir = false, reason = "duration_limit"))
    }

    @Test
    fun `nextLimitReachedMinutes leaves it alone for a manual end`() {
        assertEquals(42, nextLimitReachedMinutes(current = 42, maxShowMinutes = 75, nextOnAir = false, reason = null))
        assertNull(nextLimitReachedMinutes(current = null, maxShowMinutes = 75, nextOnAir = false, reason = null))
    }

    // anonBudget

    @Test
    fun `anonBudget is null for a signed-in listener with no budget`() {
        assertEquals(AnonBudget(null, null), anonBudget(anonymous = false, budgetSeconds = 300, prevOnAir = false, nextOnAir = true, prevEndsAtMillis = null, prevOffAirSinceMillis = null, nowMillis = 1_000_000L))
    }

    @Test
    fun `anonBudget is null when an anonymous listener has no budget`() {
        assertEquals(AnonBudget(null, null), anonBudget(anonymous = true, budgetSeconds = null, prevOnAir = false, nextOnAir = true, prevEndsAtMillis = null, prevOffAirSinceMillis = null, nowMillis = 1_000_000L))
    }

    @Test
    fun `anonBudget starts the countdown from the full budget when the show first goes on air`() {
        assertEquals(AnonBudget(1_300_000L, null), anonBudget(anonymous = true, budgetSeconds = 300, prevOnAir = false, nextOnAir = true, prevEndsAtMillis = null, prevOffAirSinceMillis = null, nowMillis = 1_000_000L))
    }

    @Test
    fun `anonBudget keeps the running deadline while already on air`() {
        assertEquals(AnonBudget(42L, null), anonBudget(anonymous = true, budgetSeconds = 300, prevOnAir = true, nextOnAir = true, prevEndsAtMillis = 42L, prevOffAirSinceMillis = null, nowMillis = 1_000_000L))
    }

    @Test
    fun `anonBudget restarts the countdown when the deadline was lost while on air`() {
        assertEquals(AnonBudget(1_300_000L, null), anonBudget(anonymous = true, budgetSeconds = 300, prevOnAir = true, nextOnAir = true, prevEndsAtMillis = null, prevOffAirSinceMillis = null, nowMillis = 1_000_000L))
    }

    @Test
    fun `anonBudget freezes the deadline and records the off-air time when the show goes off air`() {
        assertEquals(AnonBudget(42L, 1_000_000L), anonBudget(anonymous = true, budgetSeconds = 300, prevOnAir = true, nextOnAir = false, prevEndsAtMillis = 42L, prevOffAirSinceMillis = null, nowMillis = 1_000_000L))
    }

    @Test
    fun `anonBudget advances the frozen deadline by the off-air gap when the show comes back on air`() {
        // Went off air at 1_000_000 with a deadline of 1_300_000; back on air at
        // 1_060_000 (a 60s gap) pushes the run-out to 1_360_000 rather than
        // restarting from the full join-time budget.
        assertEquals(AnonBudget(1_360_000L, null), anonBudget(anonymous = true, budgetSeconds = 300, prevOnAir = false, nextOnAir = true, prevEndsAtMillis = 1_300_000L, prevOffAirSinceMillis = 1_000_000L, nowMillis = 1_060_000L))
    }

    @Test
    fun `parses stage_removed, stage_invite, stage_role_changed and stage_invite_declined by identity`() {
        assertEquals(RoomDataMessage.StageRemoved("did:plc:a"), parseRoomDataMessage("""{"type":"stage_removed","identity":"did:plc:a"}"""))
        assertEquals(RoomDataMessage.StageInvite("did:plc:a"), parseRoomDataMessage("""{"type":"stage_invite","identity":"did:plc:a"}"""))
        assertEquals(RoomDataMessage.StageRoleChanged("did:plc:a"), parseRoomDataMessage("""{"type":"stage_role_changed","identity":"did:plc:a"}"""))
        assertEquals(RoomDataMessage.StageInviteDeclined("did:plc:a"), parseRoomDataMessage("""{"type":"stage_invite_declined","identity":"did:plc:a"}"""))
    }

    @Test
    fun `parses a reaction, defaulting a missing emoji to the heart`() {
        assertEquals(
            RoomDataMessage.Reaction(did = "did:plc:a", emoji = "👍"),
            parseRoomDataMessage("""{"type":"reaction","did":"did:plc:a","emoji":"👍"}"""),
        )
        assertEquals(
            RoomDataMessage.Reaction(did = "did:plc:a", emoji = "❤️"),
            parseRoomDataMessage("""{"type":"reaction","did":"did:plc:a"}"""),
        )
    }

    @Test
    fun `parses host_changed into the new PublicHost`() {
        val msg = parseRoomDataMessage(
            """{"type":"host_changed","host":{"did":"did:plc:new","handle":"new.bsky.social"}}"""
        )
        assertEquals(RoomDataMessage.HostChanged(PublicHost(did = "did:plc:new", handle = "new.bsky.social")), msg)
    }

    @Test
    fun `parses cohost_removed by identity`() {
        assertEquals(
            RoomDataMessage.CohostRemoved("did:plc:co"),
            parseRoomDataMessage("""{"type":"cohost_removed","spaceId":"sp1","identity":"did:plc:co"}"""),
        )
    }

    @Test
    fun `isStillHostOf is true for the host and a co-host, false for a stranger`() {
        val withCoHost = show().copy(coHosts = listOf(PublicHost(did = "did:plc:co", handle = "co.bsky.social")))
        assertTrue(isStillHostOf(withCoHost, "did:plc:host"))
        assertTrue(isStillHostOf(withCoHost, "did:plc:co"))
        assertFalse(isStillHostOf(withCoHost, "did:plc:stranger"))
    }

    @Test
    fun `a cohost_removed naming a stage speaker or listener is ignored, not a host`() {
        // A forged packet naming a stage speaker or a plain listener must not
        // demote them: they were never a host, so isHost is false for them.
        assertFalse(shouldVerifyCohostRemoval(true, "did:plc:me", "did:plc:me", false))
        // A real host (owner, an accepted co-host, or hosting in the room) is acted on.
        assertTrue(shouldVerifyCohostRemoval(true, "did:plc:me", "did:plc:me", true))
    }

    @Test
    fun `a cohost_removed is only acted on when server-sent and naming us`() {
        // Not from the server (a participant forged it): ignore.
        assertFalse(shouldVerifyCohostRemoval(false, "did:plc:me", "did:plc:me", true))
        // From the server but naming someone else: ignore.
        assertFalse(shouldVerifyCohostRemoval(true, "did:plc:them", "did:plc:me", true))
    }

    @Test
    fun `a seated former co-host stays a speaker after a confirmed removal`() {
        assertEquals("speaker", roleAfterCohostRemoval(stillHoldsSeat = true))
    }

    @Test
    fun `a removed co-host without a seat is demoted to audience`() {
        assertEquals("audience", roleAfterCohostRemoval(stillHoldsSeat = false))
    }

    // applyCohostRemoval

    private fun connectedState(showId: String, role: String = "host") =
        RoomState.Connected(showId = showId, join = join.copy(role = role))

    @Test
    fun `a cohost removal is skipped when the room changed while the stage status was in flight`() {
        // The signal was for show-a, but by the time the stage-status request
        // returned we had joined show-b: show-b's state must come back
        // untouched, demotion and all.
        val switched = connectedState(showId = "show-b", role = "host")
        val result = applyCohostRemoval(switched, showId = "show-a", stillHoldsSeat = true)
        assertSame(switched, result)
        assertFalse(result.removedAsCoHost)
    }

    @Test
    fun `a cohost removal is applied when still on the show it was for`() {
        val seated = connectedState(showId = "show-a", role = "host")
        val keptSeat = applyCohostRemoval(seated, showId = "show-a", stillHoldsSeat = true)
        assertEquals("speaker", keptSeat.join.role)
        assertTrue(keptSeat.removedAsCoHost)

        val seatGone = applyCohostRemoval(seated, showId = "show-a", stillHoldsSeat = false)
        assertEquals("audience", seatGone.join.role)
        assertTrue(seatGone.removedAsCoHost)
    }

    @Test
    fun `a roster loaded for another show does not grant host recognition here`() {
        val roster = setOf("did:plc:me")
        // The roster was loaded for the show we are connected to: we are a co-host.
        assertTrue(isCoHostOfCurrentShow("show-a", "show-a", roster, "did:plc:me"))
        // The same roster was loaded for a different show: it must not apply here,
        // or a co-host of show B could be demoted in show A by a forged packet.
        assertFalse(isCoHostOfCurrentShow("show-b", "show-a", roster, "did:plc:me"))
        // No roster loaded for the current show: not a co-host.
        assertFalse(isCoHostOfCurrentShow(null, "show-a", roster, "did:plc:me"))
    }

    @Test
    fun `an unknown type or malformed JSON is Unknown`() {
        assertEquals(RoomDataMessage.Unknown, parseRoomDataMessage("""{"type":"something_else"}"""))
        assertEquals(RoomDataMessage.Unknown, parseRoomDataMessage("not json"))
    }

    @Test
    fun `space_updated distinguishes a field left alone from one explicitly cleared`() {
        val patch = (parseRoomDataMessage(
            """{"type":"space_updated","title":"New title","description":null,"tags":["music"],"musicMood":null,"musicOnStage":true}"""
        ) as RoomDataMessage.SpaceUpdated).patch
        assertEquals("New title", patch.title)
        assertTrue("description was present and null, so it must be marked set", patch.descriptionSet)
        assertNull(patch.description)
        assertEquals(listOf("music"), patch.tags)
        assertTrue(patch.musicMoodSet)
        assertNull(patch.musicMood)
        assertTrue(patch.musicOnStageSet)
        assertTrue(patch.musicOnStage)
    }

    @Test
    fun `space_updated leaves absent fields unset rather than cleared`() {
        val patch = (parseRoomDataMessage("""{"type":"space_updated","title":"New title"}""") as RoomDataMessage.SpaceUpdated).patch
        assertEquals("New title", patch.title)
        assertFalse(patch.descriptionSet)
        assertFalse(patch.musicMoodSet)
        assertFalse(patch.musicOnStageSet)
        assertFalse(patch.saveToPdsSet)
    }

    @Test
    fun `space_updated carries saveToPds when present`() {
        val patch = (parseRoomDataMessage("""{"type":"space_updated","saveToPds":true}""") as RoomDataMessage.SpaceUpdated).patch
        assertTrue(patch.saveToPdsSet)
        assertTrue(patch.saveToPds)
    }

    // applyShowPatch

    private val host = PublicHost(did = "did:plc:host", handle = "host.bsky.social")
    private fun show(
        description: String? = "original",
        tags: List<String> = listOf("tech"),
        musicMood: String? = "lounge",
        musicOnStage: Boolean = false,
        saveToPds: Boolean = false,
    ) = Show(id = "s1", slug = "s1", title = "Original title", description = description, tags = tags, host = host, musicMood = musicMood, musicOnStage = musicOnStage, saveToPds = saveToPds)

    @Test
    fun `applyShowPatch replaces a title but leaves it when the patch has none`() {
        assertEquals("New", applyShowPatch(show(), ShowPatch(title = "New")).title)
        assertEquals("Original title", applyShowPatch(show(), ShowPatch()).title)
    }

    @Test
    fun `applyShowPatch only clears description, musicMood or musicOnStage when the patch marks them set`() {
        val cleared = applyShowPatch(show(), ShowPatch(descriptionSet = true, description = null, musicMoodSet = true, musicMood = null))
        assertNull(cleared.description)
        assertNull(cleared.musicMood)

        val untouched = applyShowPatch(show(), ShowPatch())
        assertEquals("original", untouched.description)
        assertEquals("lounge", untouched.musicMood)
        assertFalse(untouched.musicOnStage)

        val stagedOn = applyShowPatch(show(musicOnStage = false), ShowPatch(musicOnStageSet = true, musicOnStage = true))
        assertTrue(stagedOn.musicOnStage)
    }

    @Test
    fun `applyShowPatch applies saveToPds only when the patch marks it set`() {
        assertTrue(applyShowPatch(show(), ShowPatch(saveToPdsSet = true, saveToPds = true)).saveToPds)
        assertFalse(applyShowPatch(show(saveToPds = true), ShowPatch(saveToPdsSet = true, saveToPds = false)).saveToPds)
        assertTrue(applyShowPatch(show(saveToPds = true), ShowPatch()).saveToPds)
    }

    @Test
    fun `applyShowPatch replaces tags only when the patch carries its own list`() {
        assertEquals(listOf("tech"), applyShowPatch(show(), ShowPatch()).tags)
        assertEquals(listOf("music", "chat"), applyShowPatch(show(), ShowPatch(tags = listOf("music", "chat"))).tags)
    }

    @Test
    fun `applyShowPatch replaces the host only when the patch carries one`() {
        val newHost = PublicHost(did = "did:plc:new", handle = "new.bsky.social")
        assertEquals(host, applyShowPatch(show(), ShowPatch()).host)
        assertEquals(newHost, applyShowPatch(show(), ShowPatch(host = newHost)).host)
    }

    // participantCanPublish

    @Test
    fun `participantCanPublish keeps the local host on stage while canPublish is still unsynced`() {
        assertTrue(participantCanPublish(sdkCanPublish = false, isLocal = true, role = "host"))
        assertTrue(participantCanPublish(sdkCanPublish = null, isLocal = true, role = "host"))
    }

    @Test
    fun `participantCanPublish does not grant a local audience member the stage`() {
        assertFalse(participantCanPublish(sdkCanPublish = false, isLocal = true, role = "audience"))
    }

    @Test
    fun `participantCanPublish trusts the SDK alone for a remote participant`() {
        assertFalse(participantCanPublish(sdkCanPublish = false, isLocal = false, role = "host"))
        assertFalse(participantCanPublish(sdkCanPublish = null, isLocal = false, role = "host"))
        assertTrue(participantCanPublish(sdkCanPublish = true, isLocal = false, role = "audience"))
    }

    // activeSpeakerDids

    @Test
    fun `activeSpeakerDids keeps only the signed-in participants that are speaking, sorted`() {
        val snapshots = listOf(
            participant("did:plc:b", speaking = true),
            participant("anon:abc123", speaking = true),
            participant("did:plc:a", speaking = true),
            participant("did:plc:silent"),
            participant("anon:def456"),
        )
        assertEquals(listOf("did:plc:a", "did:plc:b"), activeSpeakerDids(snapshots))
    }

    @Test
    fun `activeSpeakerDids is empty when only anonymous participants speak`() {
        val snapshots = listOf(participant("anon:abc123", speaking = true), participant("anon:def456", speaking = true))
        assertTrue(activeSpeakerDids(snapshots).isEmpty())
    }

    @Test
    fun `activeSpeakerDids is empty when nobody is speaking`() {
        val snapshots = listOf(participant("did:plc:a"), participant("anon:abc123"))
        assertTrue(activeSpeakerDids(snapshots).isEmpty())
    }

    // buildRoomMembers

    private val join = JoinResponse(
        token = "t",
        wsUrl = "wss://example",
        role = "speaker",
        roomName = "room",
        identity = "did:plc:me",
        handle = "me.bsky.social",
        displayName = "Me",
    )

    private fun participant(
        identity: String,
        isLocal: Boolean = false,
        name: String? = null,
        canPublish: Boolean = false,
        speaking: Boolean = false,
        handRaised: Boolean = false,
        hasAudioPublication: Boolean = false,
    ) = ParticipantSnapshot(
        identity = identity,
        isLocal = isLocal,
        name = name,
        canPublish = canPublish,
        speaking = speaking,
        micOn = false,
        handRaised = handRaised,
        hasAudioPublication = hasAudioPublication,
    )

    @Test
    fun `buildRoomMembers counts anonymous listeners without listing them`() {
        val result = buildRoomMembers(
            listOf(participant("anon:1"), participant("anon:2"), participant("did:plc:them", name = "Them")),
            hostDid = null,
            profiles = emptyMap(),
            join = join,
            fallbackName = "Listener",
        )
        assertEquals(2, result.anonymousListeners)
        assertEquals(listOf("did:plc:them"), result.members.map { it.identity })
    }

    @Test
    fun `buildRoomMembers drops the local participant entirely when joined anonymously`() {
        val anonJoin = join.copy(anonymous = true)
        val result = buildRoomMembers(
            listOf(participant("did:plc:me", isLocal = true)),
            hostDid = null,
            profiles = emptyMap(),
            join = anonJoin,
            fallbackName = "Listener",
        )
        assertTrue(result.members.isEmpty())
    }

    @Test
    fun `buildRoomMembers prefers the profile display name, then handle, then the join or participant name, then the fallback`() {
        val withDisplayName = buildRoomMembers(
            listOf(participant("did:plc:them")),
            hostDid = null,
            profiles = mapOf("did:plc:them" to UserSummary("did:plc:them", "them.bsky.social", displayName = "Them")),
            join = join,
            fallbackName = "Listener",
        ).members.single()
        assertEquals("Them", withDisplayName.name)

        val withHandleOnly = buildRoomMembers(
            listOf(participant("did:plc:them")),
            hostDid = null,
            profiles = mapOf("did:plc:them" to UserSummary("did:plc:them", "them.bsky.social")),
            join = join,
            fallbackName = "Listener",
        ).members.single()
        assertEquals("@them.bsky.social", withHandleOnly.name)

        val local = buildRoomMembers(
            listOf(participant("did:plc:me", isLocal = true)),
            hostDid = null,
            profiles = emptyMap(),
            join = join,
            fallbackName = "Listener",
        ).members.single()
        assertEquals("Me", local.name)

        val remoteWithSdkName = buildRoomMembers(
            listOf(participant("did:plc:them", name = "Their SDK name")),
            hostDid = null,
            profiles = emptyMap(),
            join = join,
            fallbackName = "Listener",
        ).members.single()
        assertEquals("Their SDK name", remoteWithSdkName.name)

        val fallback = buildRoomMembers(
            listOf(participant("did:plc:them")),
            hostDid = null,
            profiles = emptyMap(),
            join = join,
            fallbackName = "Listener",
        ).members.single()
        assertEquals("Listener", fallback.name)
    }

    @Test
    fun `buildRoomMembers carries the profile's planBadge, defaulting to null`() {
        val ringed = buildRoomMembers(
            listOf(participant("did:plc:them")),
            hostDid = null,
            profiles = mapOf("did:plc:them" to UserSummary("did:plc:them", "them.bsky.social", planBadge = PlanBadge.PRODUCER)),
            join = join,
            fallbackName = "Listener",
        ).members.single()
        assertEquals(PlanBadge.PRODUCER, ringed.planBadge)

        val unringed = buildRoomMembers(
            listOf(participant("did:plc:them")),
            hostDid = null,
            profiles = mapOf("did:plc:them" to UserSummary("did:plc:them", "them.bsky.social")),
            join = join,
            fallbackName = "Listener",
        ).members.single()
        assertNull(unringed.planBadge)
    }

    @Test
    fun `buildRoomMembers always reads the local participant's planBadge from the join response, never the profile cache`() {
        val local = buildRoomMembers(
            listOf(participant("did:plc:me", isLocal = true)),
            hostDid = null,
            profiles = emptyMap(),
            join = join.copy(planBadge = PlanBadge.DJ),
            fallbackName = "Listener",
        ).members.single()
        assertEquals(PlanBadge.DJ, local.planBadge)

        // Unlike name/avatar, the join response stays authoritative for the
        // local participant even once the profile cache lands (REVIEW.md,
        // SpaceRoom mergedProfiles note): a disagreement between the two
        // resolvers would be a cross-surface leak, not a display bug.
        val joinStillWins = buildRoomMembers(
            listOf(participant("did:plc:me", isLocal = true)),
            hostDid = null,
            profiles = mapOf("did:plc:me" to UserSummary("did:plc:me", "me.bsky.social", planBadge = PlanBadge.PRODUCER)),
            join = join.copy(planBadge = PlanBadge.DJ),
            fallbackName = "Listener",
        ).members.single()
        assertEquals(PlanBadge.DJ, joinStillWins.planBadge)

        // A remote participant's missing profile never borrows the viewer's own join badge.
        val remoteNotBorrowed = buildRoomMembers(
            listOf(participant("did:plc:them")),
            hostDid = null,
            profiles = emptyMap(),
            join = join.copy(planBadge = PlanBadge.DJ),
            fallbackName = "Listener",
        ).members.single()
        assertNull(remoteNotBorrowed.planBadge)
    }

    @Test
    fun `buildRoomMembers marks the member whose identity matches hostDid as host`() {
        val result = buildRoomMembers(
            listOf(participant("did:plc:host", name = "Host"), participant("did:plc:them", name = "Them")),
            hostDid = "did:plc:host",
            profiles = emptyMap(),
            join = join,
            fallbackName = "Listener",
        )
        assertTrue(result.members.first { it.identity == "did:plc:host" }.isHost)
        assertFalse(result.members.first { it.identity == "did:plc:them" }.isHost)
    }

    @Test
    fun `buildRoomMembers only raises a hand for someone who cannot already publish`() {
        val result = buildRoomMembers(
            listOf(
                participant("did:plc:listener", name = "Listener", canPublish = false, handRaised = true),
                participant("did:plc:speaker", name = "Speaker", canPublish = true, handRaised = true),
            ),
            hostDid = null,
            profiles = emptyMap(),
            join = join,
            fallbackName = "Listener",
        )
        assertTrue(result.members.first { it.identity == "did:plc:listener" }.handRaised)
        assertFalse(result.members.first { it.identity == "did:plc:speaker" }.handRaised)
    }

    @Test
    fun `buildRoomMembers sorts the host first, then who is on stage, then name`() {
        val result = buildRoomMembers(
            listOf(
                participant("did:plc:z-listener", name = "Zed", canPublish = false),
                participant("did:plc:guest", name = "Guest", canPublish = true),
                participant("did:plc:host", name = "Host", canPublish = true),
                participant("did:plc:a-listener", name = "Abby", canPublish = false),
            ),
            hostDid = "did:plc:host",
            profiles = emptyMap(),
            join = join,
            fallbackName = "Listener",
        )
        assertEquals(listOf("Host", "Guest", "Abby", "Zed"), result.members.map { it.name })
    }

    @Test
    fun `buildRoomMembers reports remote audio only from a non-local publication`() {
        val fromRemote = buildRoomMembers(
            listOf(participant("did:plc:me", isLocal = true, hasAudioPublication = true), participant("did:plc:them", hasAudioPublication = true)),
            hostDid = null,
            profiles = emptyMap(),
            join = join,
            fallbackName = "Listener",
        )
        assertTrue(fromRemote.remoteAudio)

        val onlyLocal = buildRoomMembers(
            listOf(participant("did:plc:me", isLocal = true, hasAudioPublication = true)),
            hostDid = null,
            profiles = emptyMap(),
            join = join,
            fallbackName = "Listener",
        )
        assertFalse(onlyLocal.remoteAudio)
    }

    // foregroundServiceTypeFor

    @Test
    fun `foregroundServiceTypeFor picks microphone while publishing, media playback otherwise`() {
        assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE, foregroundServiceTypeFor(publishing = true))
        assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK, foregroundServiceTypeFor(publishing = false))
    }
}
