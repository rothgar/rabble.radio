import FirebaseCore
import FirebaseMessaging
import UIKit

/// FCM push for reminders and followed hosts (issue #376), under the same
/// `/api/push/device` registration web and Android (#375) use. Firebase
/// stays entirely inert without `GoogleService-Info.plist` in the bundle —
/// every box, contributor checkout and the XCUITest job (`ios-tests`) build
/// without it, only the TestFlight job writes it (docs/DEPLOY.md) — so every
/// entry point here checks `configured` first rather than relying on callers
/// to know whether Firebase is around.
@MainActor
enum Push {
    private static var configured = false
    private static var hasAPNsToken = false

    /// Load Firebase and start listening for FCM token refreshes. Call once, at launch.
    static func start(api: RabbleAPI, session: SessionStore) {
        guard Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist") != nil else { return }
        FirebaseApp.configure()
        configured = true
        PushTokenDelegate.shared.api = api
        PushTokenDelegate.shared.session = session
        Messaging.messaging().delegate = PushTokenDelegate.shared
    }

    /// Point the FCM token delegate at a new api/session pair after a
    /// server switch, so a later token rotation re-registers with the
    /// server the app now talks to.
    static func rebind(api: RabbleAPI, session: SessionStore) {
        PushTokenDelegate.shared.api = api
        PushTokenDelegate.shared.session = session
    }

    /// Ask iOS for a device token; call only after the user has granted
    /// notification permission (`Reminders.requestPermission()`), never at launch.
    static func registerForRemoteNotifications() {
        guard configured else { return }
        UIApplication.shared.registerForRemoteNotifications()
    }

    /// `AppDelegate.application(_:didRegisterForRemoteNotificationsWithDeviceToken:)`.
    static func didRegister(apnsToken: Data, api: RabbleAPI, session: SessionStore) {
        guard configured else { return }
        Messaging.messaging().apnsToken = apnsToken
        hasAPNsToken = true
        sync(api: api, session: session)
    }

    /// POST the current FCM token to the server. A no-op until both an APNs
    /// token and a session exist; called again whenever either lands, and
    /// whenever the FCM token itself rotates (`PushTokenDelegate`).
    static func sync(api: RabbleAPI, session: SessionStore) {
        guard configured, hasAPNsToken, session.hasSession, let token = Messaging.messaging().fcmToken else { return }
        Task {
            do {
                try await api.registerDevice(token: token, platform: "ios", appVersion: Diagnostics.appVersion)
            } catch {
                Diagnostics.event("push_register_failed", error.localizedDescription)
            }
        }
    }

    /// Forget this device's token. Must be awaited before the session cookie
    /// is cleared: `DELETE /api/push/device` is signed-in only. A failure
    /// here (offline, a server error) leaves the token registered to this
    /// account server-side until the next sign-in on this device re-owns it
    /// (`saveDeviceToken`'s upsert-by-token) — logged, not retried, since
    /// logout cannot be held open on a background network call.
    static func unregister(api: RabbleAPI) async {
        guard configured, let token = Messaging.messaging().fcmToken else { return }
        do {
            try await api.unregisterDevice(token: token)
        } catch {
            Diagnostics.event("push_unregister_failed", error.localizedDescription)
        }
    }
}

/// Forwards a refreshed FCM token to the server. Held separately from
/// `Push` because `MessagingDelegate` must be a class instance.
private final class PushTokenDelegate: NSObject, MessagingDelegate {
    static let shared = PushTokenDelegate()
    var api: RabbleAPI?
    var session: SessionStore?

    func messaging(_ messaging: Messaging, didReceiveRegistrationToken fcmToken: String?) {
        guard let api, let session else { return }
        Task { @MainActor in Push.sync(api: api, session: session) }
    }
}
