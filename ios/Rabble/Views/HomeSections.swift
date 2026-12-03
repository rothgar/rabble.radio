import Foundation

/// The three home sections, deduped: For you first, then On air, then
/// Popular/off air, each skipping what an earlier section already took.
/// Mirrors buildHomeSections in src/lib/home.ts.
struct HomeSections {
    let forYou: [Show]
    let onAir: [Show]
    let popular: [Show]
    /// Whether any show is live, even one claimed by For you — for the "On air now" empty state.
    let anyLive: Bool
}

private func liveScore(_ s: Show) -> Int { s.listenerCount * 3 + s.speakerCount * 5 + s.reactionCount }
private func lifetimeScore(_ s: Show) -> Int { s.totalListeners * 3 + s.likeCount * 4 + s.reactionCount }

func buildHomeSections(_ shows: [Show]) -> HomeSections {
    let forYou = shows.filter(\.forYou).sorted { a, b in
        if a.isLive != b.isLive { return a.isLive }
        if a.listenerCount != b.listenerCount { return a.listenerCount > b.listenerCount }
        return a.title < b.title
    }
    let forYouIds = Set(forYou.map(\.id))

    let liveShows = shows.filter(\.isLive).sorted { a, b in
        let (sa, sb) = (liveScore(a), liveScore(b))
        return sa != sb ? sa > sb : a.title < b.title
    }
    let onAir = liveShows.filter { !forYouIds.contains($0.id) }

    let popular = shows.filter { !$0.isLive && !forYouIds.contains($0.id) }.sorted { a, b in
        let (sa, sb) = (lifetimeScore(a), lifetimeScore(b))
        return sa != sb ? sa > sb : a.title < b.title
    }

    return HomeSections(forYou: forYou, onAir: onAir, popular: popular, anyLive: !liveShows.isEmpty)
}
