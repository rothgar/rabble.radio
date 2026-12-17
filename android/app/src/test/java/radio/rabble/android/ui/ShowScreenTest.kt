package radio.rabble.android.ui

import androidx.compose.ui.unit.dp
import java.util.Locale
import java.util.TimeZone
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import radio.rabble.android.data.JoinResponse
import radio.rabble.android.data.PublicHost
import radio.rabble.android.data.Show

class ShowScreenTest {

    // formatWhen — the helper renders "planned for …" and "Recorded …". It is
    // internal for the same reason reactionMotion is, and the zone is pinned so
    // the hour below does not depend on the machine running the test.

    private val systemZone = TimeZone.getDefault()

    @Before
    fun pinZoneToUtc() {
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
    }

    @After
    fun restoreZone() {
        TimeZone.setDefault(systemZone)
    }

    /** 2026-11-30 is a Monday, so a weekday prefix cannot be mistaken for the date. */
    private val instant = "2026-11-30T14:00:00Z"

    @Test
    fun `formatWhen follows each locale's own order, abbreviations and clock`() {
        val us = formatWhen(instant, Locale.forLanguageTag("en-US"))
        val de = formatWhen(instant, Locale.forLanguageTag("de-DE"))

        assertNotEquals("both locales read the same", us, de)
        // en-US prefers a 12-hour clock; the pinned HH ignored it.
        assertTrue(
            "en-US was '$us', expected 2:00 PM",
            Regex("2:00\\s?PM", RegexOption.IGNORE_CASE).containsMatchIn(us),
        )
        // de-DE keeps its 24-hour clock and its own field order.
        assertTrue("de-DE was '$de', expected 14:00", de.contains("14:00"))
        assertFalse("de-DE was '$de', expected the locale's own order", de.contains("Nov,"))
    }

    @Test
    fun `formatWhen drops the weekday so the three clients read the same copy`() {
        val us = formatWhen(instant, Locale.forLanguageTag("en-US"))
        assertFalse("en-US was '$us', expected no weekday", us.contains("Mon"))
    }

    @Test
    fun `formatWhen returns the raw string for input it cannot parse`() {
        assertEquals("later", formatWhen("later", Locale.forLanguageTag("en-US")))
    }

    // reactionMotion

    @Test
    fun `reactionMotion pops in, holds, then fades across progress`() {
        assertEquals(0f, reactionMotion(0f, reduceMotion = false).alpha, 0.001f)
        assertEquals(1f, reactionMotion(0.3f, reduceMotion = false).alpha, 0.001f)
        assertEquals(0f, reactionMotion(1f, reduceMotion = false).alpha, 0.001f)
    }

    @Test
    fun `reactionMotion scales down from an oversized pop-in to rest`() {
        assertEquals(1.35f, reactionMotion(0f, reduceMotion = false).scale, 0.001f)
        assertEquals(1f, reactionMotion(0.15f, reduceMotion = false).scale, 0.001f)
        assertEquals(0.95f, reactionMotion(1f, reduceMotion = false).scale, 0.001f)
    }

    @Test
    fun `reactionMotion carries progress as the rise and drift fraction`() {
        assertEquals(0.4f, reactionMotion(0.4f, reduceMotion = false).motion, 0.001f)
    }

    @Test
    fun `reactionMotion holds full strength and stays put with reduced motion`() {
        for (p in listOf(0f, 0.3f, 1f)) {
            val motion = reactionMotion(p, reduceMotion = true)
            assertEquals(1f, motion.alpha, 0.001f)
            assertEquals(1f, motion.scale, 0.001f)
            assertEquals(0f, motion.motion, 0.001f)
        }
    }

    // reactionChipXOffset (the chip centred on a hardcoded guess at its
    // own width, stale since the chip shrank from a name+avatar pill to the
    // bare emoji)

