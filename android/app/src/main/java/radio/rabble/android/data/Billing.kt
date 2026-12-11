package radio.rabble.android.data

import android.app.Activity
import android.content.Context
import android.util.Log
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

/**
 * Thin wrapper around Google Play Billing (issue #484): connect, look up the
 * Plus/Pro subscription products, launch the purchase/plan-change flow, and
 * surface whatever PurchasesUpdatedListener reports back through [results].
 *
 * Acknowledgment never happens here: Play requires a purchase to be
 * acknowledged within three days or it auto-refunds, but the server does
 * that itself (POST /api/subscriptions/play/verify, after it has verified
 * the purchase against the Android Publisher API) — so a purchase a
 * subscriber made on a device that then lost its network before sending the
 * token never gets permanently acknowledged on nothing.
 */
/**
 * Play Billing 7+ throws from build() unless one-time products are enabled,
 * even though this app only sells subscriptions.
 */
internal fun pendingPurchasesParams(): PendingPurchasesParams =
    PendingPurchasesParams.newBuilder().enableOneTimeProducts().build()

/**
 * True when [current] is a Play subscription, i.e. a new purchase should
 * replace it in place rather than run alongside it as a second subscription.
 */
internal fun replacesPlaySubscription(current: CurrentPlan?): Boolean =
    current?.source == "subscription" && current?.provider == "play"

/**
 * The old purchase token to hand to [PlayBilling.launchPurchaseFlow] so Play
 * replaces the viewer's current Play subscription in place instead of adding a
 * second one alongside it.
 *
 * Returns [deviceToken] — the active Play purchase token on this device, from
 * [PlayBilling.activeSubscriptionPurchaseToken] — only when [current] is a Play
 * subscription (source "subscription", provider "play"). Every other case (no
 * plan, a gift, a Stripe or App Store plan) is a fresh purchase and returns
 * null.
 */
internal fun oldTokenForSwitch(current: CurrentPlan?, deviceToken: String?): String? =
    if (replacesPlaySubscription(current)) deviceToken else null

class PlayBilling(context: Context) {
    sealed interface Result {
        data class Purchased(val purchaseToken: String, val productId: String) : Result
        data object Cancelled : Result
        data class Failed(val message: String) : Result
    }

    private val updates = Channel<Result>(capacity = Channel.BUFFERED)
    val results: Flow<Result> = updates.receiveAsFlow()

    private val client = BillingClient.newBuilder(context.applicationContext)
        .setListener { billingResult, purchases ->
            when (billingResult.responseCode) {
                BillingClient.BillingResponseCode.OK -> {
                    val purchase = purchases?.firstOrNull()
                    if (purchase == null) {
                        updates.trySend(Result.Failed("No purchase returned."))
                    } else {
                        updates.trySend(Result.Purchased(purchase.purchaseToken, purchase.products.firstOrNull() ?: ""))
                    }
                }
                BillingClient.BillingResponseCode.USER_CANCELED -> updates.trySend(Result.Cancelled)
                else -> updates.trySend(Result.Failed(billingResult.debugMessage))
            }
        }
        .enablePendingPurchases(pendingPurchasesParams())
        .build()

    private var connected = false

    private suspend fun ensureConnected() {
        if (connected) return
        suspendCancellableCoroutine { cont ->
            client.startConnection(object : BillingClientStateListener {
                override fun onBillingSetupFinished(billingResult: BillingResult) {
                    connected = billingResult.responseCode == BillingClient.BillingResponseCode.OK
                    if (cont.isActive) cont.resume(Unit)
                }

                override fun onBillingServiceDisconnected() {
                    connected = false
                }
            })
        }
    }

    /** The subscription products' current ProductDetails (price, offer tokens). Unknown ids are dropped. */
    suspend fun queryProductDetails(productIds: List<String>): Map<String, ProductDetails> {
        if (productIds.isEmpty()) return emptyMap()
        ensureConnected()
        val products = productIds.map {
            QueryProductDetailsParams.Product.newBuilder()
                .setProductId(it)
                .setProductType(BillingClient.ProductType.SUBS)
                .build()
        }
        val params = QueryProductDetailsParams.newBuilder().setProductList(products).build()
        return suspendCancellableCoroutine { cont ->
            client.queryProductDetailsAsync(params) { _, result ->
                if (cont.isActive) cont.resume(result.productDetailsList.associateBy { it.productId })
            }
        }
    }

    /**
     * The purchase token behind whichever of our subscriptions is currently active on this
     * device, for [launchPurchaseFlow]'s [oldPurchaseToken] when switching plans in place —
     * Play's own billing flow needs this from the device, not from our server.
     */
    suspend fun activeSubscriptionPurchaseToken(): String? {
        ensureConnected()
        val params = QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.SUBS).build()
        return suspendCancellableCoroutine { cont ->
            client.queryPurchasesAsync(params) { _, purchases ->
                val token = purchases.firstOrNull { it.purchaseState == Purchase.PurchaseState.PURCHASED }?.purchaseToken
                // Log presence only, never the token itself (issue #913).
                Log.i("RabbleBilling", "queryPurchasesAsync: ${if (token != null) "active purchase present" else "no active purchase"} (${purchases.size} returned)")
                if (cont.isActive) cont.resume(token)
            }
        }
    }

    /**
     * Start a purchase, or (with [oldPurchaseToken]) change an existing subscription's plan in
     * place — the same upgrade/downgrade the web's changeSubscriptionPlan does, just through
     * Play's own replacement instead of Stripe's proration. [obfuscatedAccountId] is this
     * viewer's Play account id (RabbleApi.plans()'s play.accountId), so the purchase verify
     * route can map the resulting purchase token back to their did.
     */
    suspend fun launchPurchaseFlow(
        activity: Activity,
        productDetails: ProductDetails,
        obfuscatedAccountId: String,
        oldPurchaseToken: String? = null,
    ) {
        ensureConnected()
        val offerToken = productDetails.subscriptionOfferDetails?.firstOrNull()?.offerToken
        if (offerToken == null) {
            updates.trySend(Result.Failed("No subscription offer available."))
            return
        }
        val productDetailsParams = BillingFlowParams.ProductDetailsParams.newBuilder()
            .setProductDetails(productDetails)
            .setOfferToken(offerToken)
            .build()
        val builder = BillingFlowParams.newBuilder()
            .setProductDetailsParamsList(listOf(productDetailsParams))
            .setObfuscatedAccountId(obfuscatedAccountId)
        if (oldPurchaseToken != null) {
            Log.i("RabbleBilling", "launchPurchaseFlow: replacing existing subscription (old token present)")
            builder.setSubscriptionUpdateParams(
                BillingFlowParams.SubscriptionUpdateParams.newBuilder()
                    .setOldPurchaseToken(oldPurchaseToken)
                    .setSubscriptionReplacementMode(BillingFlowParams.SubscriptionUpdateParams.ReplacementMode.CHARGE_PRORATED_PRICE)
                    .build()
            )
        } else {
            Log.i("RabbleBilling", "launchPurchaseFlow: fresh purchase (no old token)")
        }
        val result = client.launchBillingFlow(activity, builder.build())
        if (result.responseCode != BillingClient.BillingResponseCode.OK) {
            updates.trySend(Result.Failed(result.debugMessage))
        }
    }

    fun endConnection() {
        client.endConnection()
    }
}
