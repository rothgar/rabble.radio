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
}
