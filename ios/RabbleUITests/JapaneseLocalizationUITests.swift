import XCTest

/// Confirms the ja catalog entries actually render on screen:
/// LocalizationCatalogTests only checks the catalog has a Japanese value for
/// every key, not that the simulator shows it. Mirrors
/// RabbleUITests.testHomeShowsSections against the Japanese locale.
///
/// The section headers only appear once the home screen's show list has
/// loaded from the server, so a slow first load (cold app start plus the
/// first API round-trip on a loaded CI runner) can push the first paint past
/// a single wait. Relaunch a bounded number of times before giving up so one
/// slow render doesn't fail an unrelated PR's CI.
final class JapaneseLocalizationUITests: XCTestCase {
    func testHomeShowsJapaneseSections() {
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(ja)", "-AppleLocale", "ja_JP"]

        for _ in 0..<3 {
            app.launch()
            if app.staticTexts["番組"].waitForExistence(timeout: 15) {
                XCTAssertTrue(app.staticTexts["配信中"].waitForExistence(timeout: 15))
                XCTAssertTrue(app.staticTexts["ステーション"].waitForExistence(timeout: 15))
                return
            }
            app.terminate()
        }
        XCTFail("Japanese home sections did not appear after 3 launches")
    }
}
