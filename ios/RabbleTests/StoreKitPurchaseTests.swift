import StoreKit
import StoreKitTest
import XCTest
@testable import Rabble

/// StoreKit 2 mechanics behind the Plans screen's purchase flow (issue
/// #483), driven directly against the local `Rabble.storekit` configuration
/// via `SKTestSession` — no App Store, sandbox tester or Bluesky sign-in
/// needed, so this is the one piece of the purchase flow this repository
/// can verify end-to-end in an automated run.
final class StoreKitPurchaseTests: XCTestCase {
    private var session: SKTestSession!

    override func setUpWithError() throws {
        session = try SKTestSession(configurationFileNamed: "Rabble")
        session.resetToDefaultState()
        session.disableDialogs = true
        session.clearTransactions()
    }

    override func tearDownWithError() throws {
        session.clearTransactions()
        session = nil
    }

    func testBothPlanProductsResolve() async throws {
        let products = try await Product.products(for: ["radio.rabble.plus.monthly", "radio.rabble.pro.monthly"])
        XCTAssertEqual(Set(products.map(\.id)), ["radio.rabble.plus.monthly", "radio.rabble.pro.monthly"])
    }

    func testPurchaseYieldsAVerifiedTransactionWithTheAccountToken() async throws {
        let products = try await Product.products(for: ["radio.rabble.plus.monthly"])
        guard let plus = products.first else { return XCTFail("product did not resolve") }

        let accountToken = UUID()
        let result = try await plus.purchase(options: [.appAccountToken(accountToken)])

        guard case .success(let verification) = result, case .verified(let transaction) = verification else {
            return XCTFail("expected a verified purchase, got \(result)")
        }
        XCTAssertEqual(transaction.productID, "radio.rabble.plus.monthly")
        XCTAssertEqual(transaction.appAccountToken, accountToken)
        XCTAssertFalse(verification.jwsRepresentation.isEmpty)
        await transaction.finish()
    }

    func testUpgradingToProReplacesThePlusEntitlement() async throws {
        let products = try await Product.products(for: ["radio.rabble.plus.monthly", "radio.rabble.pro.monthly"])
        guard let plus = products.first(where: { $0.id == "radio.rabble.plus.monthly" }),
              let pro = products.first(where: { $0.id == "radio.rabble.pro.monthly" }) else {
            return XCTFail("products did not resolve")
        }

        guard case .success(let plusVerification) = try await plus.purchase(), case .verified(let plusTransaction) = plusVerification else {
            return XCTFail("expected the Plus purchase to verify")
        }
        await plusTransaction.finish()

        guard case .success(let proVerification) = try await pro.purchase(), case .verified(let proTransaction) = proVerification else {
            return XCTFail("expected the Pro purchase to verify")
        }
        await proTransaction.finish()

        var productIds: [String] = []
        for await entitlement in Transaction.currentEntitlements {
            guard case .verified(let transaction) = entitlement else { continue }
            productIds.append(transaction.productID)
        }
        // One subscription group: upgrading to Pro ends the Plus entitlement.
        XCTAssertEqual(productIds, ["radio.rabble.pro.monthly"])
    }
}
