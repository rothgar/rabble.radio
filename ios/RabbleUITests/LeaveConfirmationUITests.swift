import XCTest

/// Leaving a joined room always asks first (ShowView.swift's `leaveMessage`
/// alert), whether on stage or in the audience. Joins `demo_space_1` the
/// same way ShowRoomUITests does, then taps the reaction bar's leave
/// control (`accessibilityIdentifier("reaction-bar-leave-button")`).
///
/// Waits on that identifier rather than `show-on-air-badge`: the badge can
/// be true from the show's HTTP metadata alone, before the LiveKit room
/// object is populated, while the reaction bar (and its leave button) only
/// renders once the room has actually connected (#150).
final class LeaveConfirmationUITests: XCTestCase {
    /// One instance, warm-up and real test alike (#432). #365 gave the
    /// warm-up its retry loop and, with it, a fresh `XCUIApplication` per
    /// attempt launched straight after the previous one was `terminate()`d.
    /// The runner then asks a process that is still coming up — or still
    /// being torn down — for its launch progress, which is exactly what
    /// "Failed to get launch progress … Timed out while requesting launch
    /// progress" reports, and it fails the test on the spot: no retry can
    /// recover a launch that never started. #212's original symptom was a
    /// slow launch, this one is a launch that never reports, so retrying the
    /// pass harder could not fix it.
    private let app = XCUIApplication()

    override func setUp() {
        super.setUp()
        app.launchArguments = ["-showId", "demo_space_1", "-autoJoin"]
        // Alphabetically first in the bundle, so this is the first test
        // XCTest runs — it pays the first network round trip to the dev
        // server and to LiveKit that ShowRoomUITests, running after it,
        // doesn't. Pay that cost here, untimed and unasserted, instead of
        // inside the real test's 20s connection budget below (#148).
        // run-ui-tests.sh pays the app's own cold first launch before XCTest
        // even starts (#432); what is left here is the room connection.
        //
        // Each attempt is a real connection attempt, and only the first pays
        // for a cold app launch, so a retry buys another attempt cheaply.
        for attempt in 1...3 {
            launchRoom()
            guard app.buttons["reaction-bar-leave-button"].waitForExistence(timeout: 30) else {
                print("LeaveConfirmationUITests warmup: reaction-bar-leave-button did not appear within 30s (attempt \(attempt)/3)")
                stopRoom()
                continue
            }
            // Leaves cleanly (same flow as the real test) so this warmup's
            // own listener doesn't linger in demo_space_1 for the real test
            // that follows.
            app.buttons["reaction-bar-leave-button"].tap()
            if app.alerts["Leave the show?"].waitForExistence(timeout: 5) {
                app.alerts.buttons["Leave"].tap()
            }
            stopRoom()
            break
        }
    }

    func testLeaveShowsConfirmation() {
        launchRoom()

        XCTAssertTrue(
            app.buttons["reaction-bar-leave-button"].waitForExistence(timeout: 20),
            "expected demo_space_1's LiveKit room to connect (and its reaction bar to appear) before leaving"
        )

        app.buttons["reaction-bar-leave-button"].tap()

        XCTAssertTrue(app.alerts["Leave the show?"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.alerts.buttons["Leave"].exists)
        XCTAssertTrue(app.alerts.buttons["Stay"].exists)
        app.alerts.buttons["Stay"].tap()
    }

    override func tearDown() {
        // This class's own theory applied to its own exit path: XCTest is not
        // known to bring the app down between suites, and RabbleUITests and
        // ShowRoomUITests each launch their own instance after this one. Leave
        // nothing running behind (#432).
        stopRoom()
        super.tearDown()
    }

    /// Terminates first, and waits for that to have actually happened, so
    /// `launch()` only ever starts an app that is properly down. A launch
    /// against a running or half-dead process is the one that never reports
    /// its launch progress (#432).
    private func launchRoom() {
        stopRoom()
        app.launch()
    }

    /// Brings the app down if it is up and waits for the process to be gone.
    /// Returns at once when it was never running, so the first launch pays
    /// nothing for it.
    private func stopRoom() {
        // Guarded rather than unconditional: `terminate()` against an app that
        // was never launched has thrown "The application is not running" in
        // shipped Xcode versions, and the first call here comes from `setUp()`,
        // where a throw would fail every test in the class outright.
        if app.state != .notRunning {
            app.terminate()
        }
        let deadline = Date().addingTimeInterval(30)
        while app.state != .notRunning && Date() < deadline {
            Thread.sleep(forTimeInterval: 0.5)
        }
    }
}
