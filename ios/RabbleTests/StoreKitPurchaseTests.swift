import StoreKit
import StoreKitTest
import XCTest
@testable import Rabble

/// StoreKit 2 mechanics behind the Plans screen's purchase flow (issue
/// #483), driven directly against the local `Rabble.storekit` configuration
/// via `SKTestSession` — no App Store, sandbox tester or Bluesky sign-in
/// needed, so this is the one piece of the purchase flow this repository
/// can verify end-to-end in an automated run.
///
/// `SKTestSession` is constructed from the config file's own bundle URL,
/// never `configurationFileNamed:` (which resolves through the *scheme's*
/// StoreKit Configuration setting): `xcodebuild test` from the command line
/// doesn't apply that scheme setting the way Xcode's own Test action does,
/// and a session built from it while one is also set on the scheme hangs
/// instead of failing -- `Product.products(for:)`/`purchase()` block
/// indefinitely trying to reach the real App Store for product ids that
/// only exist locally. The scheme's own StoreKit Configuration (for a
/// manual Mac-mini simulator run through `PlansView` itself, which never
/// constructs a session) is untouched; only this test's own session must
/// avoid the combination.
final class StoreKitPurchaseTests: XCTestCase {
    private var session: SKTestSession!
    private var transactionListener: Task<Void, Never>?

    /// `async` so the whole session lifecycle -- not just the calls inside
    /// each test -- goes through `guarded`. `SKTestSession(contentsOf:)`
    /// and `resetToDefaultState()`/`clearTransactions()` talk to the
    /// simulator's `storekitd` the same way `Product.products(for:)` does,
    /// and can hang the same way before a single test method ever runs.
    override func setUp() async throws {
        // XCTest's own watchdog (Xcode 12+, needs `-test-timeouts-enabled
        // YES` on the xcodebuild invocation -- see run-ui-tests.sh): unlike
        // `guarded`'s Task.sleep race, this one isn't Swift concurrency's own
        // executor racing itself, so it can still kill a test whose hang
        // wedges that executor badly enough that even `guarded`'s timeout
        // task never gets scheduled to fire (#483, the fourth recurrence of
        // this file's hang, after the Transaction.updates fix below).
        executionTimeAllowance = 90
        try await guarded {
            guard let url = Bundle(for: Self.self).url(forResource: "Rabble", withExtension: "storekit")
                ?? Bundle.main.url(forResource: "Rabble", withExtension: "storekit") else {
                throw XCTSkip("Rabble.storekit not found in any loaded bundle")
            }
            let session = try SKTestSession(contentsOf: url)
            session.resetToDefaultState()
            session.disableDialogs = true
            session.clearTransactions()
            self.session = session
        }
        // The actual cause of this file's 75-minute CI hangs (pulled from
        // the CI run's own log, three occurrences, neither of the first two
        // fixes above addressed it): StoreKit's own runtime warning is
        // "Making a purchase without listening for transaction updates
        // risks missing successful purchases" -- calling `purchase()` with
        // nothing consuming `Transaction.updates` can leave its
        // verification result never resolving in this simulator
        // environment. `PlansView.swift` always has a listener running
        // (`startTransactionListener`, from `onAppear`) before a user can
        // ever tap Subscribe; these tests must start one the same way
        // before calling `purchase()`.
        transactionListener = Task {
            for await update in Transaction.updates {
                guard case .verified(let transaction) = update else { continue }
                await transaction.finish()
            }
        }
    }

    override func tearDown() async throws {
        transactionListener?.cancel()
        transactionListener = nil
        try await guarded { self.session?.clearTransactions() }
        session = nil
    }

    func testBothPlanProductsResolve() async throws {
        let products = try await guarded { try await Product.products(for: ["radio.rabble.plus.monthly", "radio.rabble.pro.monthly"]) }
        XCTAssertEqual(Set(products.map(\.id)), ["radio.rabble.plus.monthly", "radio.rabble.pro.monthly"])
    }