    @Test
    fun `reactionChipXOffset centres the chip on the avatar for its own measured width`() {
        // The bare-emoji chip today measures about 46dp; half of that, to
        // the left, is what centres it instead of the old pill's -70dp.
        assertEquals(-23f, reactionChipXOffset(46f), 0.001f)
    }

    @Test
    fun `reactionChipXOffset tracks whatever width the chip is redrawn at`() {
        assertEquals(-70f, reactionChipXOffset(140f), 0.001f)
        assertEquals(0f, reactionChipXOffset(0f), 0.001f)
    }

    // reactionStartY

    @Test
    fun `reactionStartY rises from the avatar when there is room above it`() {
        assertEquals(244.dp, reactionStartY(300.dp, 800.dp))
    }

    @Test
    fun `reactionStartY falls back when the avatar is near the top of the screen`() {
        assertNull(reactionStartY(139.dp, 800.dp))
    }

    @Test
    fun `reactionStartY falls back when the tile is far below the bottom edge`() {
        assertNull(reactionStartY(841.dp, 800.dp))
    }

    @Test
    fun `reactionStartY keeps the column for a tile just past the bottom edge`() {
        // Just past the edge: the chip starts 20dp above the bottom, still
        // in the sender's column.
        assertEquals(780.dp, reactionStartY(810.dp, 800.dp))
    }

    @Test
    fun `reactionStartY never starts higher than 38dp above the tile`() {
        // 40dp past the edge: 38dp above the tile is lower than 20dp above
        // the bottom, so the tile wins and the chip may start below the
        // bottom edge, emerging from behind the bar.
        assertEquals(802.dp, reactionStartY(840.dp, 800.dp))
    }

    @Test
    fun `reactionStartY falls back to the bottom centre when the lift is disabled`() {
        // Reduced motion: the chip never moves, so a start position behind
        // the bottom bar would stay invisible.
        assertNull(reactionStartY(810.dp, 800.dp, allowLift = false))
        // The on-screen avatar branch is unaffected.
        assertEquals(244.dp, reactionStartY(300.dp, 800.dp, allowLift = false))
    }

    // stageMembers

    private fun member(identity: String, isHost: Boolean, onStage: Boolean, isLocal: Boolean = false) = RoomMember(
        identity = identity,
        name = identity,
        avatarUrl = null,
        isHost = isHost,
        onStage = onStage,
        speaking = false,
        micOn = false,
        isLocal = isLocal,
    )

    @Test
    fun `stageMembers drops the host even though they can publish, so the header row is the only place they appear`() {
        val host = member("host", isHost = true, onStage = true)
        val guest = member("guest", isHost = false, onStage = true)
        val listener = member("listener", isHost = false, onStage = false)

        assertEquals(listOf(guest), stageMembers(listOf(host, guest, listener)))
    }

    @Test
    fun `stageMembers is empty when only the host is connected`() {
        assertTrue(stageMembers(listOf(member("host", isHost = true, onStage = true))).isEmpty())
    }

    // offAirPromptFor

    @Test
    fun `offAirPromptFor offers the reminder only while the show is still scheduled`() {
        assertEquals(OffAirPrompt.SCHEDULED, offAirPromptFor("scheduled"))
    }

    @Test
    fun `offAirPromptFor offers a Join once the show is off air but no longer scheduled`() {
        assertEquals(OffAirPrompt.JOIN, offAirPromptFor("active"))
    }

    @Test
    fun `offAirPromptFor falls back to the reminder once the show has ended or expired`() {
        assertEquals(OffAirPrompt.NOTIFY, offAirPromptFor("ended"))
        assertEquals(OffAirPrompt.NOTIFY, offAirPromptFor("expired"))
    }

    // showScreenKindFor / offAirPillFor (issue #966: an ended or expired show
    // shows its recordings instead of a room, and reads "Ended", not the raw
    // status)

