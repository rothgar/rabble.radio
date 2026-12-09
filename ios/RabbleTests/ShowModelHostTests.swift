import XCTest
@testable import Rabble

/// The host-recognition predicate: the same predicate as the web's
/// `isShowHost` (owner OR an accepted co-host) plus the live-room check. Kept
/// as a pure function so it can be tested without a LiveKit room or a network.
final class ShowModelHostTests: XCTestCase {

    // MARK: - The two cases the co-host feature hinges on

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

    // MARK: - cohost_removed gate

    func testCohostRemovedNamingANonHostIsIgnored() {
        // A stage speaker or a plain listener was never a co-host, so a forged
        // packet naming them must not demote them (isHost is false for them).
        XCTAssertFalse(ShowModel.shouldVerifyCohostRemoval(
            senderIsServer: true,
            signalIdentity: "did:plc:me",
            joinIdentity: "did:plc:me",
            isHost: false
        ))
    }

    func testCohostRemovedIsActedOnOnlyForAHostFromTheServerNamingUs() {
        // A host — the owner, an accepted co-host in the roster, or someone
        // hosting in the room (isHostOfShow is true) — is acted on.
        XCTAssertTrue(ShowModel.shouldVerifyCohostRemoval(
            senderIsServer: true,
            signalIdentity: "did:plc:me",
            joinIdentity: "did:plc:me",
            isHost: true
        ))
        // ...but only when it came from the server and names us.
        XCTAssertFalse(ShowModel.shouldVerifyCohostRemoval(
            senderIsServer: false,
            signalIdentity: "did:plc:me",
            joinIdentity: "did:plc:me",
            isHost: true
        ))
        XCTAssertFalse(ShowModel.shouldVerifyCohostRemoval(
            senderIsServer: true,
            signalIdentity: "did:plc:them",
            joinIdentity: "did:plc:me",
            isHost: true
        ))
    }

    func testCohostRemovedNamesARosterCoHostOnStageIsActedOn() {
        // A stage speaker who is also an accepted co-host (listed in the show's
        // co-host roster) is a real co-host: isHostOfShow is true for them, so
        // a server-sent removal naming them must be acted on.
        XCTAssertTrue(ShowModel.isHostOfShow(
            hosting: false,
            showHostDid: "did:plc:owner",
            myDid: "did:plc:me",
            coHostDids: ["did:plc:me"]
        ))
        XCTAssertTrue(ShowModel.shouldVerifyCohostRemoval(
            senderIsServer: true,
            signalIdentity: "did:plc:me",
            joinIdentity: "did:plc:me",
            isHost: true
        ))
    }

    // MARK: - role after a confirmed removal

    func testASeatedFormerCoHostStaysASpeakerAfterRemoval() {
        XCTAssertEqual(ShowModel.roleAfterCohostRemoval(stillHoldsSeat: true), "speaker")
    }

    func testARemovedCoHostWithoutASeatIsDemotedToAudience() {
        XCTAssertEqual(ShowModel.roleAfterCohostRemoval(stillHoldsSeat: false), "audience")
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
