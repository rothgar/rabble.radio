import StoreKit
import SwiftUI

/// The Ko-fi support page, mirroring the web /plans support link.
private let kofiSupportURL = URL(string: "https://ko-fi.com/jgarr")!

/// Plan limits, display names and the viewer's current plan, reachable from
/// the profile and from the app's limit messages. The limits
/// table lives only on the server: this screen only renders what
/// `GET /api/subscriptions/status` sends. Purchasing is StoreKit 2 in one
/// subscription group (Plus and Pro are levels of the same group, so buying
/// one while on the other is an upgrade/downgrade, not a second
/// subscription); a viewer already subscribed through Stripe or Play sees
/// their plan and where to manage it instead of a purchase button.
struct PlansView: View {
    @EnvironmentObject private var env: AppEnvironment
    @State private var status: SubscriptionStatusResponse?
    @State private var products: [String: Product] = [:]
    @State private var error: String?
    @State private var purchasingProductId: String?
    @State private var restoring = false
    @State private var actionError: String?
    @State private var transactionListener: Task<Void, Never>?

    var body: some View {
        Group {
            if let status {
                content(status)
            } else if let error {
                ErrorPanel(message: error) { await load() }
            } else {
                Loading()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(RabbleColors.bg.ignoresSafeArea())
        .navigationTitle("Plans")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .onAppear {
            Diagnostics.screen = "plans"
            startTransactionListener()
        }
        .onDisappear {
            transactionListener?.cancel()
            transactionListener = nil
        }
    }

    private func load() async {
        await reconcileCurrentEntitlements()
        do {
            let status = try await env.api.subscriptionStatus()
            self.status = status
            error = nil
            await loadProducts(status)
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func loadProducts(_ status: SubscriptionStatusResponse) async {
        let ids = [status.plans.plus.appStoreProductId, status.plans.pro.appStoreProductId].compactMap { $0 }
        guard !ids.isEmpty, let fetched = try? await Product.products(for: ids) else { return }
        products = Dictionary(uniqueKeysWithValues: fetched.map { ($0.id, $0) })
    }

    @ViewBuilder
    private func content(_ status: SubscriptionStatusResponse) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                Text("Plans").font(RabbleFont.style(.largeTitle, .bold))
                Text("Limits apply per show and reset every week.")
                    .foregroundStyle(RabbleColors.textSecondary)
                if let current = status.current, current.isManagedElsewhere {
                    manageElsewhereCard(current)
                }
                planCard(tier: "free", info: status.plans.free, status: status)
                planCard(tier: "plus", info: status.plans.plus, status: status)
                planCard(tier: "pro", info: status.plans.pro, status: status)
                kofiSupport
                if let actionError {
                    Text(actionError).font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.liveText)
                }
                if status.appStoreEnabled {
                    Button(restoring ? "Restoring…" : "Restore purchases") { restore() }
                        .buttonStyle(.bordered)
                        .disabled(restoring || purchasingProductId != nil)
                        .wideButton()
                }
            }
            .frame(maxWidth: contentMaxWidth)
            .padding(16)
            .frame(maxWidth: .infinity)
        }
        .refreshable { await load() }
    }