    @Test
    fun `showScreenKindFor routes ended and expired shows to the ended screen`() {
        assertEquals(ShowScreenKind.ENDED, showScreenKindFor("ended"))
        assertEquals(ShowScreenKind.ENDED, showScreenKindFor("expired"))
    }

    @Test
    fun `showScreenKindFor keeps every other status on the room screen`() {
        for (status in listOf("active", "live", "scheduled", "scheduled_past")) {
            assertEquals(ShowScreenKind.ROOM, showScreenKindFor(status))
        }
    }

    @Test
    fun `offAirPillFor reads Ended for both ended and expired`() {
        assertEquals(OffAirPill.ENDED, offAirPillFor("ended"))
        assertEquals(OffAirPill.ENDED, offAirPillFor("expired"))
    }

    @Test
    fun `offAirPillFor reads Off air while off air and falls back to the raw status otherwise`() {
        assertEquals(OffAirPill.OFF_AIR, offAirPillFor("active"))
        assertEquals(OffAirPill.OFF_AIR, offAirPillFor("live"))
        assertEquals(OffAirPill.RAW, offAirPillFor("scheduled"))
    }

    // shouldConfirmShowSwitch / isLastOnStage (the app-wide
    // session outliving the screen is what lets a host
    // silently swap out of their own show by opening another one).

    private fun connected(
        showId: String,
        role: String = "host",
        onAir: Boolean = false,
        scheduled: Boolean = false,
        members: List<RoomMember> = emptyList(),
        anonymousListeners: Int = 0,
        maxStageSize: Int? = null,
        hostPlan: String? = null,
        invited: Set<String> = emptySet(),
        anonymous: Boolean = false,
        endsAt: Long? = null,
        listenLimitEndsAt: Long? = null,
        notice: String? = null,
    ) = RoomState.Connected(
        showId = showId,
        join = JoinResponse(
            token = "t",
            wsUrl = "wss://example",
            role = role,
            roomName = showId,
            identity = "did:example:1",
            handle = "host",
            maxStageSize = maxStageSize,
            hostPlan = hostPlan,
            anonymous = anonymous,
        ),
        onAir = onAir,
        scheduled = scheduled,
        members = members,
        anonymousListeners = anonymousListeners,
        invited = invited,
        endsAt = endsAt,
        listenLimitEndsAt = listenLimitEndsAt,
        notice = notice,
    )

    private fun show(sessionCount: Int = 0, status: String = "active") = Show(
        id = "show-1",
        slug = "show-1",
        title = "A show",
        sessionCount = sessionCount,
        status = status,
        host = PublicHost(did = "did:example:1", handle = "host"),
    )

    @Test
    fun `shouldConfirmShowSwitch asks before swapping a different show out from under its own host`() {
        assertTrue(shouldConfirmShowSwitch(connected(showId = "A", role = "host"), targetShowId = "B"))
    }

    @Test
    fun `shouldConfirmShowSwitch lets a listener or speaker swap quietly`() {
        assertFalse(shouldConfirmShowSwitch(connected(showId = "A", role = "audience"), targetShowId = "B"))
        assertFalse(shouldConfirmShowSwitch(connected(showId = "A", role = "speaker"), targetShowId = "B"))
    }

    @Test
    fun `shouldConfirmShowSwitch never asks for the show already connected`() {
        assertFalse(shouldConfirmShowSwitch(connected(showId = "A", role = "host"), targetShowId = "A"))
    }

    @Test
    fun `shouldConfirmShowSwitch never asks when nothing is connected yet`() {
        assertFalse(shouldConfirmShowSwitch(RoomState.Idle, targetShowId = "B"))
    }

    @Test
    fun `isLastOnStage is true whether on air or off, as long as the show is not scheduled and no one else shares the stage`() {
        val host = member("host", isHost = true, onStage = true)
        assertTrue(isLastOnStage(connected(showId = "A", onAir = true, members = listOf(host))))
        assertTrue(isLastOnStage(connected(showId = "A", onAir = false, members = listOf(host))))
        assertFalse(isLastOnStage(connected(showId = "A", onAir = false, scheduled = true, members = listOf(host))))
        assertFalse(
            isLastOnStage(
                connected(showId = "A", onAir = true, members = listOf(host, member("guest", isHost = false, onStage = true)))
            )
        )
    }

