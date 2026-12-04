import SwiftUI

/// The landing screen: every visible show (on air first), the "Start a show"
/// call to action for signed-in users, and the stations to browse by topic.
/// Mirrors / on the web.
struct HomeView: View {
    @EnvironmentObject private var env: AppEnvironment
    @StateObject private var nav = Navigator()
    @State private var shows: [Show]?
    @State private var error: String?
    @State private var me: Me?
    @State private var showLogin = false
    @State private var starting = false
    @State private var startError: String?
    @AppStorage(Appearance.storageKey) private var appearance: String = Appearance.system.rawValue

    var body: some View {
        NavigationStack(path: $nav.path) {
            Group {
                if let shows {
                    content(shows)
                } else if let error {
                    ErrorPanel(message: error) { await load() }
                } else {
                    Loading()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(RabbleColors.bg.ignoresSafeArea())
            .navigationTitle("Rabble Radio")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) { Wordmark(compact: true) }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button {
                        nav.push(.search)
                    } label: {
                        Image(systemName: "magnifyingglass")
                    }
                    .accessibilityLabel("Search shows, topics, and hosts")
                    appearanceButton
                    FeedbackButton(showId: nil)
                    if let me {
                        Button {
                            nav.push(.me)
                        } label: {
                            HStack(spacing: 8) {
                                Avatar(name: me.label, avatarUrl: me.avatarUrl, size: 24)
                                Text("@\(me.handle)").lineLimit(1)
                            }
                        }
                    } else {
                        Button("Sign in") { showLogin = true }
                    }
                }
            }
            .navigationDestination(for: Route.self) { route in
                switch route {
                case .station(let tag): StationView(tag: tag)
                case .show(let id, let autoJoin): ShowView(env: env, showId: id, autoJoin: autoJoin)
                case .me: MeView()
                case .admin: AdminView()
                case .about: AboutView()
                case .search: SearchView()
                }
            }
            .sheet(isPresented: $showLogin) {
                LoginView { showLogin = false; env.sessionVersion += 1 }
            }
            .task(id: env.sessionVersion) { await load() }
            .onChange(of: env.pendingShowId) { _, _ in Task { await openPendingShow() } }
        }
        .environmentObject(nav)
        .alert(
            "Leave \(nav.pendingShowSwitch?.hostingTitle ?? "")?",
            isPresented: Binding(get: { nav.pendingShowSwitch != nil }, set: { if !$0 { nav.cancelShowSwitch() } })
        ) {
            Button("Stay", role: .cancel) { nav.cancelShowSwitch() }
            Button("Join") { nav.confirmShowSwitch() }
        } message: {
            if let pending = nav.pendingShowSwitch {
                Text(pending.lastOnStage
                     ? "You're the last one on stage. Joining \(pending.targetTitle) will end this show."
                     : "Joining \(pending.targetTitle) means leaving this show. It stays open, and you can come back from your shows list.")
            }
        }
        .onAppear {
            Diagnostics.screen = "home"
            Task { await openPendingShow() }
        }
    }

    /// A reminder notification was tapped (or a launch argument named a show): jump to it.
    private func openPendingShow() async {
        guard let wanted = env.pendingShowId else { return }
        env.pendingShowId = nil
        let autoJoin = env.pendingAutoJoin
        env.pendingAutoJoin = false
        guard let hostingShow = env.hostingShow, hostingShow.id != wanted else {
            nav.push(.show(id: wanted, autoJoin: autoJoin))
            return
        }
        // Still hosting a different show: fetch its title (not loaded yet
        // here) to name it in the "leave this show?" alert.
        let title = (try? await env.api.show(id: wanted))?.title ?? wanted
        nav.goToShow(id: wanted, title: title, autoJoin: autoJoin, hostingShow: hostingShow)
    }

    private func load() async {
        // Keep the current list on screen while it refreshes (after sign-in,
        // say); only the very first load shows the spinner. Profile and
        // listing are independent requests, so they run together.
        async let profile: Me? = env.session.hasSession ? (try? await env.api.me()) : nil
        do {
            shows = try await env.api.listShows()
            error = nil
        } catch {
            if shows == nil { self.error = error.localizedDescription }
        }
        me = await profile
    }

    private func startShow(_ showId: String? = nil) {
        if starting { return }
        starting = true
        startError = nil
        Task {
            do {
                let show = try await env.api.startShow(showId: showId)
                nav.goToShow(id: show.id, title: show.title, autoJoin: true, hostingShow: env.hostingShow)
            } catch {
                startError = error.localizedDescription
            }
            starting = false
        }
    }

    @ViewBuilder
    private func content(_ shows: [Show]) -> some View {
        let sections = buildHomeSections(shows)
        let forYou = sections.forYou
        let onAir = sections.onAir
        let offAir = sections.popular
        let stations = Station.group(shows)
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                Text("Shows").font(RabbleFont.style(.largeTitle, .bold))
                Text("On-air and upcoming shows.").foregroundStyle(RabbleColors.textSecondary)
                startCard
                if shows.isEmpty {
                    VStack(spacing: 8) {
                        Text("No shows yet.").font(RabbleFont.style(.title3, .semibold))
                        Text(me != nil ? "Start one and invite people to the stage." : "Sign in to start the first one.")
                            .foregroundStyle(RabbleColors.textSecondary)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 32)
                }
                if !forYou.isEmpty {
                    SectionLabel(text: Text("FOR YOU")).padding(.top, 8)
                    Text("Hosts you follow, and shows your follows are in.").font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary)
                    LazyVGrid(columns: showCardGridColumns, alignment: .leading, spacing: 12) {
                        ForEach(forYou) { show in showLink(show) }
                    }
                }
                if !onAir.isEmpty {
                    SectionLabel(text: Text("ON AIR NOW")).padding(.top, 8)
                    LazyVGrid(columns: showCardGridColumns, alignment: .leading, spacing: 12) {
                        ForEach(onAir) { show in showLink(show) }
                    }
                }
                if !offAir.isEmpty {
                    SectionLabel(text: Text(sections.anyLive ? "POPULAR · OFF AIR & UPCOMING" : "POPULAR SHOWS")).padding(.top, 8)
                    LazyVGrid(columns: showCardGridColumns, alignment: .leading, spacing: 12) {
                        ForEach(offAir) { show in showLink(show) }
                    }
                }
                if !stations.isEmpty {
                    SectionLabel(text: Text("STATIONS")).padding(.top, 16)
                    Text("Browse shows by topic.").font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary)
                    FlowLayout(spacing: 8) {
                        ForEach(stations) { station in
                            NavigationLink(value: Route.station(station.tag)) {
                                Pill(text: Text(station.liveCount > 0
                                     ? "\(station.tag) · \(station.shows.count) · on air"
                                     : "\(station.tag) · \(station.shows.count)"))
                                    .frame(minHeight: 44)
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

    private func showLink(_ show: Show) -> some View {
        Button {
            nav.goToShow(id: show.id, title: show.title, hostingShow: env.hostingShow)
        } label: {
            ShowCard(show: show, viewerDid: me?.did)
        }
        .buttonStyle(.plain)
    }

    /// Cycles system -> light -> dark; the same setting lives on the account screen.
    private var appearanceButton: some View {
        let current = Appearance(rawValue: appearance) ?? .system
        return Button {
            appearance = current.next.rawValue
        } label: {
            Image(systemName: current.symbol)
        }
        .accessibilityLabel("Appearance: \(current.label)")
    }

    private var startCard: some View {
        // An ineligible signed-in user (issue #475: at least 100 followers and
        // 20 follows on Bluesky) sees the requirement instead of the form —
        // same copy as web's /stations/new — rather than a form that fails on
        // submit. A missing hostEligibility (older server, stale cache) reads
        // as eligible: the create call re-checks and fails closed on its own.
        VStack(alignment: .leading, spacing: 12) {
            Text("Go live from anywhere").font(RabbleFont.style(.headline))
            if let eligibility = me?.hostEligibility, !eligibility.eligible {
                // A blocking state, not a descriptive caption: same red
                // treatment as this card's own startError below.
                Text(eligibility.ineligibleMessage)
                    .font(RabbleFont.style(.caption))
                    .foregroundStyle(RabbleColors.liveText)
            } else {
                Text(me != nil
                     ? "Open a studio, invite people to the stage, then press On air when you're ready. You can name the show once you're in."
                     : "Sign in to host a show. Listening never needs an account.")
                    .font(RabbleFont.style(.caption))
                    .foregroundStyle(RabbleColors.textSecondary)
                if me != nil {
                    Button {
                        startShow()
                    } label: {
                        // The show exists and the studio is opening: signal-out, once.
                        HStack(spacing: 8) {
                            SignalMark(moment: starting ? .out : .quiet, size: 18, tint: RabbleColors.textOnAccent)
                            Text(starting ? "Starting…" : "Start a show")
                        }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(starting)
                    .wideButton()
                } else {
                    Button("Sign in to start a show") { showLogin = true }
                        .buttonStyle(.bordered)
                        .wideButton()
                }
            }
            if let startError {
                Text(startError).font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.liveText)
            }
        }
        .card()
    }
}
