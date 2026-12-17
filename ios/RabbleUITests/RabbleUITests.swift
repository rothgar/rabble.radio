import XCTest

/// Smoke coverage against a server seeded with demo data (`node
/// scripts/seed-demo.mjs --local`; see ios/README.md's "UI tests"), proving
/// the headless UI test plumbing (Mac mini and `macos-latest` runner alike)
/// is wired end to end: the app launches and reaches the home screen.
///
/// The section headers only appear once the home screen's show list has
/// loaded from the server, so a slow first load (cold app start plus the
/// first API round-trip on a loaded CI runner) can push the first paint past
/// a single wait. Relaunch a bounded number of times before giving up so one
/// slow render doesn't fail an unrelated PR's CI.
final class RabbleUITests: XCTestCase {
    func testHomeShowsSections() {
        let app = XCUIApplication()

        for _ in 0..<3 {
            app.launch()
            if app.staticTexts["Shows"].waitForExistence(timeout: 15) {
                XCTAssertTrue(app.staticTexts["ON AIR NOW"].waitForExistence(timeout: 15))
                // FOR YOU only renders for a signed-in viewer who follows a
                // host or room (Models.swift's `forYou`); this run is
                // anonymous — Bluesky login cannot be driven headlessly — so
                // it is not asserted here.
                XCTAssertTrue(app.staticTexts["STATIONS"].waitForExistence(timeout: 15))
                return
            }
            app.terminate()
        }
        XCTFail("Home sections did not appear after 3 launches")
    }
}
