import XCTest

/// Every key in Localizable.xcstrings needs a Japanese entry (issue #499):
/// one that's missing falls back silently to English, which a screenshot
/// pass might not catch. Reads the catalog straight from disk rather than
/// the built bundle, the same source Xcode itself edits.
final class LocalizationCatalogTests: XCTestCase {
    private static let catalogPath: String = {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // RabbleUITests
            .deletingLastPathComponent() // ios
            .appendingPathComponent("Rabble/Localizable.xcstrings")
            .path
    }()

    func testEveryKeyHasJapanese() throws {
        let data = try Data(contentsOf: URL(fileURLWithPath: Self.catalogPath))
        let json = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        let strings = try XCTUnwrap(json?["strings"] as? [String: Any])
        XCTAssertFalse(strings.isEmpty)

        let missing = strings.keys.filter { key in
            guard let entry = strings[key] as? [String: Any],
                  let localizations = entry["localizations"] as? [String: Any],
                  let ja = localizations["ja"] as? [String: Any],
                  let stringUnit = ja["stringUnit"] as? [String: Any],
                  let value = stringUnit["value"] as? String,
                  !value.isEmpty
            else {
                return true
            }
            return false
        }

        XCTAssertTrue(missing.isEmpty, "missing ja translation for: \(missing.sorted())")
    }
}
