import SwiftUI
import UIKit

/// The "About" entry on My shows: app name, version, and the Ko-fi support
/// link. Tapping the version row seven times in a row reveals the hidden
/// server switch (issue #570).
struct AboutView: View {
    @EnvironmentObject private var env: AppEnvironment

    /// The hidden server switch (issue #570): seven taps on the version row
    /// in quick succession reveal the server picker. Taps must come within
    /// a couple of seconds of each other, so casual tapping never reveals it.
    @State private var tapCount = 0
    @State private var lastTap: Date?
    @State private var showServerPicker = false

    private static let kofiURL = URL(string: "https://ko-fi.com/jgarr")!

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 8) {
                    Wordmark()
                    versionRow
                    if showServerPicker {
                        serverPicker
                    }
                }
                .card()
                Button("Support Rabble on Ko-fi") { UIApplication.shared.open(Self.kofiURL) }
                    .buttonStyle(.borderedProminent)
                    .wideButton()
            }
            .frame(maxWidth: contentMaxWidth)
            .padding(16)
            .frame(maxWidth: .infinity)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(RabbleColors.bg.ignoresSafeArea())
        .navigationTitle("About")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { Diagnostics.screen = "about" }
    }

    /// The version row, tappable to reveal the hidden server switch. When
    /// the app isn't pointed at rabble.radio, the active server shows next
    /// to the version, so a screenshot or bug report says which server it
    /// came from.
    private var versionRow: some View {
        HStack(spacing: 8) {
            Text("Version \(Diagnostics.appVersion)")
            if env.baseURL != RabbleServer.radio {
                Text(RabbleServer.host(of: env.baseURL))
                    .foregroundStyle(RabbleColors.accent)
            }
        }
        .font(RabbleFont.style(.caption))
        .foregroundStyle(RabbleColors.textSecondary)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .onTapGesture { registerTap() }
        .accessibilityElement()
        .accessibilityLabel(versionAccessibilityLabel)
        .accessibilityAddTraits(.isButton)
    }

    private var versionAccessibilityLabel: String {
        env.baseURL == RabbleServer.radio
            ? "Version \(Diagnostics.appVersion)"
            : "Version \(Diagnostics.appVersion), server \(RabbleServer.host(of: env.baseURL))"
    }

    private var serverPicker: some View {
        Picker("Server", selection: serverSelection) {
            ForEach(RabbleServer.choices, id: \.self) { url in
                Text(RabbleServer.host(of: url)).tag(url)
            }
        }
        .pickerStyle(.segmented)
    }

    private var serverSelection: Binding<URL> {
        Binding(
            get: { env.baseURL },
            set: { new in
                guard new != env.baseURL else { return }
                Task { await env.switchServer(to: new) }
            }
        )
    }

    private func registerTap() {
        let now = Date()
        if let last = lastTap, now.timeIntervalSince(last) > 2 {
            tapCount = 0
        }
        tapCount += 1
        lastTap = now
        if tapCount >= 7 {
            showServerPicker = true
            tapCount = 0
        }
    }
}
