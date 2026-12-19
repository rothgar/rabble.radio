import SwiftUI

enum Route: Hashable {
    case station(String)
    case show(id: String, autoJoin: Bool)
    case host(did: String)
    case me
    case admin
    case about
    case search
    case createShow
    case plans
}

/// The navigation stack's path, shared so pushed screens can push further
/// (Start a show lands in the room) or pop to the root (log out).
@MainActor
final class Navigator: ObservableObject {
    @Published var path = NavigationPath()
    /// Set by `goToShow` when it is asked for a different show while
    /// hosting one, awaiting the host's answer to the "leave this show?"
    /// alert (mirroring `ActiveRoomProvider.join()`'s gate on web and
    /// `RoomHolder.joinShow()` on Android).
    @Published var pendingShowSwitch: (hostingTitle: String, lastOnStage: Bool, targetId: String, targetTitle: String, autoJoin: Bool, replacingTop: Bool, leaveHosting: () -> Void)?

    func push(_ route: Route) { path.append(route) }

    func pop() {
        if !path.isEmpty { path.removeLast() }
    }

    func popToRoot() { path = NavigationPath() }

    /// Every entry point that can open a show (a card, "Start a show",
    /// "Back to the room", a tapped reminder notification) calls this
    /// instead of `push(.show(...))` directly, so a host connected to a
    /// different show is asked before it's swapped out silently.
    ///
    /// With `replacingTop`, the current top view is popped first, so the
    /// show replaces the screen that started it and leaving the show
    /// returns to the screen below it.
    func goToShow(id: String, title: String, autoJoin: Bool = false, replacingTop: Bool = false, hostingShow: (id: String, title: String, lastOnStage: Bool, leave: () -> Void)?) {
        if let hostingShow, hostingShow.id != id {
            pendingShowSwitch = (hostingShow.title, hostingShow.lastOnStage, id, title, autoJoin, replacingTop, hostingShow.leave)
            return
        }
        pushShow(id: id, autoJoin: autoJoin, replacingTop: replacingTop)
    }

    /// "Join": disconnect the show in `pendingShowSwitch` (a pushed show
    /// doesn't fire its own `onDisappear`, so nothing else would) and swap in.
    func confirmShowSwitch() {
        guard let pending = pendingShowSwitch else { return }
        pendingShowSwitch = nil
        pending.leaveHosting()
        pushShow(id: pending.targetId, autoJoin: pending.autoJoin, replacingTop: pending.replacingTop)
    }

    private func pushShow(id: String, autoJoin: Bool, replacingTop: Bool) {
        if replacingTop { path.removeLast() }
        path.append(Route.show(id: id, autoJoin: autoJoin))
    }

    /// "Stay": the attempted join never happened.
    func cancelShowSwitch() {
        pendingShowSwitch = nil
    }
}