    func testPurchaseYieldsAVerifiedTransactionWithTheAccountToken() async throws {
        // `Product.purchase(options:)` is the one call in this file that has
        // repeatedly hung for ~2 minutes under CI's headless simulator (#483,
        // confirmed from the raw ui-tests.log artifact across multiple runs,
        // every time on this exact test) even with a Transaction.updates
        // listener running and `guarded`'s own 20s backstop never firing --
        // consistent with it wedging on StoreKit's confirmation-UI path,
        // which a purchase carrying an appAccountToken option exercises but
        // the other two tests' plain `purchase()` calls don't, and which a
        // headless CI simulator has no scene to satisfy.
        // `SKTestSession.buyProduct(identifier:options:)` drives the same
        // local `.storekit` purchase directly against the test session,
        // skipping that UI path entirely.
        let accountToken = UUID()
        let transaction = try await guarded {
            try await self.session.buyProduct(identifier: "radio.rabble.plus.monthly", options: [.appAccountToken(accountToken)])
        }
        // Finish right after the purchase, before any further checks: a CI
        // run (#483) found `Transaction.currentEntitlement(for:)` briefly
        // not yet reflecting this same purchase, and an early-return XCTFail
        // from that check used to skip this call entirely -- leaving an
        // unfinished transaction in the session's queue, which is the likely
        // reason the next test in this file (never seen to hang before)
        // then hung for the full 2-minute executionTimeAllowance. Call
        // finish() unconditionally first so a failing assertion below can
        // never again leave the session in that state for the next test.
        await transaction.finish()

        XCTAssertEqual(transaction.productID, "radio.rabble.plus.monthly")
        XCTAssertEqual(transaction.appAccountToken, accountToken)

        // `buyProduct` hands back an already-unwrapped `Transaction`, which
        // has no `jwsRepresentation` of its own (only `VerificationResult`
        // does) -- read it back through `currentEntitlement(for:)`, a local
        // state lookup rather than a purchase, to keep this test's original
        // coverage that the transaction StoreKit holds is genuinely signed,
        // not just a transaction struct this file constructed its own
        // expectations around. Poll: the entitlement can take a moment to
        // become visible after `buyProduct` returns (the CI run above saw
        // this fail on the very first read, in 0.298s -- far too fast to be
        // the hang, consistent with a short propagation delay rather than
        // the entitlement never arriving).
        var verification: VerificationResult<Transaction>?
        for _ in 0..<10 {
            verification = await Transaction.currentEntitlement(for: "radio.rabble.plus.monthly")
            if case .verified = verification { break }
            try await Task.sleep(nanoseconds: 500_000_000)
        }
        guard case .verified = verification else {
            return XCTFail("expected a verified current entitlement for radio.rabble.plus.monthly")
        }
        XCTAssertFalse(verification!.jwsRepresentation.isEmpty)
    }

    func testUpgradingToProReplacesThePlusEntitlement() async throws {
        let products = try await guarded { try await Product.products(for: ["radio.rabble.plus.monthly", "radio.rabble.pro.monthly"]) }
        guard products.contains(where: { $0.id == "radio.rabble.plus.monthly" }),
              products.contains(where: { $0.id == "radio.rabble.pro.monthly" }) else {
            return XCTFail("products did not resolve")
        }

        // `Product.purchase()` is the call in this file that has repeatedly
        // hung under CI's headless simulator (#483) -- first confirmed on
        // the account-token test and fixed there by switching to
        // `SKTestSession.buyProduct(identifier:options:)`. This test then
        // hung the same way on a later run even though it never passes an
        // `appAccountToken` option, which rules out that option as the
        // trigger: the flake is in `purchase()` itself, on this headless
        // simulator, not anything option-specific. Same fix here. `finish()`
        // runs immediately after each purchase, before the next one, for the
        // same reason the account-token test does: an early return later in
        // this test must never leave a purchase unfinished for the next
        // test in the file to inherit.
        let plusTransaction = try await guarded { try await self.session.buyProduct(identifier: "radio.rabble.plus.monthly", options: []) }
        await plusTransaction.finish()

        let proTransaction = try await guarded { try await self.session.buyProduct(identifier: "radio.rabble.pro.monthly", options: []) }
        await proTransaction.finish()

        // `Transaction.currentEntitlements` can briefly still list the
        // superseded Plus entitlement right after `buyProduct()`/`finish()`
        // return for the upgrade (#483, CI run 47664572868): StoreKit's
        // local test store revokes the lower tier asynchronously, not
        // synchronously with the higher tier's purchase. Poll instead of
        // reading once; a real regression here still fails, just after
        // giving the revocation a moment to land rather than on a race.
        var productIds: [String] = []
        for _ in 0..<10 {
            productIds = []
            for await entitlement in Transaction.currentEntitlements {
                guard case .verified(let transaction) = entitlement else { continue }
                productIds.append(transaction.productID)
            }
            if productIds == ["radio.rabble.pro.monthly"] { break }
            try await Task.sleep(nanoseconds: 500_000_000)
        }
        // One subscription group: upgrading to Pro ends the Plus entitlement.
        XCTAssertEqual(productIds, ["radio.rabble.pro.monthly"])
    }
}

private struct StoreKitTimedOut: Error, CustomStringConvertible {
    var description: String { "a StoreKit call did not return within the test's own 20s guard -- it would otherwise hang the whole CI run" }
}

/// Every direct StoreKit call in this file is wrapped in this: if the local
/// `.storekit` configuration isn't actually in effect (a wrong assumption
/// in `setUpWithError`'s bundle lookup, a CI runtime regression in
/// StoreKit Testing itself -- both documented as live issues for
/// `xcodebuild test` from the command line), StoreKit falls back to
/// reaching Apple's real servers for ids that only exist locally and
/// blocks for a very long time rather than failing. This fails the single
/// test in seconds instead of costing the whole CI run an hour or more.
private func guarded<T: Sendable>(_ operation: @escaping @Sendable () async throws -> T) async throws -> T {
    try await withThrowingTaskGroup(of: T.self) { group in
        group.addTask { try await operation() }
        group.addTask {
            try await Task.sleep(nanoseconds: 20_000_000_000)
            throw StoreKitTimedOut()
        }
        defer { group.cancelAll() }
        return try await group.next()!
    }
}
