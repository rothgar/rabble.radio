import XCTest

/// Confirms the ja catalog entries actually render on screen (issue #499):
/// LocalizationCatalogTests only checks the catalog has a Japanese value for
/// every key, not that the simulator shows it. Mirrors
/// RabbleUITests.testHomeShowsSections against the Japanese locale.
final class JapaneseLocalizationUITests: XCTestCase {
    func testHomeShowsJapaneseSections() {
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(ja)", "-AppleLocale", "ja_JP"]
        app.launch()

        XCTAssertTrue(app.staticTexts["番組"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["配信中"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["ステーション"].exists)
    }
}
