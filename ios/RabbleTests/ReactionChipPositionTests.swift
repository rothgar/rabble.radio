import XCTest
@testable import Rabble

/// Where a reaction chip starts, mirroring the Android
/// `reactionStartY` tests and the web's bounded lift: a tile just past
/// the bottom edge keeps its column instead of falling back to the
/// bottom-centre rise.
final class ReactionChipPositionTests: XCTestCase {
    private let bounds = CGSize(width: 390, height: 844)

    func testRisesFromTheAvatarWhenThereIsRoomAboveIt() {
        let p = reactionChipPosition(origin: CGPoint(x: 100, y: 400), bounds: bounds, progress: 0, drift: 0)
        XCTAssertEqual(p.x, 100)
        XCTAssertEqual(p.y, 400 - 32)
    }

    func testFallsBackToBottomCentreWhenTheTileIsNotOnScreen() {
        let p = reactionChipPosition(origin: nil, bounds: bounds, progress: 0, drift: 0)
        XCTAssertEqual(p.x, bounds.width / 2)
        XCTAssertEqual(p.y, bounds.height - 40)
    }

    func testFallsBackToBottomCentreWhenTheAvatarIsNearTheTop() {
        let p = reactionChipPosition(origin: CGPoint(x: 100, y: 100), bounds: bounds, progress: 0, drift: 0)
        XCTAssertEqual(p.x, bounds.width / 2)
        XCTAssertEqual(p.y, bounds.height - 40)
    }

    func testKeepsTheSendersColumnJustPastTheBottomEdge() {
        // 10pt below the bottom edge: the chip starts 20pt above the bottom
        // edge, still in the sender's column.
        let p = reactionChipPosition(origin: CGPoint(x: 300, y: 854), bounds: bounds, progress: 0, drift: 0)
        XCTAssertEqual(p.x, 300)
        XCTAssertEqual(p.y, bounds.height - 20)
    }

    func testNeverStartsHigherThan38AboveTheTile() {
        // 40pt past the edge: 38pt above the tile is lower than 20pt above
        // the bottom edge, so the tile wins and the chip emerges from just
        // behind the bar.
        let p = reactionChipPosition(origin: CGPoint(x: 100, y: 884), bounds: bounds, progress: 0, drift: 0)
        XCTAssertEqual(p.x, 100)
        XCTAssertEqual(p.y, 884 - 38)
    }

    func testFallsBackToBottomCentreWhenFarBelowTheBottomEdge() {
        let p = reactionChipPosition(origin: CGPoint(x: 100, y: 885), bounds: bounds, progress: 0, drift: 0)
        XCTAssertEqual(p.x, bounds.width / 2)
        XCTAssertEqual(p.y, bounds.height - 40)
    }

    func testLiftIsDisabledWhenMotionIsReduced() {
        // Reduced motion: the chip never moves, so a start position behind
        // the bottom bar would stay invisible; use the bottom-centre
        // fallback instead.
        let p = reactionChipPosition(origin: CGPoint(x: 300, y: 854), bounds: bounds, progress: 0, drift: 0, allowLift: false)
        XCTAssertEqual(p.x, bounds.width / 2)
        XCTAssertEqual(p.y, bounds.height - 40)
    }
}