    private func manageElsewhereCard(_ current: CurrentSubscriptionInfo) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("You're on the \(current.plan.capitalized) plan").font(RabbleFont.style(.headline))
            Text(current.provider == "stripe"
                 ? "Manage this subscription on rabble.radio."
                 : "Manage this subscription in Google Play.")
                .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary)
        }
        .card()
    }

    /// The Ko-fi support block, mirroring the web /plans support note: a quiet
    /// line for people who'd rather support than subscribe, with a link out to
    /// Ko-fi. Shown below the plan cards.
    private var kofiSupport: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Prefer not to subscribe? You can still support Rabble directly.")
                .font(RabbleFont.style(.caption))
                .foregroundStyle(RabbleColors.textSecondary)
            Link("Support on Ko-fi", destination: kofiSupportURL)
                .font(RabbleFont.style(.body))
                .foregroundStyle(RabbleColors.accent2Dark)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
    }

    @ViewBuilder
    private func planCard(tier: String, info: PlanInfo, status: SubscriptionStatusResponse) -> some View {
        let isCurrent = (status.current?.plan ?? "free") == tier
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                Text(info.displayName.isEmpty ? tier.capitalized : info.displayName)
                    .font(RabbleFont.style(.headline))
                Spacer()
                if isCurrent { Pill(text: Text("Current plan")) }
            }
            Text(info.priceCents == 0 ? "Free" : "$\(info.priceCents / 100).\(String(format: "%02d", info.priceCents % 100))/mo")
                .font(RabbleFont.style(.title3, .semibold))
            VStack(alignment: .leading, spacing: 2) {
                limitLine("Listeners", info.maxListeners)
                limitLine("On stage", info.maxStageSize)
                limitLine("Minutes per show", info.maxShowMinutes)
                limitLine("Shows per week", info.maxShowsPerWeek)
                if info.canRecord {
                    Text("Recording").font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary)
                }
                if info.hasPodcastFeed {
                    Text("Podcast feed").font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary)
                }
            }
            if !isCurrent, status.appStoreEnabled, status.current?.isManagedElsewhere != true,
               let productId = info.appStoreProductId {
                purchaseButton(productId: productId)
            }
        }
        .card()
    }

    private func limitLine(_ label: String, _ value: Int?) -> some View {
        Text(value == nil ? "\(label): unlimited" : "\(label): \(value!)")
            .font(RabbleFont.style(.caption))
            .foregroundStyle(RabbleColors.textSecondary)
    }

    @ViewBuilder
    private func purchaseButton(productId: String) -> some View {
        let product = products[productId]
        Button {
            purchase(productId: productId)
        } label: {
            Text(purchasingProductId == productId ? "Purchasing…" : (product.map { "Subscribe · \($0.displayPrice)/mo" } ?? "Subscribe"))
        }
        .buttonStyle(.borderedProminent)
        .disabled(product == nil || purchasingProductId != nil || restoring)
        .wideButton()
    }

    private func purchase(productId: String) {
        guard let product = products[productId] else { return }
        purchasingProductId = productId
        actionError = nil
        Task {
            do {
                let token = try await env.api.appStoreAccountToken()
                guard let accountToken = UUID(uuidString: token) else {
                    throw APIError(status: 0, code: "bad_token", message: String(localized: "Could not start the purchase."))
                }
                let result = try await product.purchase(options: [.appAccountToken(accountToken)])
                switch result {
                case .success(let verification):
                    try await submit(verification)
                    await load()
                case .userCancelled:
                    break
                case .pending:
                    actionError = String(localized: "Your purchase is awaiting approval.")
                @unknown default:
                    break
                }
            } catch {
                actionError = error.localizedDescription
            }
            purchasingProductId = nil
        }
    }

    private func submit(_ verification: VerificationResult<StoreKit.Transaction>) async throws {
        guard case .verified(let transaction) = verification else {
            throw APIError(status: 0, code: "unverified_transaction", message: String(localized: "Apple could not verify this purchase."))
        }
        try await env.api.verifyAppStoreTransaction(signedTransaction: verification.jwsRepresentation)
        await transaction.finish()
    }

    private func restore() {
        guard !restoring else { return }
        restoring = true
        actionError = nil
        Task {
            do {
                try await AppStore.sync()
                await reconcileCurrentEntitlements()
                await load()
            } catch {
                actionError = error.localizedDescription
            }
            restoring = false
        }
    }

    /// Submits every subscription StoreKit already has on file for this
    /// device, so a reinstall or a fresh sign-in (not just the explicit
    /// "Restore purchases" button) picks its plan back up without a new
    /// purchase. Best-effort: a failed submission here doesn't block
    /// loading the rest of the screen.
    private func reconcileCurrentEntitlements() async {
        for await result in StoreKit.Transaction.currentEntitlements {
            guard case .verified(let transaction) = result, transaction.productType == .autoRenewable else { continue }
            try? await env.api.verifyAppStoreTransaction(signedTransaction: result.jwsRepresentation)
        }
    }

    /// Transactions StoreKit delivers while this screen is open (a renewal,
    /// a billing-retry resolution, a purchase made on another device).
    private func startTransactionListener() {
        guard transactionListener == nil else { return }
        transactionListener = Task {
            for await update in StoreKit.Transaction.updates {
                guard case .verified(let transaction) = update else { continue }
                try? await env.api.verifyAppStoreTransaction(signedTransaction: update.jwsRepresentation)
                await transaction.finish()
                await load()
            }
        }
    }
}
