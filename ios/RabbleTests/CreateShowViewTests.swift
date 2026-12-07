import XCTest
@testable import Rabble

/// `CreateShowView.defaultShowTitle` (issue #700) mirrors `defaultShowTitle`
/// in src/lib/spaces.ts, so the Start-now title placeholder matches the
/// title the server would actually assign.
final class CreateShowViewTests: XCTestCase {
    func testBuildsATitleFromTheHandleWhenThereIsNoDisplayName() {
        XCTAssertEqual(
            CreateShowView.defaultShowTitle(handle: "alice.bsky.social", displayName: nil),
            "The @alice.bsky.social show"
        )
        XCTAssertEqual(
            CreateShowView.defaultShowTitle(handle: "@bob", displayName: nil),
            "The @bob show"
        )
    }

    func testPrefersTheDisplayNameOverTheHandleWhenOneIsSet() {
        XCTAssertEqual(
            CreateShowView.defaultShowTitle(handle: "alice.bsky.social", displayName: "Alice Example"),
            "The Alice Example show"
        )
    }

    func testFallsBackToTheHandleWhenTheDisplayNameIsBlank() {
        XCTAssertEqual(
            CreateShowView.defaultShowTitle(handle: "alice.bsky.social", displayName: "  "),
            "The @alice.bsky.social show"
        )
    }
}
