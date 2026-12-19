import SwiftUI
import UIKit

/// The account screen behind the username in the home top bar. Mirrors /me
/// on the web: profile, start a show, every show the user hosts (each with
/// its shareable landing-page URL and a "new session" action), the shows
/// they joined, and sign out at the bottom.
struct MeView: View {
    @EnvironmentObject private var env: AppEnvironment
    @EnvironmentObject private var nav: Navigator
    @State private var me: Me?
    @State private var shows: MyShows?
    @State private var error: String?
    @State private var startingId: String?
    @State private var startError: String?
    @State private var copiedFeedUrl = false
    @AppStorage(Appearance.storageKey) private var appearance: String = Appearance.system.rawValue

    // Delete controls: one hosted show or one of its recordings,
    // with a confirm step before the delete fires, mirroring the web
    // account page's HostedShowCard.
    @State private var deleteShowTarget: Show?
    @State private var deleteShowBusyId: String?
    @State private var showDeleteErrors: [String: String] = [:]
    @State private var deleteRecordingTarget: HostedRecording?
    @State private var recordingBusyId: String?
    @State private var recordingErrors: [String: String] = [:]

    var body: some View {
        Group {
            if let me, let shows {
                content(me, shows)
            } else if let error {
                ErrorPanel(message: error) { await load() }
            } else {
                Loading()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(RabbleColors.bg.ignoresSafeArea())
        .navigationTitle("My shows")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                FeedbackButton(showId: nil)
                Button("Log out") { logout() }.foregroundStyle(RabbleColors.liveText)
            }
        }
        .task(id: env.sessionVersion) { await load() }
        .onAppear { Diagnostics.screen = "me" }
        .alert(
            "Delete this show?",
            isPresented: Binding(get: { deleteShowTarget != nil }, set: { if !$0 { deleteShowTarget = nil } })
        ) {
            Button("Cancel", role: .cancel) { deleteShowTarget = nil }
            Button("Delete show", role: .destructive) {
                if let show = deleteShowTarget { deleteShow(show) }
                deleteShowTarget = nil
            }
        } message: {
            Text("This removes its recordings, ends it if it's live right now, and can't be undone.")
        }
        .alert(
            "Delete this recording?",
            isPresented: Binding(get: { deleteRecordingTarget != nil }, set: { if !$0 { deleteRecordingTarget = nil } })
        ) {
            Button("Cancel", role: .cancel) { deleteRecordingTarget = nil }
            Button("Delete", role: .destructive) {
                if let recording = deleteRecordingTarget { deleteRecording(recording) }
                deleteRecordingTarget = nil
            }
        } message: {
            Text("This removes it from your podcast feed and can't be undone.")
        }
    }

    /// Host only: delete the whole show, its recordings and S3 objects.
    private func deleteShow(_ show: Show) {
        deleteShowBusyId = show.id
        showDeleteErrors[show.id] = nil
        Task {
            do {
                try await env.api.deleteShow(id: show.id)
                await load()
            } catch {
                showDeleteErrors[show.id] = error.localizedDescription
            }
            deleteShowBusyId = nil
        }
    }

    /// Host only: delete one recording; a published one leaves the podcast feed immediately.
    private func deleteRecording(_ recording: HostedRecording) {
        recordingBusyId = recording.id
        recordingErrors[recording.id] = nil
        Task {
            do {
                try await env.api.deleteRecording(id: recording.id)
                await load()
            } catch {
                recordingErrors[recording.id] = error.localizedDescription
            }
            recordingBusyId = nil
        }
    }

