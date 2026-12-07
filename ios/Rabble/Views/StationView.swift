import SwiftUI

struct StationView: View {
    @EnvironmentObject private var env: AppEnvironment
    @EnvironmentObject private var nav: Navigator
    let tag: String
    @State private var shows: [Show]?
    @State private var error: String?
    @State private var me: Me?

    var body: some View {
        Group {
            if let shows {
                if shows.isEmpty {
                    VStack(spacing: 8) {
                        Text("No shows in this station yet.").font(RabbleFont.style(.title3, .semibold))
                        Text("When a host tags a show with \(tag), it will appear here.")
                            .foregroundStyle(RabbleColors.textSecondary)
                            .multilineTextAlignment(.center)
                    }
                    .padding(24)
                } else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 12) {
                            HStack {
                                Text("\(shows.count) shows").foregroundStyle(RabbleColors.textSecondary)
                                Spacer()
                                Pill(
                                    text: Text("\(shows.reduce(0) { $0 + $1.listenerCount }) listening"),
                                    color: RabbleColors.liveText,
                                    background: RabbleColors.live.opacity(0.15)
                                )
                            }
                            LazyVGrid(columns: showCardGridColumns, alignment: .leading, spacing: 12) {
                                ForEach(shows) { show in
                                    Button {
                                        nav.goToShow(id: show.id, title: show.title, hostingShow: env.hostingShow)
                                    } label: {
                                        ShowCard(show: show, viewerDid: me?.did, onOpenHost: { nav.push(.host(did: $0)) })
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                        }
                        .frame(maxWidth: contentMaxWidth)
                        .padding(16)
                        .frame(maxWidth: .infinity)
                    }
                    .refreshable { await load() }
                }
            } else if let error {
                ErrorPanel(message: error) { await load() }
            } else {
                Loading()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(RabbleColors.bg.ignoresSafeArea())
        .navigationTitle(tag)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { FeedbackButton(showId: nil) } }
        .task { await load() }
        .onAppear { Diagnostics.screen = "station/\(tag)" }
    }

    private func load() async {
        async let profile: Me? = env.session.hasSession ? (try? await env.api.me()) : nil
        do {
            shows = try await env.api.shows(forStation: tag)
            error = nil
        } catch {
            if shows == nil { self.error = error.localizedDescription }
        }
        me = await profile
    }
}
