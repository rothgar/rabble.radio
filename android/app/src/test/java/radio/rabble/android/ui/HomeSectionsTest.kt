package radio.rabble.android.ui

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import radio.rabble.android.data.Show

/**
 * buildHomeSections: the three home sections (HomeScreen.kt's HomeContent),
 * deduped against each other.
 */
class HomeSectionsTest {

    private fun show(
        id: String,
        isLive: Boolean = false,
        hostFollowed: Boolean = false,
        followedInRoom: Boolean = false,
        listenerCount: Int = 0,
        speakerCount: Int = 0,
        reactionCount: Int = 0,
        likeCount: Int = 0,
        sessionCount: Int = 0,
        totalListeners: Int = 0,
    ): Show {
        val o = JSONObject()
            .put("id", id)
            .put("title", id)
            .put("isLive", isLive)
            .put("host", JSONObject().put("did", "did:h").put("handle", "h"))
            .put("hostFollowed", hostFollowed)
            .put("listenerCount", listenerCount)
            .put("speakerCount", speakerCount)
            .put("reactionCount", reactionCount)
            .put("likeCount", likeCount)
            .put("sessionCount", sessionCount)
            .put("totalListeners", totalListeners)
        if (followedInRoom) {
            o.put(
                "followedInRoom",
                JSONArray().put(JSONObject().put("did", "did:f").put("handle", "f")),
            )
        }
        return Show.fromJson(o)
    }

    private val fixture = listOf(
        // Off air and by a followed host: a For you candidate and an off-air candidate.
        show(id = "replay-of-followed", hostFollowed = true, totalListeners = 50),
        // Live and someone the viewer follows is in the room: For you and On air.
        show(id = "live-of-followed", isLive = true, followedInRoom = true, listenerCount = 4),
        show(id = "plain-replay", totalListeners = 10),
    )

    @Test
    fun `a show never appears in two home sections`() {
        val sections = buildHomeSections(fixture)
        val ids = (sections.forYou + sections.onAir + sections.popular).map { it.id }
        assertEquals(
            "sections overlap, a show renders twice: " + ids.groupingBy { it }.eachCount().filterValues { it > 1 },
            fixture.map { it.id }.sorted(),
            ids.sorted(),
        )
        // For you claims both doubles, so Popular keeps only what no earlier section took.
        assertEquals(listOf("plain-replay"), sections.popular.map { it.id })
    }

    @Test
    fun `the popular section label reads whether any show is live`() {
        // HomeScreen.kt picks home_section_popular over home_section_popular_mixed
        // off sections.anyLive. Once the sections dedupe, a live show the viewer
        // follows can leave onAir empty while a show is still on air, so the label
        // must follow the live set, not the deduped onAir section.
        val sections = buildHomeSections(fixture)
        assertTrue(sections.forYou.isNotEmpty() && sections.popular.isNotEmpty())
        assertEquals(
            "the label must follow the live set, not the on air section",
            fixture.any { it.isLive },
            sections.anyLive,
        )
    }
}
