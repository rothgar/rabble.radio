import XCTest
@testable import Rabble

/// The host-recognition predicate (issue #754): the same predicate as the web's
/// `isShowHost` (owner OR an accepted co-host) plus the live-room check. Kept
/// as a pure function so it can be tested without a LiveKit room or a network.
final class ShowModelHostTests: XCTestCase {

    // MARK: - The two cases the co-host feature hinges on (issue #754)

    func testAnAcceptedCoHostIsRecognisedAsAHost() {
        // Not the owner, not hosting in the room, but an accepted co-host.
        XCTAssertTrue(ShowModel.isHostOfShow(
            hosting: false,
            showHostDid: "did:plc:owner",
            myDid: "did:plc:cohost",
            coHostDids: ["did:plc:cohost"]
        ))
    }

    func testANonHostViewerIsNotAHost() {
        // Signed in, but neither the owner nor an accepted co-host.
        XCTAssertFalse(ShowModel.isHostOfShow(
            hosting: false,
            showHostDid: "did:plc:owner",
            myDid: "did:plc:stranger",
            coHostDids: ["did:plc:someone-else"]
        ))
    }

    // MARK: - The rest of the predicate

    func testTheOwnerIsAHostEvenWithoutCoHosts() {
        XCTAssertTrue(ShowModel.isHostOfShow(
            hosting: false,
            showHostDid: "did:plc:owner",
            myDid: "did:plc:owner",
            coHostDids: []
        ))
    }

    func testHostingInTheRoomMakesYouAHost() {
        // A co-host (or anyone) who is live in the room as host counts, even
        // before we get to the owner/co-host checks.
        XCTAssertTrue(ShowModel.isHostOfShow(
            hosting: true,
            showHostDid: "did:plc:owner",
            myDid: "did:plc:someone",
            coHostDids: []
        ))
    }

    func testASignedOutViewerIsNeverAHost() {
        // No `me` at all: never a host, even if the show has co-hosts.
        XCTAssertFalse(ShowModel.isHostOfShow(
            hosting: false,
            showHostDid: "did:plc:owner",
            myDid: nil,
            coHostDids: ["did:plc:owner"]
        ))
    }

    func testASignedOutViewerIsNotAHostEvenWhenTheShowIsUnhosted() {
        // No show host DID and no co-hosts: a signed-out viewer is not a host.
        XCTAssertFalse(ShowModel.isHostOfShow(
            hosting: false,
            showHostDid: nil,
            myDid: nil,
            coHostDids: []
        ))
    }

    func testANonCoHostViewerIsNotAHostEvenWhenOthersAreCoHosts() {
        // The viewer is signed in but is not among the accepted co-hosts.
        XCTAssertFalse(ShowModel.isHostOfShow(
            hosting: false,
            showHostDid: "did:plc:owner",
            myDid: "did:plc:stranger",
            coHostDids: ["did:plc:cohost-a", "did:plc:cohost-b"]
        ))
    }

    // MARK: - cohost_removed gate (issue #831)

    func testCohostRemovedNamingASpeakerOrListenerIsIgnored() {
        // A forged packet naming a stage speaker (or a plain listener) must not
        // demote them: they were never a co-host, so their role is not "host".
        XCTAssertFalse(ShowModel.shouldVerifyCohostRemoval(
            senderIsServer: true,
            signalIdentity: "did:plc:me",
            joinIdentity: "did:plc:me",
            joinRole: "speaker"
        ))
        XCTAssertFalse(ShowModel.shouldVerifyCohostRemoval(
            senderIsServer: true,
            signalIdentity: "did:plc:me",
            joinIdentity: "did:plc:me",
            joinRole: "audience"
        ))
    }

    func testCohostRemovedIsActedOnOnlyForAHostFromTheServerNamingUs() {
        // A real host (or co-host, which carries the host role) is acted on.
        XCTAssertTrue(ShowModel.shouldVerifyCohostRemoval(
            senderIsServer: true,
            signalIdentity: "did:plc:me",
            joinIdentity: "did:plc:me",
            joinRole: "host"
        ))
        // ...but only when it came from the server and names us.
        XCTAssertFalse(ShowModel.shouldVerifyCohostRemoval(
            senderIsServer: false,
            signalIdentity: "did:plc:me",
            joinIdentity: "did:plc:me",
            joinRole: "host"
        ))
        XCTAssertFalse(ShowModel.shouldVerifyCohostRemoval(
            senderIsServer: true,
            signalIdentity: "did:plc:them",
            joinIdentity: "did:plc:me",
            joinRole: "host"
        ))
    }

    func testTheOwnerStillCountsWhenAlsoListedAsACoHost() {
        XCTAssertTrue(ShowModel.isHostOfShow(
            hosting: false,
            showHostDid: "did:plc:owner",
            myDid: "did:plc:owner",
            coHostDids: ["did:plc:owner"]
        ))
    }
}