    private func load() async {
        do {
            async let profile = env.api.me()
            async let mine = env.api.myShows()
            guard let p = try await profile else { throw APIError(status: 401, code: "unauthorized", message: String(localized: "Not signed in.")) }
            shows = try await mine
            me = p
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func logout() {
        Task {
            // Forget the device's token before the session cookie clears:
            // the unregister route is signed-in only.
            await Push.unregister(api: env.api)
            env.session.clear()
            env.sessionVersion += 1
            nav.popToRoot()
        }
    }

    /// Reopen `showId` and jump into it.
    private func start(_ showId: String) {
        if startingId != nil { return }
        startingId = showId
        startError = nil
        Task {
            do {
                let show = try await env.api.startShow(showId: showId)
                // replacingTop: the show replaces this screen, so leaving it
                // returns to the screen the Me screen was opened from.
                nav.goToShow(id: show.id, title: show.title, autoJoin: true, replacingTop: true, hostingShow: env.hostingShow)
            } catch {
                startError = error.localizedDescription
            }
            startingId = nil
        }
    }

    private func shareURL(_ show: Show) -> URL {
        if let url = URL(string: show.shareableUrl), !show.shareableUrl.isEmpty { return url }
        return env.api.absolute("/show/\(show.id)")
    }

    /// The show's latest recording date, mirroring the web and Android cards.
    private func lastRecordedText(for show: Show) -> String {
        let latest = show.recordings
            .compactMap { parseISODate($0.startedAt) }
            .max()
        guard let latest else { return String(localized: "Not recorded yet") }
        let f = DateFormatter()
        f.locale = .autoupdatingCurrent
        f.dateStyle = .medium
        f.timeStyle = .none
        return String(localized: "Last recorded \(f.string(from: latest))")
    }

    @ViewBuilder
    private func content(_ me: Me, _ shows: MyShows) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                profileHeader(me)
                SectionLabel(text: Text("SHOWS YOU HOST · \(shows.hosted.count)"))
                if shows.hosted.isEmpty {
                    Text("You haven't hosted a show yet. Start one and it gets its own page you can share.")
                        .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary).card()
                }
                LazyVGrid(columns: showCardGridColumns, alignment: .leading, spacing: 12) {
                    ForEach(shows.hosted) { show in hostedCard(show) }
                }
                SectionLabel(text: Text("SHOWS YOU FOLLOW"))
                followingFeedCard(me)
                if me.episodes.isEmpty {
                    Text("Published episodes from hosts you follow will show up here.")
                        .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary).card()
                } else {
                    LazyVGrid(columns: showCardGridColumns, alignment: .leading, spacing: 12) {
                        ForEach(me.episodes) { episode in
                            ReplayPanel(
                                title: episode.showTitle,
                                subtitle: nil,
                                replay: episode.replay,
                                audioUrl: env.api.absolute(episode.replay.audioUrl)
                            )
                        }
                    }
                }
                SectionLabel(text: Text("SHOWS YOU JOINED · \(shows.joined.count)"))
                if shows.joined.isEmpty {
                    Text("Shows you listen to or speak on will show up here.")
                        .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary).card()
                }
                LazyVGrid(columns: showCardGridColumns, alignment: .leading, spacing: 12) {
                    ForEach(shows.joined) { joined in joinedCard(joined) }
                }
                SectionLabel(text: Text("APPEARANCE"))
                Picker("Appearance", selection: $appearance) {
                    ForEach(Appearance.allCases) { Text($0.label).tag($0.rawValue) }
                }
                .pickerStyle(.segmented)
                .card()
                if me.isAdmin || me.isModerator {
                    Button("Admin") { nav.push(.admin) }
                        .buttonStyle(.bordered)
                        .wideButton()
                }
                Button("Plans") { nav.push(.plans) }
                    .buttonStyle(.bordered)
                    .wideButton()
                Button("About") { nav.push(.about) }
                    .buttonStyle(.bordered)
                    .wideButton()
                Button("Log out") { logout() }
                    .buttonStyle(.bordered)
                    .foregroundStyle(RabbleColors.liveText)
                    .wideButton()
            }
            .frame(maxWidth: contentMaxWidth)
            .padding(16)
            .frame(maxWidth: .infinity)
        }
        .refreshable { await load() }
    }

    private func profileHeader(_ me: Me) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                Avatar(name: me.label, avatarUrl: me.avatarUrl, size: 48, planBadge: me.planBadge)
                VStack(alignment: .leading, spacing: 2) {
                    Text(me.label).font(RabbleFont.style(.headline)).lineLimit(1)
                    Text("@\(me.handle)").font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary).lineLimit(1)
                }
                Spacer(minLength: 8)
                ShareLink(
                    item: env.api.absolute("/hosts/\(me.handle)"),
                    subject: Text(me.label),
                    message: Text("Check out \(me.label) on Rabble Radio.")
                ) {
                    Image(systemName: "square.and.arrow.up")
                }
                .frame(minWidth: 44, minHeight: 44)
                .accessibilityLabel(Text("Share profile"))
            }
            Text("Start a show to open your studio. Sessions land in your default show unless you start one from a different show below.")
                .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary)
            Button("Start a show") { nav.push(.createShow) }
                .buttonStyle(.borderedProminent)
                .wideButton()
            if let startError {
                Text(startError).font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.liveText)
            }
        }
        .card()
    }

    /// The listener's "shows I follow" podcast feed: every published episode
    /// from a host they follow, in one feed, importable into the device's
    /// podcatcher via the share sheet (which lists any installed podcatcher
    /// that registers for the URL) or a copied link. Mirrors
    /// Android's FollowingFeedCard action-for-action: Share, then Copy link
    /// — not a direct `UIApplication.shared.open(url)`, which only opens the
    /// feed's raw XML in Safari with nothing installed to hand it to.
    private func followingFeedCard(_ me: Me) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Hosts you follow").font(RabbleFont.style(.headline))
            Text("Every published episode from a host you follow, in one feed. Keep this link to yourself — anyone who has it can read it.")
                .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary)
            if let url = URL(string: me.followingFeedUrl) {
                HStack(spacing: 8) {
                    ShareLink(
                        item: url,
                        subject: Text("Hosts you follow"),
                        message: Text("Every published episode from a host I follow on Rabble Radio.")
                    ) {
                        Label("Share", systemImage: "square.and.arrow.up")
                    }
                    .buttonStyle(.bordered).wideButton(height: 44)
                    Button {
                        UIPasteboard.general.string = me.followingFeedUrl
                        copiedFeedUrl = true
                    } label: {
                        Label(copiedFeedUrl ? "Copied!" : "Copy link", systemImage: "doc.on.doc")
                    }
                    .buttonStyle(.bordered).wideButton(height: 44)
                }
            }
        }
        .card()
        .task(id: copiedFeedUrl) {
            guard copiedFeedUrl else { return }
            try? await Task.sleep(for: .seconds(2))
            copiedFeedUrl = false
        }
    }

    /// One hosted show: status, lifetime numbers, share link, new session.
    private func hostedCard(_ show: Show) -> some View {
        // Sum the per-episode download counts into a per-show total, shown only
        // once it is non-zero (mirrors the web HostedShowCard, issue #947).
        let downloadTotal = show.recordings.reduce(0) { $0 + $1.downloadCount }
        var stats = "\(show.sessionCount) \(String(localized: show.sessionCount == 1 ? "session" : "sessions")) · \(show.totalListeners) \(String(localized: show.totalListeners == 1 ? "listener" : "listeners")) · \(show.likeCount) \(String(localized: show.likeCount == 1 ? "like" : "likes"))"
        if downloadTotal > 0 {
            stats += " · \(downloadTotal) \(String(localized: downloadTotal == 1 ? "download" : "downloads"))"
        }
        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(show.title).font(RabbleFont.style(.headline)).lineLimit(2)
                    Text(stats)
                        .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary)
                    Text(lastRecordedText(for: show))
                        .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textTertiary)
                }
                Spacer(minLength: 8)
                if show.isLive {
                    LiveBadge()
                } else if show.status == "scheduled" {
                    Pill(text: Text("Scheduled"))
                } else if show.replay != nil {
                    Pill(text: Text("Replay"))
                } else if show.status == "active" {
                    Pill(text: Text("Off air"))
                } else {
                    Pill(text: Text("Ended"))
                }
            }
            if !show.tags.isEmpty {
                FlowLayout(spacing: 6) { ForEach(show.tags, id: \.self) { Pill(text: Text(verbatim: $0)) } }
            }
            HStack {
                Text(show.shareableUrl.isEmpty ? "/show/\(show.id)" : show.shareableUrl)
                    .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.accent).lineLimit(1)
                Spacer()
                ShareLink(item: shareURL(show), subject: Text(show.title), message: Text("\(show.title) on Rabble Radio")) {
                    Image(systemName: "square.and.arrow.up").frame(width: 44, height: 44)
                }
                .accessibilityLabel("Share show link")
            }
            HStack(spacing: 8) {
                if show.isLive {
                    Button("Back to the room") { nav.goToShow(id: show.id, title: show.title, hostingShow: env.hostingShow) }
                        .buttonStyle(.borderedProminent).wideButton(height: 44)
                } else {
                    Button(startingId == show.id ? "Starting…" : "Start a show") { start(show.id) }
                        .buttonStyle(.borderedProminent)
                        .disabled(startingId != nil)
                        .wideButton(height: 44)
                    Button("Show page") { nav.goToShow(id: show.id, title: show.title, hostingShow: env.hostingShow) }
                        .buttonStyle(.bordered).wideButton(height: 44)
                }
            }
            if !show.recordings.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(show.recordings) { recording in recordingRow(recording) }
                }
            }
            VStack(alignment: .leading, spacing: 4) {
                Button(deleteShowBusyId == show.id ? "Working…" : "Delete show", role: .destructive) {
                    deleteShowTarget = show
                }
                .buttonStyle(.bordered)
                .disabled(deleteShowBusyId == show.id)
                .wideButton(height: 44)
                if let message = showDeleteErrors[show.id] {
                    Text(message).font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.liveText)
                }
            }
        }
        .card()
    }

    /// One recording under a hosted show, with its own delete control.
    private func recordingRow(_ recording: HostedRecording) -> some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(recordingMeta(recording)).font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary)
                if let message = recordingErrors[recording.id] {
                    Text(message).font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.liveText)
                }
            }
            Spacer(minLength: 8)
            Button(recordingBusyId == recording.id ? "Working…" : "Delete", role: .destructive) {
                deleteRecordingTarget = recording
            }
            .disabled(recordingBusyId == recording.id)
            .frame(minHeight: 44)
        }
    }

    private func recordingMeta(_ recording: HostedRecording) -> String {
        let parts = [
            recording.startedAt.isEmpty ? nil : formatWhen(recording.startedAt),
            formatRecordingSize(recording.sizeBytes),
        ].compactMap { $0 }
        return parts.isEmpty ? String(localized: "Recording") : parts.joined(separator: " · ")
    }

    private func joinedCard(_ joined: JoinedShow) -> some View {
        HStack(spacing: 12) {
            HostFollowAvatar(host: joined.host, following: joined.hostSubscribed)
            VStack(alignment: .leading, spacing: 2) {
                Text(joined.title).font(RabbleFont.style(.headline)).lineLimit(1)
                Text("@\(joined.host.handle) · \(String(localized: joined.role == "audience" ? "listened" : "on stage"))")
                    .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textTertiary).lineLimit(1)
            }
            Spacer(minLength: 8)
            if joined.isLive { LiveBadge() }
            Button("Open") { nav.goToShow(id: joined.showId, title: joined.title, hostingShow: env.hostingShow) }
                .frame(minHeight: 44)
        }
        .card()
    }
}

/// `1.2 MB` / `840 KB`; nil when the size isn't known yet (still recording).
private func formatRecordingSize(_ bytes: Int64?) -> String? {
    guard let bytes, bytes > 0 else { return nil }
    let mb = Double(bytes) / (1024 * 1024)
    if mb >= 1 { return String(format: "%.1f MB", mb) }
    return "\(Int((Double(bytes) / 1024).rounded())) KB"
}