    // stageCapFor (mirrors SpaceRoom.tsx's own stageCap)

    @Test
    fun `stageCapFor is null with no cap on the host's plan`() {
        val host = member("host", isHost = true, onStage = true)
        assertNull(stageCapFor(connected(showId = "A", members = listOf(host), maxStageSize = null)))
    }

    @Test
    fun `stageCapFor is null while on-stage members and invites are under the cap`() {
        val host = member("host", isHost = true, onStage = true)
        val speaker = member("speaker", isHost = false, onStage = true)
        assertNull(stageCapFor(connected(showId = "A", members = listOf(host, speaker), maxStageSize = 3)))
    }

    @Test
    fun `stageCapFor counts the host as stage occupancy, same as SpaceRoom's speakers list`() {
        val host = member("host", isHost = true, onStage = true)
        assertEquals(StageCap(1, false), stageCapFor(connected(showId = "A", members = listOf(host), maxStageSize = 1)))
    }

    @Test
    fun `stageCapFor counts this session's pending invites toward the cap`() {
        val host = member("host", isHost = true, onStage = true)
        val cap = stageCapFor(connected(showId = "A", members = listOf(host), maxStageSize = 2, invited = setOf("did:example:2")))
        assertEquals(StageCap(2, false), cap)
    }

    @Test
    fun `stageCapFor flags a Free host only, for the upgrade hint`() {
        val host = member("host", isHost = true, onStage = true)
        assertTrue(stageCapFor(connected(showId = "A", members = listOf(host), maxStageSize = 1, hostPlan = "free"))!!.isFreeHost)
        assertFalse(stageCapFor(connected(showId = "A", members = listOf(host), maxStageSize = 1, hostPlan = "plus"))!!.isFreeHost)
    }

    // deletesShowOnLeave (mirrors the web dialog's copy for the
    // never-aired show the LiveKit webhook deletes once its host is the
    // last one out).

    private val aloneHost = member("host", isHost = true, onStage = true, isLocal = true)

    @Test
    fun `deletesShowOnLeave is true for a never-aired, unscheduled show with the host alone in the room`() {
        assertTrue(
            deletesShowOnLeave(
                connected(showId = "A", onAir = false, members = listOf(aloneHost)),
                show(sessionCount = 0, status = "active"),
            )
        )
    }

    @Test
    fun `deletesShowOnLeave is false once the show has had a session`() {
        assertFalse(
            deletesShowOnLeave(
                connected(showId = "A", onAir = false, members = listOf(aloneHost)),
                show(sessionCount = 1, status = "active"),
            )
        )
    }

    @Test
    fun `deletesShowOnLeave is false for a scheduled show`() {
        assertFalse(
            deletesShowOnLeave(
                connected(showId = "A", onAir = false, members = listOf(aloneHost)),
                show(sessionCount = 0, status = "scheduled"),
            )
        )
    }

    @Test
    fun `deletesShowOnLeave is false while the show is on air`() {
        assertFalse(
            deletesShowOnLeave(
                connected(showId = "A", onAir = true, members = listOf(aloneHost)),
                show(sessionCount = 0, status = "active"),
            )
        )
    }

    @Test
    fun `deletesShowOnLeave is true with listeners present, as long as the stage is empty`() {
        assertTrue(
            deletesShowOnLeave(
                connected(
                    showId = "A",
                    onAir = false,
                    members = listOf(aloneHost, member("listener", isHost = false, onStage = false)),
                ),
                show(sessionCount = 0, status = "active"),
            )
        )
        assertTrue(
            deletesShowOnLeave(
                connected(showId = "A", onAir = false, members = listOf(aloneHost), anonymousListeners = 1),
                show(sessionCount = 0, status = "active"),
            )
        )
    }

