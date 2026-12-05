import XCTest

/// `WeeklyShowUsage`'s `Decodable` parsing (issue #479/#518): a missing or
/// null field must default rather than fail the whole decode, the app's
/// decode-safety rule for every optional server field (Data/Models.swift).
/// Lives in RabbleUITests, not a narrower unit-test target this project
/// doesn't have; `WeeklyShowUsage` is in RabbleShared so this target can
/// decode it directly without launching the app.
final class WeeklyShowUsageTests: XCTestCase {
    private func decode(_ json: String) throws -> WeeklyShowUsage {
        try JSONDecoder().decode(WeeklyShowUsage.self, from: Data(json.utf8))
    }

    func testFullResponse() throws {
        let usage = try decode(#"{"limit":3,"used":2,"resetsAt":"2026-12-10T12:00:00.000Z"}"#)
        XCTAssertEqual(usage.limit, 3)
        XCTAssertEqual(usage.used, 2)
        XCTAssertEqual(usage.resetsAt, "2026-12-10T12:00:00.000Z")
        XCTAssertFalse(usage.atLimit)
        XCTAssertEqual(usage.showsLeft, 1)
    }

    func testUnlimitedPlanHasNullLimit() throws {
        let usage = try decode(#"{"limit":null,"used":0,"resetsAt":null}"#)
        XCTAssertNil(usage.limit)
        XCTAssertNil(usage.showsLeft)
        XCTAssertFalse(usage.atLimit)
    }

    func testAtLimit() throws {
        let usage = try decode(#"{"limit":3,"used":3,"resetsAt":"2026-12-10T12:00:00.000Z"}"#)
        XCTAssertTrue(usage.atLimit)
        XCTAssertEqual(usage.showsLeft, 0)
    }

    /// An older server build, or a stale cached response, carries none of
    /// this at all: every field must fall back rather than throw.
    func testMissingFieldsDefault() throws {
        let usage = try decode("{}")
        XCTAssertNil(usage.limit)
        XCTAssertEqual(usage.used, 0)
        XCTAssertNil(usage.resetsAt)
        XCTAssertFalse(usage.atLimit)
    }

    /// A field present but the wrong type (a bug server-side, or an API in
    /// flux) must not take the whole decode down with it.
    func testWrongTypeFieldsDefault() throws {
        let usage = try decode(#"{"limit":"3","used":"2","resetsAt":123}"#)
        XCTAssertNil(usage.limit)
        XCTAssertEqual(usage.used, 0)
        XCTAssertNil(usage.resetsAt)
    }
}
