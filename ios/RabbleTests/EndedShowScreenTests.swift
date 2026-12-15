import XCTest
@testable import Rabble

/// The status-to-screen decision for the show screen (issue #967): an ended
/// or expired show renders its recording list instead of the room, and every
/// other status renders the room. Plus the decoding of the show view's
/// `recordings` field, which shares its wire key with the /me/shows list in
/// a different shape.
final class EndedShowScreenTests: XCTestCase {

    // MARK: - The status-to-screen decision

    func testEndedStatusMapsToEndedScreen() {
        XCTAssertEqual(ShowModel.screen(forStatus: "ended"), .ended)
    }

    func testExpiredStatusMapsToEndedScreen() {
        XCTAssertEqual(ShowModel.screen(forStatus: "expired"), .ended)
    }

    func testEveryOtherStatusMapsToTheRoom() {
        for status in ["active", "live", "scheduled", ""] {
            XCTAssertEqual(ShowModel.screen(forStatus: status), .room,
                           "status '\(status)' should map to the room")
        }
    }

    // MARK: - Decoding the show view's recording list

    private func decodeShow(_ json: String) throws -> Show {
        try JSONDecoder().decode(Show.self, from: Data(json.utf8))
    }

    func testShowViewRecordingsDecodeIntoRecordingEntries() throws {
        let show = try decodeShow("""
        {
          \(showFields()),
          "recordings": [
            { "recordingId": "r1", "audioUrl": "/api/recordings/r1/audio",
              "startedAt": "2026-12-01T10:00:00.000Z", "durationSeconds": 600,
              "sizeBytes": 1048576, "published": true },
            { "recordingId": "r2", "audioUrl": "/api/recordings/r2/audio",
              "startedAt": "2026-11-01T10:00:00.000Z", "published": false }
          ]
        }
        """)
        XCTAssertEqual(show.recordingEntries.count, 2)
        XCTAssertEqual(show.recordingEntries.first?.recordingId, "r1")
        XCTAssertEqual(show.recordingEntries.first?.audioUrl, "/api/recordings/r1/audio")
        XCTAssertEqual(show.recordingEntries.first?.durationSeconds, 600)
        XCTAssertEqual(show.recordingEntries.first?.sizeBytes, 1048576)
        XCTAssertTrue(show.recordingEntries.first?.published ?? false)
        XCTAssertFalse(show.recordingEntries.last?.published ?? true)
        // The /me/shows-shaped list must stay empty on this endpoint's shape.
        XCTAssertTrue(show.recordings.isEmpty)
    }

    func testMeShowsRecordingsStayOutOfRecordingEntries() throws {
        let show = try decodeShow("""
        {
          \(showFields()),
          "recordings": [
            { "id": "r1", "status": "available", "startedAt": "2026-12-01T10:00:00.000Z",
              "sizeBytes": 1048576, "downloadCount": 3 }
          ]
        }
        """)
        XCTAssertEqual(show.recordings.count, 1)
        XCTAssertEqual(show.recordings.first?.id, "r1")
        XCTAssertEqual(show.recordings.first?.downloadCount, 3)
        // The show-view shape must not pick up the /me/shows shape.
        XCTAssertTrue(show.recordingEntries.isEmpty)
    }

    func testMissingRecordingsKeyLeavesBothListsEmpty() throws {
        let show = try decodeShow("{ \(showFields()) }")
        XCTAssertTrue(show.recordings.isEmpty)
        XCTAssertTrue(show.recordingEntries.isEmpty)
    }

    private func showFields() -> String {
        "\"id\": \"s1\", \"title\": \"T\", \"status\": \"ended\","
            + " \"host\": { \"did\": \"did:plc:host\", \"handle\": \"host\" }"
    }
}
