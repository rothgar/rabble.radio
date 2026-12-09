import SwiftUI
import UserNotifications

@main
struct RabbleApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @StateObject private var env: AppEnvironment
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage(Appearance.storageKey) private var appearance: String = Appearance.system.rawValue

    init() {
        let env = AppEnvironment()
        _env = StateObject(wrappedValue: env)
        AppDelegate.env = env
        Diagnostics.start()
        CrashReporter.install()
        Reminders.register(env: env)
        Push.start(api: env.api, session: env.session)
        Task { @MainActor in
            await CrashReporter.sendPendingReport(env: env)
        }
    }

    var body: some Scene {
        WindowGroup {
            HomeView()
                .environmentObject(env)
                .preferredColorScheme((Appearance(rawValue: appearance) ?? .system).colorScheme)
                .tint(RabbleColors.accent)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                Task {
                    await Reminders.poll(env: env)
                    // Notification permission can already be granted outside
                    // requestPermission() itself — from a previous install, iOS
                    // Settings, or (every installed user) the pre-existing
                    // local-only reminders. registerForRemoteNotifications()
                    // is cheap and idempotent, so check again on every
                    // foreground rather than only at the moment permission is
                    // freshly granted.
                    if await Reminders.canPost() { Push.registerForRemoteNotifications() }
                }
            } else if phase == .background {
                Reminders.schedule()
            }
        }
    }
}

/// Shared services: base URL, session cookies, API client.
@MainActor
final class AppEnvironment: ObservableObject {
    private(set) var baseURL: URL
    private(set) var session: SessionStore
    private(set) var api: RabbleAPI
    /// Bumped after login/logout so views re-check the session.
    @Published var sessionVersion = 0
    /// Show id from a tapped reminder notification; consumed by HomeView.
    @Published var pendingShowId: String?
    var pendingAutoJoin = false
    /// The show this device is connected to as host, if any — kept here
    /// because, unlike `RoomHolder` on Android, each `ShowModel` only knows
    /// its own show. Every place that can open a different show (issue
    /// #440, mirroring `ActiveRoomProvider.join()`'s gate on web and
    /// `RoomHolder.joinShow()` on Android, issue #418) reads this through
    /// `Navigator.goToShow` instead of pushing the route directly. `leave`
    /// actually disconnects it: a pushed show doesn't fire the hosted
    /// show's own `onDisappear` (it stays in the NavigationStack, just no
    /// longer on top), so `Navigator.confirmShowSwitch` calls this instead
    /// of relying on view lifecycle to swap the room.
    @Published var hostingShow: (id: String, title: String, lastOnStage: Bool, leave: () -> Void)?
    /// The room the app is currently in, if any — host or listener. Set by
    /// the active `ShowModel` on connect and overwritten by the next room;
    /// a stale pointer is harmless because `leave()` is a no-op on an idle
    /// room. `switchServer` tears it down so a live room doesn't keep
    /// talking to the server it was joined on (issue #570).
    var activeRoom: (id: String, leave: () -> Void)?

    init() {
        let url = RabbleServer.active
        baseURL = url
        session = SessionStore(baseURL: url)
        api = RabbleAPI(baseURL: url, session: session)
        // Development aid for a headless simulator, where nothing can be
        // tapped: `-showId <id>` opens that show on launch and `-autoJoin`
        // joins it straight away.
        let args = ProcessInfo.processInfo.arguments
        if let i = args.firstIndex(of: "-showId"), i + 1 < args.count {
            pendingShowId = args[i + 1]
            pendingAutoJoin = args.contains("-autoJoin")
        }
    }

    /// Point the app at another server (issue #570). Signs the user out of
    /// the old one first — the push-token unregister is signed-in only, so
    /// it runs before the session clears — then drops everything that
    /// belongs to the old server: its session cookies, and the Live
    /// Activity, so its shows don't keep showing on the other server.
    func switchServer(to url: URL) async {
        // Only the known servers may be pointed at: the session cookie,
        // crash-report secret and App Store transactions would all go
        // wherever this URL points.
        guard RabbleServer.choices.contains(url), url != baseURL else { return }
        await Push.unregister(api: api)
        session.clear()
        // Tear down any live room before repointing: the LiveKit connection
        // is independent of the session cookie and would otherwise keep
        // talking to the old server (issue #570).
        activeRoom?.leave()
        activeRoom = nil
        // A show id queued from a tapped reminder belongs to the old server.
        pendingShowId = nil
        LiveActivityController.shared.end()
        // Drop queued "on air" notifications for the old server's shows.
        let center = UNUserNotificationCenter.current()
        let stale = await center.pendingNotificationRequests()
            .filter { $0.identifier.hasPrefix("reminder-") }
            .map(\.identifier)
        center.removePendingNotificationRequests(withIdentifiers: stale)
        baseURL = url
        session = SessionStore(baseURL: url)
        api = RabbleAPI(baseURL: url, session: session)
        Push.rebind(api: api, session: session)
        RabbleServer.chosen = url
        sessionVersion += 1
    }
}

/// Routes notification taps to the show they are about.
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    nonisolated(unsafe) static var env: AppEnvironment?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        guard let env = AppDelegate.env else { return }
        Push.didRegister(apnsToken: deviceToken, api: env.api, session: env.session)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        Diagnostics.event("push_apns_registration_failed", error.localizedDescription)
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let showId = response.notification.request.content.userInfo[Reminders.showIdKey] as? String
        await MainActor.run { AppDelegate.env?.pendingShowId = showId }
    }

    /// Already covers an FCM-delivered push (issue #376) in every app state:
    /// once it reaches the device as APNs with an alert, UNUserNotificationCenter
    /// treats it exactly like the local reminder notification below, no
    /// Firebase-side foreground handling needed.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound]
    }
}
