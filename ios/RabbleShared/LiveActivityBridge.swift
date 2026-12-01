import Foundation

/// Lets the App Intents a Live Activity's buttons run (RabbleActivityIntents,
/// compiled into both the app and RabbleWidgets so the extension can build
/// the buttons) reach the room that is actually connected in the app
/// process, without the widget extension linking LiveKit. ShowModel claims
/// this for its showId once connected and lets go on leave/disconnect.
@MainActor
final class LiveActivityBridge {
    static let shared = LiveActivityBridge()

    var toggleMic: ((String) -> Void)?
    var leave: ((String) -> Void)?

    private init() {}
}
