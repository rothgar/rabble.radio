import XCTest
@testable import Rabble

/// JoinResponse's Codable parsing of the weekly listen limit fields:
/// `listenSecondsLeft`/`listenLimitResetsAt` must decode when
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

    // The anonymous listening budget (issue #865): `anonymousSecondsLeft` is
    // only sent for anonymous listeners, so it must decode when present and
    // default to nil (not throw) when the server omits it for a signed-in
    /// listener.
    func testAnonBudgetDecodesWhenPresent() throws {
        let join = try decode("""
        {
          "token": "t", "wsUrl": "wss://x", "role": "audience",
          "anonymous": true,
          "anonymousSecondsLeft": 120
        }
        """)
        XCTAssertTrue(join.anonymous)
        XCTAssertEqual(join.anonymousSecondsLeft, 120)
    }

    func testAnonBudgetDefaultsToNilWhenAbsent() throws {
        let join = try decode("""
        { "token": "t", "wsUrl": "wss://x", "role": "audience" }
        """)
        XCTAssertNil(join.anonymousSecondsLeft)
    }

    // `planBadge`: present, absent and unrecognised all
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

    // MARK: - SubscriptionStatusResponse

    private func decodeStatus(_ json: String) throws -> SubscriptionStatusResponse {
        try JSONDecoder().decode(SubscriptionStatusResponse.self, from: Data(json.utf8))
    }

    func testDecodesFullSubscriptionStatus() throws {
        let status = try decodeStatus("""
        {
          "plans": {
            "free": { "displayName": "Pirate", "priceCents": 0, "maxListeners": 50, "canRecord": false, "hasPodcastFeed": false },
            "plus": { "displayName": "DJ", "priceCents": 299, "maxListeners": 200, "canRecord": false, "hasPodcastFeed": false, "appStoreProductId": "radio.rabble.plus.monthly" },
            "pro": { "displayName": "Producer", "priceCents": 699, "maxListeners": null, "canRecord": true, "hasPodcastFeed": true, "appStoreProductId": "radio.rabble.pro.monthly" }
          },
          "current": { "plan": "plus", "source": "subscription", "provider": "app_store" },
          "appStoreEnabled": true
        }
        """)
        XCTAssertEqual(status.plans.free.displayName, "Pirate")
        XCTAssertEqual(status.plans.plus.priceCents, 299)
        XCTAssertEqual(status.plans.plus.appStoreProductId, "radio.rabble.plus.monthly")
        XCTAssertNil(status.plans.pro.maxListeners)
        XCTAssertEqual(status.plans.pro.canRecord, true)
        XCTAssertEqual(status.current?.plan, "plus")
        XCTAssertEqual(status.current?.isAppStoreManaged, true)
        XCTAssertEqual(status.current?.isManagedElsewhere, false)
        XCTAssertTrue(status.appStoreEnabled)
    }

    func testDecodesSignedOutStatusWithNullCurrent() throws {
        let status = try decodeStatus("""
        { "plans": { "free": {}, "plus": {}, "pro": {} }, "current": null, "appStoreEnabled": false }
        """)
        XCTAssertNil(status.current)
        XCTAssertFalse(status.appStoreEnabled)
    }

    func testStatusFieldsDefaultWhenAbsent() throws {
        let status = try decodeStatus("{}")
        XCTAssertNil(status.current)
        XCTAssertFalse(status.appStoreEnabled)
        XCTAssertEqual(status.plans.free.displayName, "")
        XCTAssertEqual(status.plans.free.priceCents, 0)
    }

    func testCurrentSubscriptionInfoManagedElsewhereForStripeOrPlay() throws {
        let stripe = try JSONDecoder().decode(CurrentSubscriptionInfo.self, from: Data("""
        { "plan": "pro", "source": "subscription", "provider": "stripe" }
        """.utf8))
        XCTAssertTrue(stripe.isManagedElsewhere)
        XCTAssertFalse(stripe.isAppStoreManaged)

        let gift = try JSONDecoder().decode(CurrentSubscriptionInfo.self, from: Data("""
        { "plan": "pro", "source": "gift", "provider": null }
        """.utf8))
        XCTAssertTrue(gift.isGifted)
        XCTAssertFalse(gift.isManagedElsewhere)
    }

    func testAppStoreAccountTokenResponseDecodes() throws {
        let response = try JSONDecoder().decode(AppStoreAccountTokenResponse.self, from: Data("""
        { "token": "123e4567-e89b-12d3-a456-426614174000" }
        """.utf8))
        XCTAssertEqual(response.token, "123e4567-e89b-12d3-a456-426614174000")
    }

    // MARK: - HostPage podcast cards

    private func decodeHostPage(_ json: String) throws -> HostPage {
        try JSONDecoder().decode(HostPage.self, from: Data(json.utf8))
    }

    func testHostPageDecodesPodcastShows() throws {
        let page = try decodeHostPage("""
        {
          "host": { "did": "did:plc:a", "handle": "a" },
          "podcastShows": [
            {
              "spaceId": "s1",
              "title": "My Show",
              "description": "A show about things",
              "artUrl": "https://rabble.radio/art/1.png",
              "pageUrl": "https://rabble.radio/podcast/a/show/s1",
              "episodeCount": 3,
              "latestAt": "2026-01-01T00:00:00.000Z"
            },
            {
              "spaceId": "s2",
              "title": "No Feed Show",
              "description": "No feed of its own",
              "artUrl": "https://rabble.radio/art/2.png",
              "pageUrl": null,
              "episodeCount": 1,
              "latestAt": "2026-01-02T00:00:00.000Z"
            }
          ]
        }
        """)
        XCTAssertEqual(page.podcastShows.count, 2)
        XCTAssertEqual(page.podcastShows[0].spaceId, "s1")
        XCTAssertEqual(page.podcastShows[0].title, "My Show")
        XCTAssertEqual(page.podcastShows[0].description, "A show about things")
        XCTAssertEqual(page.podcastShows[0].pageUrl, "https://rabble.radio/podcast/a/show/s1")
        XCTAssertEqual(page.podcastShows[0].episodeCount, 3)
        XCTAssertEqual(page.podcastShows[1].pageUrl, nil)
        XCTAssertEqual(page.podcastShows[1].episodeCount, 1)
    }

    func testHostShowPodcastDefaultsWhenFieldsMissing() throws {
        let page = try decodeHostPage("""
        {
          "host": { "did": "did:plc:a", "handle": "a" },
          "podcastShows": [ { "spaceId": "s1" } ]
        }
        """)
        XCTAssertEqual(page.podcastShows.count, 1)
        let card = page.podcastShows[0]
        XCTAssertEqual(card.spaceId, "s1")
        XCTAssertEqual(card.title, "")
        XCTAssertEqual(card.description, "")
        XCTAssertEqual(card.artUrl, "")
        XCTAssertNil(card.pageUrl)
        XCTAssertEqual(card.episodeCount, 0)
        XCTAssertEqual(card.latestAt, "")
    }

    func testHostPagePodcastShowsDefaultsToEmptyWhenAbsent() throws {
        let page = try decodeHostPage("""
        { "host": { "did": "did:plc:a", "handle": "a" } }
        """)
        XCTAssertEqual(page.podcastShows.count, 0)
    }
}
