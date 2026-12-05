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
    /// alert (issue #440, mirroring `ActiveRoomProvider.join()`'s gate on
    /// web and `RoomHolder.joinShow()` on Android, issue #418).
    @Published var pendingShowSwitch: (hostingTitle: String, lastOnStage: Bool, targetId: String, targetTitle: String, autoJoin: Bool, leaveHosting: () -> Void)?

    func push(_ route: Route) { path.append(route) }

    func pop() {
        if !path.isEmpty { path.removeLast() }
    }

    func popToRoot() { path = NavigationPath() }

    /// Every entry point that can open a show (a card, "Start a show",
    /// "Back to the room", a tapped reminder notification) calls this
    /// instead of `push(.show(...))` directly, so a host connected to a
    /// different show is asked before it's swapped out silently.
    func goToShow(id: String, title: String, autoJoin: Bool = false, hostingShow: (id: String, title: String, lastOnStage: Bool, leave: () -> Void)?) {
        if let hostingShow, hostingShow.id != id {
            pendingShowSwitch = (hostingShow.title, hostingShow.lastOnStage, id, title, autoJoin, hostingShow.leave)
            return
        }
        push(.show(id: id, autoJoin: autoJoin))
    }

    /// "Join": disconnect the show in `pendingShowSwitch` (a pushed show
    /// doesn't fire its own `onDisappear`, so nothing else would) and swap in.
    func confirmShowSwitch() {
        guard let pending = pendingShowSwitch else { return }
        pendingShowSwitch = nil
        pending.leaveHosting()
        push(.show(id: pending.targetId, autoJoin: pending.autoJoin))
    }

    /// "Stay": the attempted join never happened.
    func cancelShowSwitch() {
        pendingShowSwitch = nil
    }
}
