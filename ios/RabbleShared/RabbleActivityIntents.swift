import AppIntents

/// Plain (non-LiveActivityIntent) App Intents run in the app's own process,
/// launching it in the background if needed, rather than the widget
/// extension's — the room it's acting on is already alive there because of
/// the `audio` background mode. `showId` guards against a stale Dynamic
/// Island still on screen for a show the app has since left.

struct ToggleMicIntent: AppIntent {
    static var title: LocalizedStringResource = "Toggle Microphone"
    static var description = IntentDescription("Mute or unmute your microphone.")

    @Parameter(title: "Show")
    var showId: String

    init() { self.showId = "" }
    init(showId: String) { self.showId = showId }

    func perform() async throws -> some IntentResult {
        await MainActor.run { LiveActivityBridge.shared.toggleMic?(showId) }
        return .result()
    }
}

struct LeaveShowIntent: AppIntent {
    static var title: LocalizedStringResource = "Leave Show"
    static var description = IntentDescription("Leave the room.")

    @Parameter(title: "Show")
    var showId: String

    init() { self.showId = "" }
    init(showId: String) { self.showId = showId }

    func perform() async throws -> some IntentResult {
        await MainActor.run { LiveActivityBridge.shared.leave?(showId) }
        return .result()
    }
}
