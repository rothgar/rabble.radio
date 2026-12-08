import XCTest
@testable import Rabble

/// The client-side audience helpers (issue #675), mirroring the Android
/// AudienceTest.kt and the web's tests/lib/audience.test.ts for the parts the
/// app needs: parsing a stored audience into its OR'd modes, encoding a mode
/// set back to the canonical stored string, and the picker's tap-to-toggle
/// behaviour.
final class AudienceTests: XCTestCase {

    func testSelectedModesIsEmptyForPublic() {
        XCTAssertEqual(Audience.selectedModes(in: "public"), [])
    }

    func testSelectedModesParsesASingleMode() {
        XCTAssertEqual(Audience.selectedModes(in: "followers"), ["followers"])
        XCTAssertEqual(Audience.selectedModes(in: "following"), ["following"])
        XCTAssertEqual(Audience.selectedModes(in: "invited"), ["invited"])
    }

    func testSelectedModesReturnsTheSelectedModesInCanonicalOrder() {
        XCTAssertEqual(Audience.selectedModes(in: "invited,followers"), ["followers", "invited"])
        XCTAssertEqual(
            Audience.selectedModes(in: "invited,following,followers"),
            ["followers", "following", "invited"]
        )
    }

    func testSelectedModesIgnoresUnknownModes() {
        XCTAssertEqual(Audience.selectedModes(in: "followers,unlisted"), ["followers"])
        XCTAssertEqual(Audience.selectedModes(in: "public,followers"), ["followers"])
    }

    func testEncodeIsPublicForAnEmptySet() {
        XCTAssertEqual(Audience.encode([String]()), "public")
    }

    func testEncodeSortsDeDuplicatesAndJoins() {
        XCTAssertEqual(Audience.encode(["invited", "followers"]), "followers,invited")
        XCTAssertEqual(Audience.encode(["followers", "followers"]), "followers")
        XCTAssertEqual(
            Audience.encode(["invited", "following", "followers", "invited"]),
            "followers,following,invited"
        )
    }

    func testEncodeDropsUnknownModes() {
        XCTAssertEqual(Audience.encode(["followers", "unlisted"]), "followers")
    }

    func testHasModeIsTrueOnlyForAModeInTheSet() {
        XCTAssertTrue(Audience.hasMode("invited", in: "followers,invited"))
        XCTAssertTrue(Audience.hasMode("followers", in: "followers,invited"))
        XCTAssertFalse(Audience.hasMode("following", in: "followers,invited"))
        XCTAssertFalse(Audience.hasMode("followers", in: "public"))
    }

    func testToggledAddsAModeThatIsNotSelected() {
        XCTAssertEqual(Audience.toggled("public", "followers"), "followers")
        XCTAssertEqual(Audience.toggled("followers", "invited"), "followers,invited")
    }

    func testToggledRemovesASelectedModeAndFallsBackToPublic() {
        XCTAssertEqual(Audience.toggled("followers,invited", "followers"), "invited")
        XCTAssertEqual(Audience.toggled("followers", "followers"), "public")
    }

    func testToggledResetsToPublicWhenPublicIsTapped() {
        XCTAssertEqual(Audience.toggled("followers,invited", "public"), "public")
        XCTAssertEqual(Audience.toggled("public", "public"), "public")
    }

    func testACanonicalAudienceRoundTripsThroughParseAndEncode() {
        for a in ["public", "followers", "followers,invited", "followers,following,invited"] {
            XCTAssertEqual(Audience.encode(Audience.selectedModes(in: a)), a)
        }
    }
}
