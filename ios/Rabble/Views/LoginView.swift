import SwiftUI
import UIKit
import WebKit

/// Runs the web app's Bluesky OAuth flow in a WKWebView. When the callback
/// lands back on the app origin with a session cookie, the cookie is synced
/// into HTTPCookieStorage and the sheet closes.
struct LoginView: View {
    @EnvironmentObject private var env: AppEnvironment
    let onDone: () -> Void

    var body: some View {
        NavigationStack {
            LoginWebView(baseURL: env.baseURL, session: env.session, api: env.api, onDone: onDone)
                .ignoresSafeArea(edges: .bottom)
                .navigationTitle("Sign in with Bluesky")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) { Button("Close") { onDone() } }
                }
        }
        .onAppear { Diagnostics.screen = "login" }
    }
}

struct LoginWebView: UIViewRepresentable {
    let baseURL: URL
    let session: SessionStore
    let api: RabbleAPI
    let onDone: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let view = WKWebView(frame: .zero)
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        view.load(URLRequest(url: baseURL.appending(path: "/login")))
        return view
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        let parent: LoginWebView
        private var done = false
        init(_ parent: LoginWebView) { self.parent = parent }

        /// The callback's redirect has set the cookie: leave without rendering the landing page.
        private func finishIfSignedIn(_ webView: WKWebView) {
            guard !done, let url = webView.url, let host = parent.baseURL.host, url.host == host else { return }
            let path = url.path
            guard !path.hasPrefix("/login"), !path.hasPrefix("/api/auth/") else { return }
            Task { @MainActor in
                await parent.session.sync(from: webView.configuration.websiteDataStore.httpCookieStore)
                if !done, parent.session.hasSession {
                    done = true
                    Push.sync(api: parent.api, session: parent.session)
                    parent.onDone()
                }
            }
        }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            finishIfSignedIn(webView)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            finishIfSignedIn(webView)
        }

        /// The login page's "create an account" links are target="_blank". With no
        /// uiDelegate installed, WKWebView drops that window-open request silently;
        /// opening the URL in the system browser instead leaves the OAuth flow intact.
        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            if let url = navigationAction.request.url {
                UIApplication.shared.open(url)
            }
            return nil
        }
    }
}
