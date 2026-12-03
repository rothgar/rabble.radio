import SwiftUI
import UIKit

/// The "About" entry on My shows: app name, version, and the Ko-fi support link.
struct AboutView: View {
    private static let kofiURL = URL(string: "https://ko-fi.com/jgarr")!

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 8) {
                    Wordmark()
                    Text("Version \(Diagnostics.appVersion)").font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary)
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
}
