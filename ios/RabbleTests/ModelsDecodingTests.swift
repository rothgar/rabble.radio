import XCTest
@testable import Rabble

/// JoinResponse's Codable parsing of the weekly listen limit fields (issue
/// #480/#520): `listenSecondsLeft`/`listenLimitResetsAt` must decode when
/// present, and default to nil (not throw) when the server omits them — the
/// same decode-safety rule every other optional field on this response
/// already follows (missing fields default, never fail the whole decode).
final class ModelsDecodingTests: XCTestCase {
    private func decode(_ json: String) throws -> JoinResponse {
        try JSONDecoder().decode(JoinResponse.self, from: Data(json.utf8))
    }

    func testDecodesListenLimitFields() throws {
        let join = try decode("""
        {
          "token": "t", "wsUrl": "wss://x", "role": "audience",
          "listenSecondsLeft": 300,
          "listenLimitResetsAt": "2026-01-01T00:00:00.000Z"
        }
        """)
        XCTAssertEqual(join.listenSecondsLeft, 300)
        XCTAssertEqual(join.listenLimitResetsAt, "2026-01-01T00:00:00.000Z")
    }

    func testListenLimitFieldsDefaultToNilWhenAbsent() throws {
        let join = try decode("""
        { "token": "t", "wsUrl": "wss://x", "role": "host" }
        """)
        XCTAssertNil(join.listenSecondsLeft)
        XCTAssertNil(join.listenLimitResetsAt)
    }

    func testListenLimitFieldsDefaultToNilWhenExplicitlyNull() throws {
        let join = try decode("""
        {
          "token": "t", "wsUrl": "wss://x", "role": "audience",
          "listenSecondsLeft": null,
          "listenLimitResetsAt": null
        }
        """)
        XCTAssertNil(join.listenSecondsLeft)
        XCTAssertNil(join.listenLimitResetsAt)
    }

    // `planBadge` (issue #585/#661): present, absent and unrecognised all
    // decode without throwing — the same decode-safety rule as above, since
    // `PublicHost`, `Me`, `UserSummary` and `JoinResponse` all carry this
    // field through the same `optional(_:)` helper.

    func testPlanBadgeDecodesWhenPresent() throws {
        let join = try decode("""
        { "token": "t", "wsUrl": "wss://x", "role": "host", "planBadge": "producer" }
        """)
        XCTAssertEqual(join.planBadge, .producer)
    }

    func testPlanBadgeDefaultsToNilWhenAbsent() throws {
        let join = try decode("""
        { "token": "t", "wsUrl": "wss://x", "role": "host" }
        """)
        XCTAssertNil(join.planBadge)
    }

    func testPlanBadgeDefaultsToNilWhenUnrecognised() throws {
        let join = try decode("""
        { "token": "t", "wsUrl": "wss://x", "role": "host", "planBadge": "whale" }
        """)
        XCTAssertNil(join.planBadge)
    }

    func testPublicHostDecodesPlanBadgeAndDefaultsToNilWhenAbsent() throws {
        let withBadge = try JSONDecoder().decode(
            PublicHost.self,
            from: Data(#"{ "did": "did:plc:a", "handle": "a", "planBadge": "dj" }"#.utf8)
        )
        XCTAssertEqual(withBadge.planBadge, .dj)

        let withoutBadge = try JSONDecoder().decode(
            PublicHost.self,
            from: Data(#"{ "did": "did:plc:a", "handle": "a" }"#.utf8)
        )
        XCTAssertNil(withoutBadge.planBadge)
    }
}
