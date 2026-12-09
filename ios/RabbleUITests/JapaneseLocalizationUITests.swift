import XCTest

/// Confirms the ja catalog entries actually render on screen:
/// LocalizationCatalogTests only checks the catalog has a Japanese value for
/// every key, not that the simulator shows it. Mirrors
/// RabbleUITests.testHomeShowsSections against the Japanese locale.
///
/// Flaked in CI: switching to `-AppleLanguages (ja)` makes this
/// the first launch to load CJK glyphs, a cost run-ui-tests.sh's warm-up
/// now pays for outside this budget, same as it already does for the app's
/// general cold first launch.
final class JapaneseLocalizationUITests: XCTestCase {
    func testHomeShowsJapaneseSections() {
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(ja)", "-AppleLocale", "ja_JP"]
        app.launch()

        XCTAssertTrue(app.staticTexts["番組"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["配信中"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["ステーション"].waitForExistence(timeout: 10))
    }
}
