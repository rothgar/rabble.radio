import SwiftUI
import UIKit

/// A host's own public page (mirroring the web's
/// `/hosts/<handle>`): avatar, display name, handle, a follow button,
/// their live show, upcoming scheduled shows, past shows with a replay,
/// published podcast episodes and the stations they've hosted in. Reached
/// from a host's name/avatar on a show card or the show screen's host row,
/// keyed by DID since the app already knows it from the show it came from.
struct HostView: View {
    @EnvironmentObject private var env: AppEnvironment
    @EnvironmentObject private var nav: Navigator
    let hostDid: String
    @State private var page: HostPage?
    @State private var error: String?
    @State private var following = false
    @State private var followBusy = false
    @State private var viewerDid: String?

    var body: some View {
        Group {
            if let page {
                content(page)
            } else if let error {
                ErrorPanel(message: error) { await load() }
            } else {
                Loading()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(RabbleColors.bg.ignoresSafeArea())
        .navigationTitle(page?.host.label ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { FeedbackButton(showId: nil) } }
        .task { await load() }
        .onAppear { Diagnostics.screen = "host/\(hostDid)" }
    }

    private func load() async {
        async let viewer: Me? = env.session.hasSession ? (try? await env.api.me()) : nil
        do {
            let p = try await env.api.hostPage(hostDid: hostDid)
            page = p
            following = p.following
            error = nil
        } catch {
            if page == nil { self.error = error.localizedDescription }
        }
        viewerDid = await viewer?.did
    }

    private func toggleFollow() {
        if followBusy { return }
        followBusy = true
        let next = !following
        Task {
            do {
                following = try await env.api.followHost(hostDid: hostDid, on: next)
                if following {
                    if !(await Reminders.canPost()) { _ = await Reminders.requestPermission() }
                    Reminders.schedule()
                }
            } catch {
                Diagnostics.event("host_follow_failed", error.localizedDescription)
            }
            followBusy = false
        }
    }

    @ViewBuilder
    private func content(_ page: HostPage) -> some View {
        let live = page.shows.filter { $0.isLive }
        let upcoming = page.shows.filter { !$0.isLive && $0.status == "scheduled" }.sorted { ($0.scheduledAt ?? "") < ($1.scheduledAt ?? "") }
        let past = page.shows.filter { !$0.isLive && $0.status != "scheduled" }.sorted { ($0.lastLiveAt ?? $0.updatedAt) > ($1.lastLiveAt ?? $1.updatedAt) }
        let hasContent = !live.isEmpty || !upcoming.isEmpty || !past.isEmpty || !page.podcastShows.isEmpty || !page.stationTags.isEmpty

        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                profileHeader(page)
                if !hasContent {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("No public shows yet.").font(RabbleFont.style(.title3, .semibold))
                        Text("Once they host a public show, it'll show up here.").font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary)
                    }
                    .card()
                }
                if !live.isEmpty {
                    SectionLabel(text: Text("Live now"))
                    showGrid(live)
                }
                if !upcoming.isEmpty {
                    SectionLabel(text: Text("Upcoming"))
                    showGrid(upcoming)
                }
                if !past.isEmpty {
                    SectionLabel(text: Text("Past shows"))
                    showGrid(past)
                }
                if !page.podcastShows.isEmpty {
                    HStack {
                        SectionLabel(text: Text("Podcasts"))
                        Spacer()
                        if let feedUrlString = page.feedUrl, let feedUrl = URL(string: feedUrlString) {
                            ShareLink(item: feedUrl, subject: Text("Podcast feed")) {
                                Text("Podcast feed").font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.accent2Dark)
                            }
                        }
                    }
                    ForEach(page.podcastShows) { show in
                        podcastCard(show)
                    }
                }
                if !page.stationTags.isEmpty {
                    SectionLabel(text: Text("Stations"))
                    FlowLayout(spacing: 6) {
                        ForEach(page.stationTags, id: \.self) { tag in
                            NavigationLink(value: Route.station(tag)) {
                                Pill(text: Text(verbatim: tag)).frame(minHeight: 44)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
            .frame(maxWidth: contentMaxWidth)
            .padding(16)
            .frame(maxWidth: .infinity)
        }
        .refreshable { await load() }
    }

    private func showGrid(_ shows: [Show]) -> some View {
        LazyVGrid(columns: showCardGridColumns, alignment: .leading, spacing: 12) {
            ForEach(shows) { show in
                Button {
                    nav.goToShow(id: show.id, title: show.title, hostingShow: env.hostingShow)
                } label: {
                    ShowCard(show: show, viewerDid: viewerDid)
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func profileHeader(_ page: HostPage) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                if page.isSelf {
                    Avatar(name: page.host.label, avatarUrl: page.host.avatarUrl, size: 56, planBadge: page.host.planBadge)
                } else {
                    HostAvatarButton(
                        host: publicHost(page.host),
                        signedIn: env.session.hasSession,
                        following: following,
                        busy: followBusy,
                        onToggle: toggleFollow,
                        size: 56
                    )
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(page.host.label).font(RabbleFont.style(.title2, .bold)).lineLimit(1)
                    Text("@\(page.host.handle)").font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary).lineLimit(1)
                }
            }
            if !page.isSelf, env.session.hasSession {
                Button {
                    toggleFollow()
                } label: {
                    Label(
                        followBusy ? "Saving…" : (following ? "Following \(page.host.label)" : "Follow \(page.host.label)"),
                        systemImage: following ? "bell.fill" : "bell"
                    )
                }
                .buttonStyle(.bordered)
                .wideButton(height: 44)
                .disabled(followBusy)
            }
        }
        .card()
    }

    /// One of the host's shows as a podcast card: cover art, title, a
    /// two-line-clamped description and "N episodes · <latest date>". Opens
    /// the show's own feed page in a browser when it has one, otherwise the
    /// show screen — mirroring the web host page's per-show cards.
    private func podcastCard(_ show: HostShowPodcast) -> some View {
        Button {
            // Only hand a server-provided URL to the OS if it's an https URL;
            // anything else falls back to opening the show in-app.
            if let pageUrl = show.pageUrl, let url = URL(string: pageUrl), url.scheme == "https" {
                UIApplication.shared.open(url)
            } else {
                nav.goToShow(id: show.spaceId, title: show.title, hostingShow: env.hostingShow)
            }
        } label: {
            HStack(spacing: 12) {
                podcastCover(artUrl: show.artUrl)
                VStack(alignment: .leading, spacing: 3) {
                    Text(show.title)
                        .font(RabbleFont.style(.headline))
                        .foregroundStyle(RabbleColors.text)
                        .lineLimit(1)
                    Text(show.description)
                        .font(RabbleFont.style(.caption))
                        .foregroundStyle(RabbleColors.textSecondary)
                        .lineLimit(2, reservesSpace: true)
                    Text("\(show.episodeCount) \(String(localized: show.episodeCount == 1 ? "episode" : "episodes")) · \(formatWhen(show.latestAt))")
                        .font(RabbleFont.style(.caption2))
                        .foregroundStyle(RabbleColors.textTertiary)
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .card()
        }
        .buttonStyle(.plain)
    }

    /// The card's cover art: the show's resolved podcast art over a muted
    /// placeholder, which shows while it loads or when it has none.
    private func podcastCover(artUrl: String) -> some View {
        ZStack {
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(RabbleColors.surfaceRaised)
            if !artUrl.isEmpty, let url = URL(string: artUrl) {
                AsyncImage(url: url) { phase in
                    if let image = phase.image {
                        image.resizable().scaledToFill()
                    }
                }
            }
        }
        .frame(width: 64, height: 64)
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    /// [HostPage]'s profile carries a field [PublicHost] doesn't (isSupporter)
    /// and is missing isSystem — never true for a page with its own URL.
    private func publicHost(_ host: HostProfile) -> PublicHost {
        PublicHost(did: host.did, handle: host.handle, displayName: host.displayName, avatarUrl: host.avatarUrl, isSystem: false, planBadge: host.planBadge)
    }
}
