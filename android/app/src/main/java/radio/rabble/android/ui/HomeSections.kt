package radio.rabble.android.ui

import radio.rabble.android.data.Show

/**
 * The three home sections, deduped: For you first, then On air, then
 * Popular/off air, each skipping what an earlier section already took.
 * Mirrors buildHomeSections in src/lib/home.ts.
 */
data class HomeSections(
    val forYou: List<Show>,
    val onAir: List<Show>,
    val popular: List<Show>,
    /** Whether any show is live, even one claimed by For you — for the "On air now" empty state. */
    val anyLive: Boolean,
)

private fun liveScore(s: Show) = s.listenerCount * 3 + s.speakerCount * 5 + s.reactionCount
private fun lifetimeScore(s: Show) = s.totalListeners * 3 + s.likeCount * 4 + s.reactionCount

fun buildHomeSections(shows: List<Show>): HomeSections {
    val forYou = shows
        .filter { it.forYou }
        .sortedWith(compareByDescending<Show> { it.isLive }.thenByDescending { it.listenerCount }.thenBy { it.title })
    val forYouIds = forYou.map { it.id }.toSet()

    val liveShows = shows
        .filter { it.isLive }
        .sortedWith(compareByDescending<Show> { liveScore(it) }.thenBy { it.title })
    val onAir = liveShows.filterNot { forYouIds.contains(it.id) }

    val popular = shows
        .filterNot { it.isLive }
        .filterNot { forYouIds.contains(it.id) }
        .sortedWith(compareByDescending<Show> { lifetimeScore(it) }.thenBy { it.title })

    return HomeSections(forYou, onAir, popular, liveShows.isNotEmpty())
}
