import ActivityKit
import Foundation

/// Room state shown in the Lock Screen and Dynamic Island while the app is
/// backgrounded (issue #285). Mirrors the slice of ShowModel/ConnectedRoom
/// that fits a Live Activity; the app starts, updates and ends it as the
/// room's state changes.
struct RabbleActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var title: String
        var speakerName: String
        var speakerAvatarURL: String?
        var onAir: Bool
        var listening: Int
        /// The local participant is on stage, so a mic control applies to them.
        var onStage: Bool
        var micOn: Bool
    }

    let showId: String
}