    @Test
    fun `deletesShowOnLeave is false once a co-host is on stage`() {
        assertFalse(
            deletesShowOnLeave(
                connected(
                    showId = "A",
                    onAir = false,
                    members = listOf(aloneHost, member("cohost", isHost = false, onStage = true)),
                ),
                show(sessionCount = 0, status = "active"),
            )
        )
    }

    @Test
    fun `deletesShowOnLeave is false for a speaker or listener, even alone`() {
        assertFalse(
            deletesShowOnLeave(
                connected(showId = "A", role = "speaker", onAir = false, members = listOf(aloneHost)),
                show(sessionCount = 0, status = "active"),
            )
        )
        assertFalse(deletesShowOnLeave(RoomState.Idle, show(sessionCount = 0, status = "active")))
    }

    // roomPanelHasContent (the on-air control and the
    // mute/step-down row moved into the studio box, so an on-air listener
    // with nothing else to say sees no panel at all instead of an empty card)

    private val NOW = 1_700_000_000_000L

    @Test
    fun `roomPanelHasContent is true for an anonymous listener regardless of anything else`() {
        assertTrue(roomPanelHasContent(connected(showId = "A", role = "audience", onAir = true, anonymous = true), NOW))
    }

    @Test
    fun `roomPanelHasContent is false for an on-air audience member with nothing due`() {
        assertFalse(roomPanelHasContent(connected(showId = "A", role = "audience", onAir = true), NOW))
    }

    @Test
    fun `roomPanelHasContent is false for an on-air host or speaker with nothing due`() {
        assertFalse(roomPanelHasContent(connected(showId = "A", role = "host", onAir = true), NOW))
        assertFalse(roomPanelHasContent(connected(showId = "A", role = "speaker", onAir = true), NOW))
    }

    @Test
    fun `roomPanelHasContent is true once the duration cap is within its last 10 minutes, only while on air`() {
        val justInside = connected(showId = "A", role = "host", onAir = true, endsAt = NOW + 600_000)
        val justOutside = connected(showId = "A", role = "host", onAir = true, endsAt = NOW + 600_001)
        assertTrue(roomPanelHasContent(justInside, NOW))
        assertFalse(roomPanelHasContent(justOutside, NOW))
    }

    @Test
    fun `roomPanelHasContent ignores the duration cap off air, where the off-air body already has content`() {
        assertTrue(roomPanelHasContent(connected(showId = "A", role = "host", onAir = false, endsAt = NOW + 600_001), NOW))
    }

    @Test
    fun `roomPanelHasContent is true once the listen limit is within its last 10 minutes, only off stage`() {
        val audience = connected(showId = "A", role = "audience", onAir = true, listenLimitEndsAt = NOW + 600_000)
        val onStage = connected(showId = "A", role = "speaker", onAir = true, listenLimitEndsAt = NOW + 600_000)
        assertTrue(roomPanelHasContent(audience, NOW))
        assertFalse(roomPanelHasContent(onStage, NOW))
    }

    @Test
    fun `roomPanelHasContent is true off air for every role, for the off-air body alone`() {
        assertTrue(roomPanelHasContent(connected(showId = "A", role = "host", onAir = false), NOW))
        assertTrue(roomPanelHasContent(connected(showId = "A", role = "speaker", onAir = false), NOW))
        assertTrue(roomPanelHasContent(connected(showId = "A", role = "audience", onAir = false), NOW))
    }

    @Test
    fun `roomPanelHasContent is true on air with a server notice, false without one`() {
        assertTrue(roomPanelHasContent(connected(showId = "A", role = "host", onAir = true, notice = "Reconnecting…"), NOW))
        assertFalse(roomPanelHasContent(connected(showId = "A", role = "host", onAir = true, notice = null), NOW))
    }
}
