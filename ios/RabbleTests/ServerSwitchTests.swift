import XCTest
@testable import Rabble

/// The hidden server switch (issue #570): the default and persisted server
/// choice, and what switching servers clears.
final class ServerSwitchTests: XCTestCase {

    override func setUp() {
        super.setUp()
        RabbleServer.chosen = nil
    }

    override func tearDown() {
        RabbleServer.chosen = nil
        for cookie in HTTPCookieStorage.shared.cookies ?? [] {
            HTTPCookieStorage.shared.deleteCookie(cookie)
        }
        super.tearDown()
    }

    func testKnownServersAreTheTwoExpectedURLs() {
        XCTAssertEqual(RabbleServer.radio, URL(string: "https://rabble.radio"))
        XCTAssertEqual(RabbleServer.rodeo, URL(string: "https://rabble.rodeo"))
        XCTAssertEqual(RabbleServer.choices, [RabbleServer.radio, RabbleServer.rodeo])
    }

    func testDefaultIsTheBuildDefaultWhenNothingIsChosen() {
        XCTAssertNil(RabbleServer.chosen)
        XCTAssertEqual(RabbleServer.active, RabbleServer.buildDefault)
    }

    func testChosenServerIsPersisted() {
        RabbleServer.chosen = RabbleServer.rodeo
        XCTAssertEqual(RabbleServer.active, RabbleServer.rodeo)
        // A fresh read (as at the next launch) still sees the choice.
        XCTAssertEqual(RabbleServer.chosen, RabbleServer.rodeo)
        XCTAssertEqual(UserDefaults.standard.string(forKey: "rabble.server.url"), "https://rabble.rodeo")
    }

    func testClearingTheChoiceRestoresTheBuildDefault() {
        RabbleServer.chosen = RabbleServer.rodeo
        RabbleServer.chosen = nil
        XCTAssertNil(RabbleServer.chosen)
        XCTAssertEqual(RabbleServer.active, RabbleServer.buildDefault)
    }

    @MainActor
    func testSwitchingServersClearsTheOldSessionAndPersistsTheChoice() async {
        let env = AppEnvironment()
        let oldURL = env.baseURL
        let target = oldURL == RabbleServer.rodeo ? RabbleServer.radio : RabbleServer.rodeo

        // A signed-in session on the current server.
        let cookie = HTTPCookie(properties: [
            .name: SessionStore.sessionCookie,
            .value: "test-session",
            .domain: oldURL.host!,
        ])!
        HTTPCookieStorage.shared.setCookie(cookie)
        XCTAssertTrue(env.session.hasSession)

        await env.switchServer(to: target)

        XCTAssertEqual(env.baseURL, target)
        XCTAssertFalse(env.session.hasSession)
        XCTAssertTrue((HTTPCookieStorage.shared.cookies(for: oldURL) ?? []).isEmpty)
        XCTAssertEqual(RabbleServer.chosen, target)
        XCTAssertEqual(env.sessionVersion, 1)
    }
}
