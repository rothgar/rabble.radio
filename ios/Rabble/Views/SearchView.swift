import SwiftUI

/// Free-text search over shows, topics and hosts, pushed from the home
/// screen's search button. Mirrors SearchBox on the web: a debounced query
/// against GET /api/search, rendered as the same ShowCard rows home uses.
struct SearchView: View {
    @EnvironmentObject private var env: AppEnvironment
    @EnvironmentObject private var nav: Navigator
    @State private var query = ""
    @State private var shows: [Show]?
    @State private var loading = false
    @State private var error: String?
    @State private var searchTask: Task<Void, Never>?
    @State private var me: Me?

    var body: some View {
        VStack(spacing: 0) {
            searchField
            results
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(RabbleColors.bg.ignoresSafeArea())
        .navigationTitle("Search")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { Diagnostics.screen = "search" }
        .onDisappear { searchTask?.cancel() }
        .task {
            guard env.session.hasSession else { return }
            me = try? await env.api.me()
        }
    }

    private var trimmedQuery: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var searchField: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(RabbleColors.textTertiary).accessibilityHidden(true)
            TextField("Search shows, topics, hosts…", text: $query)
                .textFieldStyle(.plain)
                .autocorrectionDisabled()
                .onChange(of: query) { _, newValue in debounce(newValue) }
            if !query.isEmpty {
                Button {
                    query = ""
                    shows = nil
                    error = nil
                    searchTask?.cancel()
                } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(RabbleColors.textTertiary)
                }
                .accessibilityLabel("Clear search")
                .frame(minWidth: 44, minHeight: 44)
            }
        }
        .padding(.horizontal, 12)
        .frame(minHeight: 44)
        .background(RabbleColors.surface)
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(RabbleColors.border, lineWidth: 1.5))
        .padding(16)
    }

    @ViewBuilder
    private var results: some View {
        if let error {
            ErrorPanel(message: error) { await search(trimmedQuery) }
        } else if trimmedQuery.isEmpty {
            Spacer()
        } else if loading && shows == nil {
            Text("Searching…")
                .foregroundStyle(RabbleColors.textSecondary)
                .padding(24)
                .frame(maxWidth: .infinity)
            Spacer()
        } else if let shows, shows.isEmpty {
            Text("No shows, topics, or hosts match \u{201C}\(trimmedQuery)\u{201D}.")
                .foregroundStyle(RabbleColors.textSecondary)
                .multilineTextAlignment(.center)
                .padding(24)
                .frame(maxWidth: .infinity)
            Spacer()
        } else if let shows {
            ScrollView {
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
                .frame(maxWidth: contentMaxWidth)
                .padding(16)
                .frame(maxWidth: .infinity)
            }
        }
    }

    private func debounce(_ value: String) {
        searchTask?.cancel()
        let q = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else {
            shows = nil
            error = nil
            loading = false
            return
        }
        loading = true
        searchTask = Task {
            try? await Task.sleep(nanoseconds: 250_000_000)
            if Task.isCancelled { return }
            await search(q)
        }
    }

    private func search(_ q: String) async {
        do {
            let results = try await env.api.search(query: q)
            if Task.isCancelled { return }
            shows = results
            error = nil
        } catch {
            if !Task.isCancelled { self.error = error.localizedDescription }
        }
        if !Task.isCancelled { loading = false }
    }
}
