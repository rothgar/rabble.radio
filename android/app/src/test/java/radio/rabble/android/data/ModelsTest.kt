package radio.rabble.android.data

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ModelsTest {

    // PublicHost

    @Test
    fun `PublicHost parses a full payload`() {
        val host = PublicHost.fromJson(
            JSONObject(
                """{"did":"did:plc:abc","handle":"alice.bsky.social","displayName":"Alice","avatarUrl":"https://example.com/a.png"}"""
            )
        )
        assertEquals("did:plc:abc", host.did)
        assertEquals("alice.bsky.social", host.handle)
        assertEquals("Alice", host.displayName)
        assertEquals("https://example.com/a.png", host.avatarUrl)
    }

    @Test
    fun `PublicHost defaults a missing displayName to null`() {
        val host = PublicHost.fromJson(
            JSONObject("""{"did":"did:plc:abc","handle":"alice.bsky.social","avatarUrl":"https://example.com/a.png"}""")
        )
        assertNull(host.displayName)
    }

    @Test
    fun `PublicHost defaults a missing avatarUrl to null`() {
        val host = PublicHost.fromJson(
            JSONObject("""{"did":"did:plc:abc","handle":"alice.bsky.social","displayName":"Alice"}""")
        )
        assertNull(host.avatarUrl)
    }

    @Test
    fun `PublicHost defaults a missing isSystem to false`() {
        val host = PublicHost.fromJson(
            JSONObject("""{"did":"did:plc:abc","handle":"alice.bsky.social"}""")
        )
        assertFalse(host.isSystem)
    }

    @Test
    fun `PublicHost parses isSystem true for a hostless placeholder`() {
        val host = PublicHost.fromJson(
            JSONObject("""{"did":"did:plc:rabble-system","handle":"rabble.radio","isSystem":true}""")
        )
        assertTrue(host.isSystem)
    }

    @Test
    fun `PublicHost parses planBadge dj and producer`() {
        val dj = PublicHost.fromJson(
            JSONObject("""{"did":"did:plc:abc","handle":"alice.bsky.social","planBadge":"dj"}""")
        )
        assertEquals(PlanBadge.DJ, dj.planBadge)
        val producer = PublicHost.fromJson(
            JSONObject("""{"did":"did:plc:abc","handle":"alice.bsky.social","planBadge":"producer"}""")
        )
        assertEquals(PlanBadge.PRODUCER, producer.planBadge)
    }

    @Test
    fun `PublicHost defaults a missing planBadge to null`() {
        val host = PublicHost.fromJson(
            JSONObject("""{"did":"did:plc:abc","handle":"alice.bsky.social"}""")
        )
        assertNull(host.planBadge)
    }

    @Test
    fun `PublicHost treats an unknown planBadge as null, not a crash`() {
        val host = PublicHost.fromJson(
            JSONObject("""{"did":"did:plc:abc","handle":"alice.bsky.social","planBadge":"enterprise"}""")
        )
        assertNull(host.planBadge)
    }

    // Replay

    private val fullReplayJson =
        """{"recordingId":"rec-1","audioUrl":"/replays/rec-1.m4a","contentType":"audio/aac",
           "startedAt":"2025-12-01T00:00:00Z","endedAt":"2025-12-01T01:00:00Z",
           "durationSeconds":3600,"sizeBytes":123456}"""

    @Test
    fun `Replay parses a full payload`() {
        val replay = Replay.fromJson(JSONObject(fullReplayJson))
        assertEquals("rec-1", replay.recordingId)
        assertEquals("/replays/rec-1.m4a", replay.audioUrl)
        assertEquals("audio/aac", replay.contentType)
        assertEquals("2025-12-01T00:00:00Z", replay.startedAt)
        assertEquals("2025-12-01T01:00:00Z", replay.endedAt)
        assertEquals(3600, replay.durationSeconds)
        assertEquals(123456L, replay.sizeBytes)
    }

    @Test
    fun `Replay defaults a missing contentType to audio_mp4`() {
        val o = JSONObject(fullReplayJson).apply { remove("contentType") }
        assertEquals("audio/mp4", Replay.fromJson(o).contentType)
    }

    @Test
    fun `Replay defaults a missing startedAt to empty string`() {
        val o = JSONObject(fullReplayJson).apply { remove("startedAt") }
        assertEquals("", Replay.fromJson(o).startedAt)
    }

    @Test
    fun `Replay defaults a missing endedAt to null`() {
        val o = JSONObject(fullReplayJson).apply { remove("endedAt") }
        assertNull(Replay.fromJson(o).endedAt)
    }

    @Test
    fun `Replay defaults a missing durationSeconds to null`() {
        val o = JSONObject(fullReplayJson).apply { remove("durationSeconds") }
        assertNull(Replay.fromJson(o).durationSeconds)
    }

    @Test
    fun `Replay defaults a missing sizeBytes to null`() {
        val o = JSONObject(fullReplayJson).apply { remove("sizeBytes") }
        assertNull(Replay.fromJson(o).sizeBytes)
    }

    // HostedRecording

    @Test
    fun `HostedRecording parses a full payload including downloadCount`() {
        val recording = HostedRecording.fromJson(
            JSONObject(
                """{"id":"rec-1","status":"available","startedAt":"2025-12-01T00:00:00Z","endedAt":"2025-12-01T01:00:00Z","sizeBytes":123456,"downloadCount":42}"""
            )
        )
        assertEquals("rec-1", recording.id)
        assertEquals("available", recording.status)
        assertEquals(123456L, recording.sizeBytes)
        assertEquals(42, recording.downloadCount)
    }

    @Test
    fun `HostedRecording defaults a missing downloadCount to zero`() {
        val o = JSONObject(
            """{"id":"rec-1","status":"available","startedAt":"2025-12-01T00:00:00Z","endedAt":"2025-12-01T01:00:00Z","sizeBytes":100}"""
        )
        assertEquals(0, HostedRecording.fromJson(o).downloadCount)
    }

    // DueReminder

    @Test
    fun `DueReminder parses a full payload`() {
        val reminder = DueReminder.fromJson(
            JSONObject(
                """{"spaceId":"show-1","title":"Friday Jam","host":{"displayName":"Alice","handle":"alice.bsky.social"}}"""
            )
        )
        assertEquals("show-1", reminder.spaceId)
        assertEquals("Friday Jam", reminder.title)
        assertEquals("Alice", reminder.hostName)
    }

    @Test
    fun `DueReminder defaults a missing title to A show`() {
        val reminder = DueReminder.fromJson(
            JSONObject("""{"spaceId":"show-1","host":{"displayName":"Alice"}}""")
        )
        assertEquals("A show", reminder.title)
    }

    @Test
    fun `DueReminder defaults a missing host to The host`() {
        val reminder = DueReminder.fromJson(JSONObject("""{"spaceId":"show-1","title":"Friday Jam"}"""))
        assertEquals("The host", reminder.hostName)
    }

    @Test
    fun `DueReminder falls back to the handle when the host has no displayName`() {
        val reminder = DueReminder.fromJson(
            JSONObject("""{"spaceId":"show-1","title":"Friday Jam","host":{"handle":"alice.bsky.social"}}""")
        )
        assertEquals("@alice.bsky.social", reminder.hostName)
    }

    // Show

    private val fullShowJson = """{
        "id":"show-1","slug":"friday-jam","title":"Friday Jam","description":"A chill set",
        "isLive":true,"status":"live","scheduledAt":"2026-01-01T00:00:00Z","expiresAt":"2026-01-02T00:00:00Z",
        "listenerCount":12,"speakerCount":3,"reactionCount":7,"likeCount":42,"sessionCount":5,"totalListeners":100,
        "hostsCount":2,"audienceCount":15,"shareCount":9,
        "tags":["music","chill"],"createdAt":"2025-12-01T00:00:00Z","updatedAt":"2025-12-02T00:00:00Z","lastLiveAt":"2025-12-03T00:00:00Z",
        "host":{"did":"did:plc:host","handle":"host.bsky.social"},
        "shareableUrl":"https://rabble.radio/s/show-1",
        "replay":{"recordingId":"rec-1","audioUrl":"/replays/rec-1.m4a"},
        "reminded":true,"hostFollowed":true,"hostSubscribed":true,"isNamedShow":true,"showFollowed":true,
        "followedInRoom":[{"did":"did:plc:friend","handle":"friend.bsky.social"}],
        "musicMood":"lofi","musicOnStage":false,"saveToPds":true,
        "audience":"invited","inviteDids":[{"did":"did:plc:inv","handle":"inv.bsky.social"}],"hostPaidFeatures":true
    }"""

    private fun showJsonWithout(key: String): JSONObject = JSONObject(fullShowJson).apply { remove(key) }

    @Test
    fun `Show parses a full payload`() {
        val show = Show.fromJson(JSONObject(fullShowJson))
        assertEquals("show-1", show.id)
        assertEquals("friday-jam", show.slug)
        assertEquals("Friday Jam", show.title)
        assertEquals("A chill set", show.description)
        assertTrue(show.isLive)
        assertEquals("live", show.status)
        assertEquals("2026-01-01T00:00:00Z", show.scheduledAt)
        assertEquals("2026-01-02T00:00:00Z", show.expiresAt)
        assertEquals(12, show.listenerCount)
        assertEquals(3, show.speakerCount)
        assertEquals(7, show.reactionCount)
        assertEquals(42, show.likeCount)
        assertEquals(5, show.sessionCount)
        assertEquals(100, show.totalListeners)
        assertEquals(2, show.hostsCount)
        assertEquals(15, show.audienceCount)
        assertEquals(9, show.shareCount)
        assertEquals(listOf("music", "chill"), show.tags)
        assertEquals("2025-12-01T00:00:00Z", show.createdAt)
        assertEquals("2025-12-02T00:00:00Z", show.updatedAt)
        assertEquals("2025-12-03T00:00:00Z", show.lastLiveAt)
        assertEquals("did:plc:host", show.host.did)
        assertEquals("https://rabble.radio/s/show-1", show.shareableUrl)
        assertEquals("rec-1", show.replay?.recordingId)
        assertTrue(show.reminded)
        assertTrue(show.hostFollowed)
        assertTrue(show.hostSubscribed)
        assertTrue(show.isNamedShow)
        assertTrue(show.showFollowed)
        assertEquals(1, show.followedInRoom.size)
        assertEquals("did:plc:friend", show.followedInRoom[0].did)
        assertEquals("lofi", show.musicMood)
        assertFalse(show.musicOnStage)
        assertTrue(show.saveToPds)
        assertEquals("invited", show.audience)
        assertEquals(1, show.inviteDids.size)
        assertEquals("did:plc:inv", show.inviteDids[0].did)
        assertEquals("inv.bsky.social", show.inviteDids[0].handle)
        assertTrue(show.hostPaidFeatures)
    }

    @Test
    fun `Show defaults a missing lastLiveAt to null`() {
        assertNull(Show.fromJson(showJsonWithout("lastLiveAt")).lastLiveAt)
    }

    @Test
    fun `Show parses the audience, invitees and host paid features`() {
        val show = Show.fromJson(JSONObject(fullShowJson))
        assertEquals("invited", show.audience)
        assertEquals(listOf("did:plc:inv"), show.inviteDids.map { it.did })
        assertTrue(show.hostPaidFeatures)
    }

    @Test
    fun `Show defaults a missing audience to public`() {
        assertEquals("public", Show.fromJson(showJsonWithout("audience")).audience)
    }

    @Test
    fun `Show defaults a missing inviteDids to an empty list`() {
        assertEquals(emptyList<Invitee>(), Show.fromJson(showJsonWithout("inviteDids")).inviteDids)
    }

    @Test
    fun `Show defaults a missing hostPaidFeatures to false`() {
        assertFalse(Show.fromJson(showJsonWithout("hostPaidFeatures")).hostPaidFeatures)
    }

    @Test
    fun `Show defaults a missing saveToPds to false`() {
        assertFalse(Show.fromJson(showJsonWithout("saveToPds")).saveToPds)
    }

    @Test
    fun `Show defaults a missing slug to empty string`() {
        assertEquals("", Show.fromJson(showJsonWithout("slug")).slug)
    }

    @Test
    fun `Show defaults a missing description to null`() {
        assertNull(Show.fromJson(showJsonWithout("description")).description)
    }

    @Test
    fun `Show defaults a missing isLive to false`() {
        assertFalse(Show.fromJson(showJsonWithout("isLive")).isLive)
    }

    @Test
    fun `Show defaults a missing status to active`() {
        assertEquals("active", Show.fromJson(showJsonWithout("status")).status)
    }

    @Test
    fun `Show defaults a missing scheduledAt to null`() {
        assertNull(Show.fromJson(showJsonWithout("scheduledAt")).scheduledAt)
    }

    @Test
    fun `Show defaults a missing expiresAt to null`() {
        assertNull(Show.fromJson(showJsonWithout("expiresAt")).expiresAt)
    }

    @Test
    fun `Show defaults a missing listenerCount to zero`() {
        assertEquals(0, Show.fromJson(showJsonWithout("listenerCount")).listenerCount)
    }

    @Test
    fun `Show defaults a missing speakerCount to zero`() {
        assertEquals(0, Show.fromJson(showJsonWithout("speakerCount")).speakerCount)
    }

    @Test
    fun `Show defaults a missing reactionCount to zero`() {
        assertEquals(0, Show.fromJson(showJsonWithout("reactionCount")).reactionCount)
    }

    @Test
    fun `Show defaults a missing likeCount to zero`() {
        assertEquals(0, Show.fromJson(showJsonWithout("likeCount")).likeCount)
    }

    @Test
    fun `Show defaults a missing sessionCount to zero`() {
        assertEquals(0, Show.fromJson(showJsonWithout("sessionCount")).sessionCount)
    }

    @Test
    fun `Show defaults a missing totalListeners to zero`() {
        assertEquals(0, Show.fromJson(showJsonWithout("totalListeners")).totalListeners)
    }

    @Test
    fun `Show defaults a missing hostsCount to zero`() {
        assertEquals(0, Show.fromJson(showJsonWithout("hostsCount")).hostsCount)
    }

    @Test
    fun `Show defaults a missing audienceCount to zero`() {
        assertEquals(0, Show.fromJson(showJsonWithout("audienceCount")).audienceCount)
    }

    @Test
    fun `Show defaults a missing shareCount to zero`() {
        assertEquals(0, Show.fromJson(showJsonWithout("shareCount")).shareCount)
    }

    @Test
    fun `Show defaults missing tags to an empty list`() {
        assertEquals(emptyList<String>(), Show.fromJson(showJsonWithout("tags")).tags)
    }

    @Test
    fun `Show defaults a missing createdAt to empty string`() {
        assertEquals("", Show.fromJson(showJsonWithout("createdAt")).createdAt)
    }

    @Test
    fun `Show defaults a missing updatedAt to empty string`() {
        assertEquals("", Show.fromJson(showJsonWithout("updatedAt")).updatedAt)
    }

    @Test
    fun `Show defaults a missing shareableUrl to empty string`() {
        assertEquals("", Show.fromJson(showJsonWithout("shareableUrl")).shareableUrl)
    }

    @Test
    fun `Show defaults a missing replay to null`() {
        assertNull(Show.fromJson(showJsonWithout("replay")).replay)
    }

    @Test
    fun `Show defaults a missing reminded to false`() {
        assertFalse(Show.fromJson(showJsonWithout("reminded")).reminded)
    }

    @Test
    fun `Show defaults a missing hostFollowed to false`() {
        assertFalse(Show.fromJson(showJsonWithout("hostFollowed")).hostFollowed)
    }

    @Test
    fun `Show defaults a missing hostSubscribed to false`() {
        assertFalse(Show.fromJson(showJsonWithout("hostSubscribed")).hostSubscribed)
    }

    @Test
    fun `Show defaults a missing isNamedShow to false`() {
        assertFalse(Show.fromJson(showJsonWithout("isNamedShow")).isNamedShow)
    }

    @Test
    fun `Show defaults a missing showFollowed to false`() {
        assertFalse(Show.fromJson(showJsonWithout("showFollowed")).showFollowed)
    }

    @Test
    fun `Show defaults missing followedInRoom to an empty list`() {
        assertEquals(emptyList<PublicHost>(), Show.fromJson(showJsonWithout("followedInRoom")).followedInRoom)
    }

    @Test
    fun `Show defaults a missing musicMood to null`() {
        assertNull(Show.fromJson(showJsonWithout("musicMood")).musicMood)
    }

    @Test
    fun `Show defaults a missing musicOnStage to true`() {
        assertTrue(Show.fromJson(showJsonWithout("musicOnStage")).musicOnStage)
    }

    @Test
    fun `Show parses coHosts so a co-host is recognised off air`() {
        val o = JSONObject(fullShowJson).put(
            "coHosts",
            JSONArray(
                """[{"did":"did:plc:cohost","handle":"cohost.bsky.social"},
                    {"did":"did:plc:second","handle":"second.bsky.social"}]"""
            )
        )
        val show = Show.fromJson(o)
        assertEquals(2, show.coHosts.size)
        assertEquals("did:plc:cohost", show.coHosts[0].did)
        assertEquals("cohost.bsky.social", show.coHosts[0].handle)
        assertEquals("did:plc:second", show.coHosts[1].did)
    }

    @Test
    fun `Show defaults a missing coHosts to an empty list`() {
        assertEquals(emptyList<PublicHost>(), Show.fromJson(showJsonWithout("coHosts")).coHosts)
    }

    // JoinedShow

    private val fullJoinedShowJson = """{
        "sessionId":"sess-1","role":"speaker","joinedAt":"2025-12-01T00:00:00Z","stageSeconds":120,
        "space":{
            "id":"show-1","title":"Friday Jam","status":"live","isLive":true,"tags":["music"],
            "host":{"did":"did:plc:host","handle":"host.bsky.social"},"hostSubscribed":true
        }
    }"""

    private fun joinedShowJsonWithout(key: String): JSONObject {
        val o = JSONObject(fullJoinedShowJson)
        if (o.has(key)) o.remove(key) else o.getJSONObject("space").remove(key)
        return o
    }

    @Test
    fun `JoinedShow parses a full payload`() {
        val joined = JoinedShow.fromJson(JSONObject(fullJoinedShowJson))
        assertEquals("sess-1", joined.sessionId)
        assertEquals("speaker", joined.role)
        assertEquals("2025-12-01T00:00:00Z", joined.joinedAt)
        assertEquals(120, joined.stageSeconds)
        assertEquals("show-1", joined.showId)
        assertEquals("Friday Jam", joined.title)
        assertEquals("live", joined.status)
        assertTrue(joined.isLive)
        assertEquals(listOf("music"), joined.tags)
        assertEquals("did:plc:host", joined.host.did)
        assertTrue(joined.hostSubscribed)
    }

    @Test
    fun `JoinedShow defaults a missing role to audience`() {
        assertEquals("audience", JoinedShow.fromJson(joinedShowJsonWithout("role")).role)
    }

    @Test
    fun `JoinedShow defaults a missing joinedAt to empty string`() {
        assertEquals("", JoinedShow.fromJson(joinedShowJsonWithout("joinedAt")).joinedAt)
    }

    @Test
    fun `JoinedShow defaults a missing stageSeconds to zero`() {
        assertEquals(0, JoinedShow.fromJson(joinedShowJsonWithout("stageSeconds")).stageSeconds)
    }

    @Test
    fun `JoinedShow defaults a missing space status to active`() {
        assertEquals("active", JoinedShow.fromJson(joinedShowJsonWithout("status")).status)
    }

    @Test
    fun `JoinedShow defaults a missing space isLive to false`() {
        assertFalse(JoinedShow.fromJson(joinedShowJsonWithout("isLive")).isLive)
    }

    @Test
    fun `JoinedShow defaults missing space tags to an empty list`() {
        assertEquals(emptyList<String>(), JoinedShow.fromJson(joinedShowJsonWithout("tags")).tags)
    }

    @Test
    fun `JoinedShow defaults a missing hostSubscribed to false`() {
        assertFalse(JoinedShow.fromJson(joinedShowJsonWithout("hostSubscribed")).hostSubscribed)
    }

    // MyShows

    private val fullMyShowsJson = """{
        "hosted":[{"id":"show-1","title":"Friday Jam","host":{"did":"did:plc:host","handle":"host.bsky.social"}}],
        "joined":[{"sessionId":"sess-1","space":{"id":"show-2","title":"Saturday Set","host":{"did":"did:plc:h2","handle":"h2.bsky.social"}}}]
    }"""

    @Test
    fun `MyShows parses a full payload`() {
        val myShows = MyShows.fromJson(JSONObject(fullMyShowsJson))
        assertEquals(1, myShows.hosted.size)
        assertEquals("show-1", myShows.hosted[0].id)
        assertEquals(1, myShows.joined.size)
        assertEquals("sess-1", myShows.joined[0].sessionId)
    }

    @Test
    fun `MyShows defaults missing hosted to an empty list`() {
        val o = JSONObject(fullMyShowsJson).apply { remove("hosted") }
        assertEquals(emptyList<Show>(), MyShows.fromJson(o).hosted)
    }

    @Test
    fun `MyShows defaults missing joined to an empty list`() {
        val o = JSONObject(fullMyShowsJson).apply { remove("joined") }
        assertEquals(emptyList<JoinedShow>(), MyShows.fromJson(o).joined)
    }

    // HostPage

    private val fullHostPageJson = """{
        "host":{"did":"did:plc:alice","handle":"alice.bsky.social","displayName":"Alice","avatarUrl":"https://example.com/a.png","isSupporter":true,"planBadge":"dj"},
        "isSelf":false,
        "following":true,
        "shows":[{"id":"show-1","title":"Friday Jam","host":{"did":"did:plc:alice","handle":"alice.bsky.social"}}],
        "podcastShows":[{"spaceId":"show-1","title":"Friday Jam","description":"A weekly music show","artUrl":"https://example.com/art.png","pageUrl":"https://rabble.radio/show/show-1","episodeCount":3,"latestAt":"2025-01-01T00:00:00.000Z"}],
        "stationTags":["Music"],
        "feedUrl":"https://rabble.radio/podcast/alice.bsky.social/feed.xml"
    }"""

    @Test
    fun `HostPage parses a full payload`() {
        val page = HostPage.fromJson(JSONObject(fullHostPageJson))
        assertEquals("did:plc:alice", page.host.did)
        assertEquals("alice.bsky.social", page.host.handle)
        assertEquals("Alice", page.host.displayName)
        assertTrue(page.host.isSupporter)
        assertEquals(PlanBadge.DJ, page.host.planBadge)
        assertFalse(page.isSelf)
        assertTrue(page.following)
        assertEquals(1, page.shows.size)
        assertEquals("show-1", page.shows[0].id)
        assertEquals(1, page.podcastShows.size)
        assertEquals("show-1", page.podcastShows[0].spaceId)
        assertEquals("Friday Jam", page.podcastShows[0].title)
        assertEquals("A weekly music show", page.podcastShows[0].description)
        assertEquals("https://rabble.radio/show/show-1", page.podcastShows[0].pageUrl)
        assertEquals(3, page.podcastShows[0].episodeCount)
        assertEquals("2025-01-01T00:00:00.000Z", page.podcastShows[0].latestAt)
        assertEquals(listOf("Music"), page.stationTags)
        assertEquals("https://rabble.radio/podcast/alice.bsky.social/feed.xml", page.feedUrl)
    }

    @Test
    fun `HostPage defaults missing isSelf, following and feedUrl`() {
        val o = JSONObject(fullHostPageJson).apply {
            remove("isSelf")
            remove("following")
            put("feedUrl", JSONObject.NULL)
        }
        val page = HostPage.fromJson(o)
        assertFalse(page.isSelf)
        assertFalse(page.following)
        assertNull(page.feedUrl)
    }

    @Test
    fun `HostPage defaults missing shows, podcastShows and stationTags to empty lists`() {
        val o = JSONObject(fullHostPageJson).apply {
            remove("shows")
            remove("podcastShows")
            remove("stationTags")
        }
        val page = HostPage.fromJson(o)
        assertEquals(emptyList<Show>(), page.shows)
        assertEquals(emptyList<HostShowPodcast>(), page.podcastShows)
        assertEquals(emptyList<String>(), page.stationTags)
    }

    @Test
    fun `HostProfile defaults a missing isSupporter to false and planBadge to null`() {
        val o = JSONObject(fullHostPageJson).getJSONObject("host").apply {
            remove("isSupporter")
            remove("planBadge")
        }
        val host = HostProfile.fromJson(o)
        assertFalse(host.isSupporter)
        assertNull(host.planBadge)
    }

    @Test
    fun `HostShowPodcast parses a card and defaults a missing pageUrl to null`() {
        val withPage = HostShowPodcast.fromJson(
            JSONObject(
                """{"spaceId":"s1","title":"T","description":"D","artUrl":"https://example.com/a.png","pageUrl":"https://rabble.radio/show/s1","episodeCount":5,"latestAt":"2025-01-01T00:00:00.000Z"}"""
            )
        )
        assertEquals("s1", withPage.spaceId)
        assertEquals("T", withPage.title)
        assertEquals("D", withPage.description)
        assertEquals("https://example.com/a.png", withPage.artUrl)
        assertEquals("https://rabble.radio/show/s1", withPage.pageUrl)
        assertEquals(5, withPage.episodeCount)
        assertEquals("2025-01-01T00:00:00.000Z", withPage.latestAt)

        val noPage = HostShowPodcast.fromJson(
            JSONObject("""{"spaceId":"s2","title":"T","description":"D","artUrl":"https://example.com/a.png","episodeCount":1,"latestAt":"2025-01-01T00:00:00.000Z"}""")
        )
        assertNull(noPage.pageUrl)
        assertEquals(1, noPage.episodeCount)
    }

    // Me

    private val fullMeJson = """{"id":"user-1","did":"did:plc:abc","handle":"alice.bsky.social","displayName":"Alice","avatarUrl":"https://example.com/a.png","isAdmin":true,"isModerator":true,"paidFeatures":true,
        "followingFeedUrl":"https://rabble.radio/podcast/following/tok123/feed.xml",
        "episodes":[{"replay":{"recordingId":"rec-1","audioUrl":"/replays/rec-1.m4a"},"showId":"space-1","showTitle":"The Daily Show"}],
        "hostEligibility":{"eligible":false,"followers":42,"follows":18,"minFollowers":100,"minFollows":20},
        "weeklyShowUsage":{"limit":3,"used":2,"resetsAt":"2026-01-15T19:30:00.000Z"}}"""

    @Test
    fun `Me parses a full payload`() {
        val me = Me.fromJson(JSONObject(fullMeJson))
        assertEquals("user-1", me.id)
        assertEquals("did:plc:abc", me.did)
        assertEquals("alice.bsky.social", me.handle)
        assertEquals("Alice", me.displayName)
        assertEquals("https://example.com/a.png", me.avatarUrl)
        assertEquals(true, me.isAdmin)
        assertEquals(true, me.isModerator)
        assertEquals(true, me.paidFeatures)
        assertEquals("https://rabble.radio/podcast/following/tok123/feed.xml", me.followingFeedUrl)
        assertEquals(1, me.episodes.size)
        assertEquals("rec-1", me.episodes[0].replay.recordingId)
        assertEquals("space-1", me.episodes[0].showId)
        assertEquals("The Daily Show", me.episodes[0].showTitle)
        assertEquals(false, me.hostEligibility.eligible)
        assertEquals(42, me.hostEligibility.followers)
        assertEquals(18, me.hostEligibility.follows)
        assertEquals(100, me.hostEligibility.minFollowers)
        assertEquals(20, me.hostEligibility.minFollows)
        assertEquals(3, me.weeklyShowUsage.limit)
        assertEquals(2, me.weeklyShowUsage.used)
        assertEquals("2026-01-15T19:30:00.000Z", me.weeklyShowUsage.resetsAt)
    }

    @Test
    fun `Me defaults a missing hostEligibility to eligible`() {
        val o = JSONObject(fullMeJson).apply { remove("hostEligibility") }
        assertEquals(HostEligibility(), Me.fromJson(o).hostEligibility)
    }

    @Test
    fun `Me defaults a missing weeklyShowUsage to unlimited`() {
        val o = JSONObject(fullMeJson).apply { remove("weeklyShowUsage") }
        assertEquals(WeeklyShowUsage(), Me.fromJson(o).weeklyShowUsage)
    }

    @Test
    fun `Me defaults a missing id to empty string`() {
        val o = JSONObject(fullMeJson).apply { remove("id") }
        assertEquals("", Me.fromJson(o).id)
    }

    @Test
    fun `Me defaults a missing displayName to null`() {
        val o = JSONObject(fullMeJson).apply { remove("displayName") }
        assertNull(Me.fromJson(o).displayName)
    }

    @Test
    fun `Me defaults a missing avatarUrl to null`() {
        val o = JSONObject(fullMeJson).apply { remove("avatarUrl") }
        assertNull(Me.fromJson(o).avatarUrl)
    }

    @Test
    fun `Me defaults a missing isAdmin to false`() {
        val o = JSONObject(fullMeJson).apply { remove("isAdmin") }
        assertEquals(false, Me.fromJson(o).isAdmin)
    }

    @Test
    fun `Me defaults a missing isModerator to false`() {
        val o = JSONObject(fullMeJson).apply { remove("isModerator") }
        assertEquals(false, Me.fromJson(o).isModerator)
    }

    @Test
    fun `Me defaults a missing paidFeatures to false`() {
        val o = JSONObject(fullMeJson).apply { remove("paidFeatures") }
        assertEquals(false, Me.fromJson(o).paidFeatures)
    }

    @Test
    fun `Me defaults a missing followingFeedUrl to empty string`() {
        val o = JSONObject(fullMeJson).apply { remove("followingFeedUrl") }
        assertEquals("", Me.fromJson(o).followingFeedUrl)
    }

    @Test
    fun `Me defaults a missing episodes to an empty list`() {
        val o = JSONObject(fullMeJson).apply { remove("episodes") }
        assertTrue(Me.fromJson(o).episodes.isEmpty())
    }

    @Test
    fun `Me defaults a missing planBadge to null`() {
        assertNull(Me.fromJson(JSONObject(fullMeJson)).planBadge)
        val o = JSONObject(fullMeJson).apply { put("planBadge", "dj") }
        assertEquals(PlanBadge.DJ, Me.fromJson(o).planBadge)
    }

    @Test
    fun `Me parses the plan, its display name and the podcatcher links`() {
        val o = JSONObject(fullMeJson).apply {
            put("plan", "pro")
            put("planName", "Producer")
            put(
                "followingFeedLinks",
                org.json.JSONArray(
                    """[{"id":"pocket-casts","name":"Pocket Casts","href":"https://pca.st/feed/x","kind":"web"},{"id":"overcast","name":"Overcast","href":"overcast://add","kind":"app"}]"""
                ),
            )
        }
        val me = Me.fromJson(o)
        assertEquals("pro", me.plan)
        assertEquals("Producer", me.planName)
        assertEquals(2, me.followingFeedLinks.size)
        assertEquals("pocket-casts", me.followingFeedLinks[0].id)
        assertEquals("Pocket Casts", me.followingFeedLinks[0].name)
        assertEquals("https://pca.st/feed/x", me.followingFeedLinks[0].href)
        assertEquals("web", me.followingFeedLinks[0].kind)
        assertEquals("app", me.followingFeedLinks[1].kind)
    }

    @Test
    fun `Me defaults the plan fields when absent`() {
        val me = Me.fromJson(JSONObject(fullMeJson))
        assertEquals("free", me.plan)
        assertNull(me.planName)
        assertTrue(me.followingFeedLinks.isEmpty())
    }

    // HostEligibility

    @Test
    fun `HostEligibility defaults a missing object to eligible`() {
        assertEquals(HostEligibility(), HostEligibility.fromJson(null))
    }

    @Test
    fun `HostEligibility defaults missing fields`() {
        val eligibility = HostEligibility.fromJson(JSONObject("{}"))
        assertEquals(HostEligibility(), eligibility)
    }

    @Test
    fun `HostEligibility formats the ineligible message like the web copy`() {
        val eligibility = HostEligibility(eligible = false, followers = 42, follows = 18, minFollowers = 100, minFollows = 20)
        assertEquals(
            "Hosting needs 100 followers and 20 follows on Bluesky; you have 42 and 18.",
            eligibility.ineligibleMessage(),
        )
    }

    // WeeklyShowUsage

    @Test
    fun `WeeklyShowUsage parses a full payload`() {
        val usage = WeeklyShowUsage.fromJson(
            JSONObject("""{"limit":3,"used":2,"resetsAt":"2026-01-15T19:30:00.000Z"}""")
        )
        assertEquals(3, usage.limit)
        assertEquals(2, usage.used)
        assertEquals("2026-01-15T19:30:00.000Z", usage.resetsAt)
    }

    @Test
    fun `WeeklyShowUsage parses a null limit as unlimited`() {
        val usage = WeeklyShowUsage.fromJson(
            JSONObject("""{"limit":null,"used":5,"resetsAt":null}""")
        )
        assertNull(usage.limit)
        assertFalse(usage.atLimit)
        assertNull(usage.showsLeft)
    }

    @Test
    fun `WeeklyShowUsage defaults a missing object to unlimited`() {
        assertEquals(WeeklyShowUsage(), WeeklyShowUsage.fromJson(null))
    }

    @Test
    fun `WeeklyShowUsage defaults missing fields`() {
        assertEquals(WeeklyShowUsage(), WeeklyShowUsage.fromJson(JSONObject("{}")))
    }

    @Test
    fun `WeeklyShowUsage is at the limit once used reaches limit`() {
        assertTrue(WeeklyShowUsage(limit = 3, used = 3).atLimit)
        assertTrue(WeeklyShowUsage(limit = 3, used = 4).atLimit)
        assertFalse(WeeklyShowUsage(limit = 3, used = 2).atLimit)
    }

    @Test
    fun `WeeklyShowUsage computes shows left, never below zero`() {
        assertEquals(1, WeeklyShowUsage(limit = 3, used = 2).showsLeft)
        assertEquals(0, WeeklyShowUsage(limit = 3, used = 3).showsLeft)
        assertEquals(0, WeeklyShowUsage(limit = 3, used = 4).showsLeft)
    }

    // FollowingFeedEpisode

    @Test
    fun `FollowingFeedEpisode parses a full payload`() {
        val episode = FollowingFeedEpisode.fromJson(
            JSONObject(
                """{"replay":{"recordingId":"rec-1","audioUrl":"/replays/rec-1.m4a","contentType":"audio/aac",
                   "startedAt":"2025-12-01T00:00:00Z","endedAt":"2025-12-01T01:00:00Z",
                   "durationSeconds":3600,"sizeBytes":123456},"showId":"space-1","showTitle":"The Daily Show"}"""
            )
        )
        assertEquals("rec-1", episode.replay.recordingId)
        assertEquals("/replays/rec-1.m4a", episode.replay.audioUrl)
        assertEquals(3600, episode.replay.durationSeconds)
        assertEquals("space-1", episode.showId)
        assertEquals("The Daily Show", episode.showTitle)
    }

    @Test
    fun `FollowingFeedEpisode defaults a missing showTitle to empty string`() {
        val o = JSONObject(
            """{"replay":{"recordingId":"rec-1","audioUrl":"/replays/rec-1.m4a"},"showId":"space-1"}"""
        )
        assertEquals("", FollowingFeedEpisode.fromJson(o).showTitle)
    }

    // IceServer

    @Test
    fun `IceServer parses a full payload`() {
        val ice = IceServer.fromJson(
            JSONObject("""{"urls":["turn:turn.rabble.radio:443"],"username":"u","credential":"c"}""")
        )
        assertEquals(listOf("turn:turn.rabble.radio:443"), ice?.urls)
        assertEquals("u", ice?.username)
        assertEquals("c", ice?.credential)
    }

    @Test
    fun `IceServer parses a single urls string as a one-element list`() {
        val ice = IceServer.fromJson(JSONObject("""{"urls":"stun:stun.rabble.radio:443"}"""))
        assertEquals(listOf("stun:stun.rabble.radio:443"), ice?.urls)
    }

    @Test
    fun `IceServer defaults a missing username to null`() {
        val ice = IceServer.fromJson(JSONObject("""{"urls":["turn:turn.rabble.radio:443"],"credential":"c"}"""))
        assertNull(ice?.username)
    }

    @Test
    fun `IceServer defaults a missing credential to null`() {
        val ice = IceServer.fromJson(JSONObject("""{"urls":["turn:turn.rabble.radio:443"],"username":"u"}"""))
        assertNull(ice?.credential)
    }

    @Test
    fun `IceServer returns null when urls is missing`() {
        assertNull(IceServer.fromJson(JSONObject("""{"username":"u","credential":"c"}""")))
    }

    // JoinResponse

    private val fullJoinResponseJson = """{
        "token":"tok","wsUrl":"wss://live.rabble.radio","role":"speaker","roomName":"room-1",
        "identity":"did:plc:abc","handle":"alice.bsky.social","displayName":"Alice",
        "avatarUrl":"https://example.com/a.png","planBadge":"producer","anonymous":true,
        "iceServers":[{"urls":["turn:turn.rabble.radio:443"],"username":"u","credential":"c"}],
        "endsAt":"2026-12-04T13:15:00.000Z","maxShowMinutes":75,
        "maxStageSize":3,"hostPlan":"free",
        "listenSecondsLeft":120,"listenLimitResetsAt":"2026-12-10T00:00:00.000Z",
        "anonymousSecondsLeft":275
    }"""

    private fun joinResponseJsonWithout(key: String): JSONObject =
        JSONObject(fullJoinResponseJson).apply { remove(key) }

    @Test
    fun `JoinResponse parses a full payload`() {
        val join = JoinResponse.fromJson(JSONObject(fullJoinResponseJson))
        assertEquals("tok", join.token)
        assertEquals("wss://live.rabble.radio", join.wsUrl)
        assertEquals("speaker", join.role)
        assertEquals("room-1", join.roomName)
        assertEquals("did:plc:abc", join.identity)
        assertEquals("alice.bsky.social", join.handle)
        assertEquals("Alice", join.displayName)
        assertEquals("https://example.com/a.png", join.avatarUrl)
        assertEquals(PlanBadge.PRODUCER, join.planBadge)
        assertTrue(join.anonymous)
        assertEquals(1, join.iceServers.size)
        assertEquals("2026-12-04T13:15:00.000Z", join.endsAt)
        assertEquals(75, join.maxShowMinutes)
        assertEquals(3, join.maxStageSize)
        assertEquals("free", join.hostPlan)
        assertEquals(120, join.listenSecondsLeft)
        assertEquals("2026-12-10T00:00:00.000Z", join.listenLimitResetsAt)
        assertEquals(275, join.anonymousSecondsLeft)
    }

    @Test
    fun `JoinResponse defaults a missing role to audience`() {
        assertEquals("audience", JoinResponse.fromJson(joinResponseJsonWithout("role")).role)
    }

    @Test
    fun `JoinResponse defaults a missing roomName to empty string`() {
        assertEquals("", JoinResponse.fromJson(joinResponseJsonWithout("roomName")).roomName)
    }

    @Test
    fun `JoinResponse defaults a missing identity to empty string`() {
        assertEquals("", JoinResponse.fromJson(joinResponseJsonWithout("identity")).identity)
    }

    @Test
    fun `JoinResponse defaults a missing handle to empty string`() {
        assertEquals("", JoinResponse.fromJson(joinResponseJsonWithout("handle")).handle)
    }

    @Test
    fun `JoinResponse defaults a missing displayName to null`() {
        assertNull(JoinResponse.fromJson(joinResponseJsonWithout("displayName")).displayName)
    }

    @Test
    fun `JoinResponse defaults a missing avatarUrl to null`() {
        assertNull(JoinResponse.fromJson(joinResponseJsonWithout("avatarUrl")).avatarUrl)
    }

    @Test
    fun `JoinResponse defaults a missing or unknown planBadge to null`() {
        assertNull(JoinResponse.fromJson(joinResponseJsonWithout("planBadge")).planBadge)
        val unknown = JSONObject(fullJoinResponseJson).put("planBadge", "enterprise")
        assertNull(JoinResponse.fromJson(unknown).planBadge)
    }

    @Test
    fun `JoinResponse defaults a missing anonymous to false`() {
        assertFalse(JoinResponse.fromJson(joinResponseJsonWithout("anonymous")).anonymous)
    }

    @Test
    fun `JoinResponse defaults missing iceServers to an empty list`() {
        assertEquals(emptyList<IceServer>(), JoinResponse.fromJson(joinResponseJsonWithout("iceServers")).iceServers)
    }

    @Test
    fun `JoinResponse defaults a missing endsAt to null`() {
        assertNull(JoinResponse.fromJson(joinResponseJsonWithout("endsAt")).endsAt)
    }

    @Test
    fun `JoinResponse defaults a null endsAt to null`() {
        val json = JSONObject(fullJoinResponseJson).put("endsAt", JSONObject.NULL)
        assertNull(JoinResponse.fromJson(json).endsAt)
    }

    @Test
    fun `JoinResponse defaults a missing maxShowMinutes to null`() {
        assertNull(JoinResponse.fromJson(joinResponseJsonWithout("maxShowMinutes")).maxShowMinutes)
    }

    @Test
    fun `JoinResponse defaults a missing maxStageSize to null`() {
        assertNull(JoinResponse.fromJson(joinResponseJsonWithout("maxStageSize")).maxStageSize)
    }

    @Test
    fun `JoinResponse defaults a null maxStageSize to null`() {
        val json = JSONObject(fullJoinResponseJson).put("maxStageSize", JSONObject.NULL)
        assertNull(JoinResponse.fromJson(json).maxStageSize)
    }

    @Test
    fun `JoinResponse defaults a missing hostPlan to null`() {
        assertNull(JoinResponse.fromJson(joinResponseJsonWithout("hostPlan")).hostPlan)
    }

    @Test
    fun `JoinResponse defaults a missing listenSecondsLeft to null`() {
        assertNull(JoinResponse.fromJson(joinResponseJsonWithout("listenSecondsLeft")).listenSecondsLeft)
    }

    @Test
    fun `JoinResponse defaults a null listenSecondsLeft to null`() {
        val json = JSONObject(fullJoinResponseJson).put("listenSecondsLeft", JSONObject.NULL)
        assertNull(JoinResponse.fromJson(json).listenSecondsLeft)
    }

    @Test
    fun `JoinResponse defaults a missing listenLimitResetsAt to null`() {
        assertNull(JoinResponse.fromJson(joinResponseJsonWithout("listenLimitResetsAt")).listenLimitResetsAt)
    }

    @Test
    fun `JoinResponse parses anonymousSecondsLeft`() {
        assertEquals(275, JoinResponse.fromJson(JSONObject(fullJoinResponseJson)).anonymousSecondsLeft)
    }

    @Test
    fun `JoinResponse defaults a missing anonymousSecondsLeft to null`() {
        assertNull(JoinResponse.fromJson(joinResponseJsonWithout("anonymousSecondsLeft")).anonymousSecondsLeft)
    }

    @Test
    fun `JoinResponse defaults a null anonymousSecondsLeft to null`() {
        val json = JSONObject(fullJoinResponseJson).put("anonymousSecondsLeft", JSONObject.NULL)
        assertNull(JoinResponse.fromJson(json).anonymousSecondsLeft)
    }

    // OnAirResult

    @Test
    fun `OnAirResult parses the space, endsAt and maxShowMinutes`() {
        val result = OnAirResult.fromJson(
            JSONObject(
                """{"ok":true,"space":$fullShowJson,"endsAt":"2026-12-04T13:15:00.000Z","maxShowMinutes":75}"""
            )
        )
        assertEquals("2026-12-04T13:15:00.000Z", result.endsAt)
        assertEquals(75, result.maxShowMinutes)
    }

    @Test
    fun `OnAirResult defaults missing endsAt and maxShowMinutes to null, for action end`() {
        val result = OnAirResult.fromJson(JSONObject("""{"ok":true,"space":$fullShowJson}"""))
        assertNull(result.endsAt)
        assertNull(result.maxShowMinutes)
    }

    // ApiError

    @Test
    fun `ApiError parses a full payload`() {
        val error = ApiError.fromJson(
            JSONObject("""{"error":"weekly_listen_limit","message":"You've used your listening time this week.","resetsAt":"2026-12-10T00:00:00.000Z"}""")
        )
        assertEquals("weekly_listen_limit", error.error)
        assertEquals("You've used your listening time this week.", error.message)
        assertEquals("2026-12-10T00:00:00.000Z", error.resetsAt)
    }

    @Test
    fun `ApiError defaults a missing resetsAt to null`() {
        val error = ApiError.fromJson(JSONObject("""{"error":"not_found","message":"Show not found"}"""))
        assertNull(error.resetsAt)
    }

    @Test
    fun `ApiError defaults a missing error to unknown`() {
        val error = ApiError.fromJson(JSONObject("""{"message":"Show not found"}"""))
        assertEquals("unknown", error.error)
    }

    @Test
    fun `ApiError defaults a missing message to null`() {
        val error = ApiError.fromJson(JSONObject("""{"error":"not_found"}"""))
        assertNull(error.message)
    }

    // StageStatus

    @Test
    fun `StageStatus parses a full payload`() {
        val status = StageStatus.fromJson(
            JSONObject("""{"onAir":true,"onStage":true,"pendingInvite":{"hostDid":"did:plc:host"}}""")
        )
        assertTrue(status.onAir)
        assertTrue(status.onStage)
        assertEquals("did:plc:host", status.pendingInviteFrom)
    }

    @Test
    fun `StageStatus defaults a missing onAir to false`() {
        val status = StageStatus.fromJson(JSONObject("""{"onStage":true}"""))
        assertFalse(status.onAir)
    }

    @Test
    fun `StageStatus defaults a missing onStage to false`() {
        val status = StageStatus.fromJson(JSONObject("""{"onAir":true}"""))
        assertFalse(status.onStage)
    }

    @Test
    fun `StageStatus defaults a missing pendingInvite to null`() {
        val status = StageStatus.fromJson(JSONObject("""{"onAir":true,"onStage":false}"""))
        assertNull(status.pendingInviteFrom)
    }

    // StageActionResponse

    private val fullStageActionResponseJson = """{"token":"tok","wsUrl":"wss://live.rabble.radio","role":"speaker"}"""

    private fun stageActionResponseJsonWithout(key: String): JSONObject =
        JSONObject(fullStageActionResponseJson).apply { remove(key) }

    @Test
    fun `StageActionResponse parses a full payload`() {
        val response = StageActionResponse.fromJson(JSONObject(fullStageActionResponseJson))
        assertEquals("tok", response.token)
        assertEquals("wss://live.rabble.radio", response.wsUrl)
        assertEquals("speaker", response.role)
    }

    @Test
    fun `StageActionResponse defaults a missing token to null`() {
        assertNull(StageActionResponse.fromJson(stageActionResponseJsonWithout("token")).token)
    }

    @Test
    fun `StageActionResponse defaults a missing wsUrl to null`() {
        assertNull(StageActionResponse.fromJson(stageActionResponseJsonWithout("wsUrl")).wsUrl)
    }

    @Test
    fun `StageActionResponse defaults a missing role to null`() {
        assertNull(StageActionResponse.fromJson(stageActionResponseJsonWithout("role")).role)
    }

    // UserSummary

    private val fullUserSummaryJson =
        """{"did":"did:plc:abc","handle":"alice.bsky.social","displayName":"Alice","avatarUrl":"https://example.com/a.png"}"""

    @Test
    fun `UserSummary parses a full payload`() {
        val user = UserSummary.fromJson(JSONObject(fullUserSummaryJson))
        assertEquals("did:plc:abc", user.did)
        assertEquals("alice.bsky.social", user.handle)
        assertEquals("Alice", user.displayName)
        assertEquals("https://example.com/a.png", user.avatarUrl)
    }

    @Test
    fun `UserSummary defaults a missing handle to empty string`() {
        val o = JSONObject(fullUserSummaryJson).apply { remove("handle") }
        assertEquals("", UserSummary.fromJson(o).handle)
    }

    @Test
    fun `UserSummary defaults a missing displayName to null`() {
        val o = JSONObject(fullUserSummaryJson).apply { remove("displayName") }
        assertNull(UserSummary.fromJson(o).displayName)
    }

    @Test
    fun `UserSummary defaults a missing avatarUrl to null`() {
        val o = JSONObject(fullUserSummaryJson).apply { remove("avatarUrl") }
        assertNull(UserSummary.fromJson(o).avatarUrl)
    }

    @Test
    fun `UserSummary parses planBadge, defaulting a missing one to null`() {
        val o = JSONObject(fullUserSummaryJson).apply { put("planBadge", "producer") }
        assertEquals(PlanBadge.PRODUCER, UserSummary.fromJson(o).planBadge)
        assertNull(UserSummary.fromJson(JSONObject(fullUserSummaryJson)).planBadge)
    }

    // AdminOverview / AdminUser / AdminOverviewResponse

    private val fullAdminOverviewJson =
        """{"totalUsers":10,"bannedUsers":1,"totalShows":5,"liveNow":2,"totalSessions":20,"buildId":"abc123"}"""

    @Test
    fun `AdminOverview parses a full payload`() {
        val overview = AdminOverview.fromJson(JSONObject(fullAdminOverviewJson))
        assertEquals(10, overview.totalUsers)
        assertEquals(1, overview.bannedUsers)
        assertEquals(5, overview.totalShows)
        assertEquals(2, overview.liveNow)
        assertEquals(20, overview.totalSessions)
        assertEquals("abc123", overview.buildId)
    }

    @Test
    fun `AdminOverview defaults a missing buildId to null`() {
        val o = JSONObject(fullAdminOverviewJson).apply { remove("buildId") }
        assertNull(AdminOverview.fromJson(o).buildId)
    }

    private val fullAdminUserJson =
        """{"did":"did:plc:a","handle":"alice.bsky.social","displayName":"Alice","createdAt":"2026-11-01T00:00:00.000Z","bannedAt":"2026-11-19T00:00:00.000Z","banReason":"spam","canAct":false}"""

    @Test
    fun `AdminUser parses a full payload`() {
        val user = AdminUser.fromJson(JSONObject(fullAdminUserJson))
        assertEquals("did:plc:a", user.did)
        assertEquals("alice.bsky.social", user.handle)
        assertEquals("Alice", user.displayName)
        assertEquals("2026-11-01T00:00:00.000Z", user.createdAt)
        assertEquals("2026-11-19T00:00:00.000Z", user.bannedAt)
        assertEquals("spam", user.banReason)
        assertEquals(false, user.canAct)
    }

    @Test
    fun `AdminUser defaults a missing canAct to true`() {
        val o = JSONObject(fullAdminUserJson).apply { remove("canAct") }
        assertEquals(true, AdminUser.fromJson(o).canAct)
    }

    @Test
    fun `AdminUser defaults a missing displayName to null`() {
        val o = JSONObject(fullAdminUserJson).apply { remove("displayName") }
        assertNull(AdminUser.fromJson(o).displayName)
    }

    @Test
    fun `AdminUser defaults a missing bannedAt to null`() {
        val o = JSONObject(fullAdminUserJson).apply { remove("bannedAt") }
        assertNull(AdminUser.fromJson(o).bannedAt)
    }

    @Test
    fun `AdminUser defaults a missing banReason to null`() {
        val o = JSONObject(fullAdminUserJson).apply { remove("banReason") }
        assertNull(AdminUser.fromJson(o).banReason)
    }

    @Test
    fun `AdminOverviewResponse parses overview and users`() {
        val json = """{"overview":$fullAdminOverviewJson,"users":[$fullAdminUserJson]}"""
        val response = AdminOverviewResponse.fromJson(JSONObject(json))
        assertEquals(10, response.overview?.totalUsers)
        assertEquals(1, response.users.size)
        assertEquals("did:plc:a", response.users[0].did)
    }

    @Test
    fun `AdminOverviewResponse defaults missing users to an empty list`() {
        val json = """{"overview":$fullAdminOverviewJson}"""
        assertEquals(emptyList<AdminUser>(), AdminOverviewResponse.fromJson(JSONObject(json)).users)
    }

    @Test
    fun `AdminOverviewResponse defaults a null overview to null, for a moderator`() {
        val json = """{"overview":null,"users":[$fullAdminUserJson]}"""
        assertNull(AdminOverviewResponse.fromJson(JSONObject(json)).overview)
    }

    @Test
    fun `AdminOverviewResponse defaults a missing overview to null`() {
        val json = """{"users":[$fullAdminUserJson]}"""
        assertNull(AdminOverviewResponse.fromJson(JSONObject(json)).overview)
    }

    // PlansInfo (issue #484)

    private val fullPlanLimitsJson =
        """{"maxListeners":250,"maxStageSize":6,"maxShowMinutes":120,"maxShowsPerWeek":10,"maxListenSecondsPerWeek":null,"canRecord":true,"hasPodcastFeed":false}"""
    private val fullPlansJson = """
        {
          "plans": [
            {"plan":"free","displayName":"Pirate","priceCents":0,"limits":{"maxListeners":100,"maxStageSize":3,"maxShowMinutes":75,"maxShowsPerWeek":3,"maxListenSecondsPerWeek":14400,"canRecord":false,"hasPodcastFeed":false}},
            {"plan":"plus","displayName":"DJ","priceCents":299,"limits":$fullPlanLimitsJson}
          ],
          "current": {"plan":"plus","source":"subscription","provider":"play"},
          "stripeCustomerId": null,
          "play": {"enabled":true,"accountId":"account-1","productIds":{"plus":"plus_sub","pro":"pro_sub"}}
        }
    """.trimIndent()

    @Test
    fun `PlanLimits parses null as unlimited`() {
        val limits = PlanLimits.fromJson(JSONObject(fullPlanLimitsJson))
        assertEquals(250, limits.maxListeners)
        assertNull(limits.maxListenSecondsPerWeek)
        assertTrue(limits.canRecord)
        assertFalse(limits.hasPodcastFeed)
    }

    @Test
    fun `PlansInfo parses the comparison table, current plan and Play info`() {
        val info = PlansInfo.fromJson(JSONObject(fullPlansJson))
        assertEquals(2, info.plans.size)
        assertEquals("plus", info.plans[1].plan)
        assertEquals("DJ", info.plans[1].displayName)
        assertEquals(299, info.plans[1].priceCents)
        assertEquals(6, info.plans[1].limits.maxStageSize)
        assertEquals("plus", info.current?.plan)
        assertEquals("subscription", info.current?.source)
        assertEquals("play", info.current?.provider)
        assertNull(info.stripeCustomerId)
        assertTrue(info.play.enabled)
        assertEquals("account-1", info.play.accountId)
        assertEquals("plus_sub", info.play.productIdPlus)
        assertEquals("pro_sub", info.play.productIdPro)
    }

    @Test
    fun `PlansInfo defaults a missing current to null (signed out)`() {
        val json = """{"plans":[],"stripeCustomerId":null,"play":{"enabled":false,"accountId":null,"productIds":{"plus":null,"pro":null}}}"""
        val info = PlansInfo.fromJson(JSONObject(json))
        assertNull(info.current)
        assertFalse(info.play.enabled)
        assertNull(info.play.accountId)
    }

    @Test
    fun `PlansInfo defaults a missing play to disabled`() {
        val json = """{"plans":[],"current":null,"stripeCustomerId":null}"""
        val info = PlansInfo.fromJson(JSONObject(json))
        assertFalse(info.play.enabled)
        assertNull(info.play.productIdPlus)
    }

    // Show.fromJson `recordings` — the key carries two shapes (issue #965):
    // PublicRecordingEntry[] from GET /api/spaces/[id] and HostedRecording[]
    // from GET /api/me/shows, told apart by the first element's keys.

    @Test
    fun `Show parses the show-view recordings into recordings`() {
        val json = """
            {"id":"s1","title":"T","host":{"did":"did:example:1","handle":"h"},
             "recordings":[
               {"recordingId":"r2","audioUrl":"/media/2.mp4","startedAt":"2026-12-01T00:00:00Z","published":true},
               {"recordingId":"r1","audioUrl":"/media/1.mp4","startedAt":"2026-11-30T00:00:00Z"}
             ]}
        """.trimIndent()
        val show = Show.fromJson(JSONObject(json))
        assertEquals(2, show.recordings.size)
        assertEquals("r2", show.recordings[0].replay.recordingId)
        assertTrue(show.recordings[0].published)
        assertFalse(show.recordings[1].published)
        assertTrue(show.hostedRecordings.isEmpty())
    }

    @Test
    fun `Show parses the me-shape recordings into hostedRecordings`() {
        val json = """
            {"id":"s1","title":"T","host":{"did":"did:example:1","handle":"h"},
             "recordings":[
               {"id":"rec-1","status":"available","startedAt":"2026-12-01T00:00:00Z","sizeBytes":123,"downloadCount":4}
             ]}
        """.trimIndent()
        val show = Show.fromJson(JSONObject(json))
        assertTrue(show.recordings.isEmpty())
        assertEquals(1, show.hostedRecordings.size)
        assertEquals("rec-1", show.hostedRecordings[0].id)
        assertEquals(4, show.hostedRecordings[0].downloadCount)
    }

    @Test
    fun `Show defaults both recording lists to empty when the key is absent`() {
        val show = Show.fromJson(JSONObject("""{"id":"s1","title":"T","host":{"did":"did:example:1","handle":"h"}}"""))
        assertTrue(show.recordings.isEmpty())
        assertTrue(show.hostedRecordings.isEmpty())
    }
}
