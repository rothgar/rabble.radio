import ActivityKit
import Foundation

/// Starts, updates and ends the Dynamic Island / Lock Screen Live Activity
/// for the room ShowModel is connected to (issue #285). One activity at a
/// time: a new show's `start` ends whatever the previous one left running.
@MainActor
final class LiveActivityController {
    static let shared = LiveActivityController()

    private var activity: Activity<RabbleActivityAttributes>?
    private var showId: String?

    private init() {}

    func start(showId: String, content: RabbleActivityAttributes.ContentState) {
        if self.showId == showId, activity != nil {
            update(content: content)
            return
        }
        end()
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        do {
            activity = try Activity.request(
                attributes: RabbleActivityAttributes(showId: showId),
                content: .init(state: content, staleDate: nil)
            )
            self.showId = showId
        } catch {
            Diagnostics.event("live_activity_failed", error.localizedDescription)
        }
    }

    func update(content: RabbleActivityAttributes.ContentState) {
        guard let activity else { return }
        Task { await activity.update(.init(state: content, staleDate: nil)) }
    }

    func end() {
        guard let activity else { return }
        self.activity = nil
        showId = nil
        Task { await activity.end(nil, dismissalPolicy: .immediate) }
    }
}
