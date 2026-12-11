package radio.rabble.android.ui

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.util.Log
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.Row
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.android.billingclient.api.ProductDetails
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import radio.rabble.android.R
import radio.rabble.android.data.ApiException
import radio.rabble.android.data.CurrentPlan
import radio.rabble.android.data.Diagnostics
import radio.rabble.android.data.PlanOption
import radio.rabble.android.data.PlayBilling
import radio.rabble.android.data.PlansInfo
import radio.rabble.android.data.RabbleApi
import radio.rabble.android.data.oldTokenForSwitch
import radio.rabble.android.data.replacesPlaySubscription

private val DISPLAY_ORDER = listOf("free", "plus", "pro")

// A 429 from the verify endpoint means the server is briefly rate-limited, not
// that the purchase failed. A buyer who has just paid must never see a failure
// for that, so the token is kept and retried on a back-off instead of surfaced
// as an error (issue #907).
private const val VERIFY_RETRY_DELAY_MS = 10_000L
private const val VERIFY_MAX_ATTEMPTS = 30

/**
 * Verify a Play purchase, retrying while the server rate-limits it (HTTP 429).
 * A 429 is a transient "try again shortly", so it is retried after a back-off
 * and [onRateLimited] is invoked to reassure the buyer; any other [ApiException]
 * is rethrown for the caller to surface. Returns whether the purchase was
 * verified, or false if the rate limit never lifted within the retry budget.
 */
private suspend fun RabbleApi.verifyPlayPurchaseWithRetry(
    purchaseToken: String,
    onRateLimited: () -> Unit,
): Boolean {
    var attempt = 0
    while (true) {
        try {
            verifyPlayPurchase(purchaseToken)
            return true
        } catch (e: ApiException) {
            if (e.status != 429) throw e
            if (attempt >= VERIFY_MAX_ATTEMPTS) return false
            onRateLimited()
            attempt++
            delay(VERIFY_RETRY_DELAY_MS)
        }
    }
}

sealed interface PlansState {
    data object Loading : PlansState
    data class Ready(val info: PlansInfo, val productDetails: Map<String, ProductDetails>) : PlansState
    data class Failed(val message: String) : PlansState
}

/**
 * Compare Free, Plus and Pro and subscribe through Google Play Billing
 * (issue #484), mirroring the web's /plans. Reachable from Me and from the
 * app's limit messages (WeeklyShowUsageNotice, the create-show schedule and
 * audience locks).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PlansScreen(api: RabbleApi, onBack: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val billing = remember { PlayBilling(context) }
    var state by remember { mutableStateOf<PlansState>(PlansState.Loading) }
    var purchasingPlan by remember { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }

    suspend fun load() {
        state = try {
            val info = api.plans()
            val ids = listOfNotNull(info.play.productIdPlus, info.play.productIdPro)
            val details = if (info.play.enabled) billing.queryProductDetails(ids) else emptyMap()
            PlansState.Ready(info, details)
        } catch (e: Exception) {
            PlansState.Failed(e.message ?: context.getString(R.string.plans_error_load))
        }
    }

    LaunchedEffect(Unit) {
        Diagnostics.screen = "plans"
        load()
    }

    LaunchedEffect(Unit) {
        billing.results.collect { result ->
            when (result) {
                is PlayBilling.Result.Purchased -> {
                    scope.launch {
                        try {
                            val verified = api.verifyPlayPurchaseWithRetry(result.purchaseToken) {
                                notice = context.getString(R.string.plans_plan_on_its_way)
                            }
                            if (verified) notice = null
                            load()
                        } catch (e: Exception) {
                            notice = e.message ?: context.getString(R.string.plans_purchase_error)
                        } finally {
                            purchasingPlan = null
                        }
                    }
                }
                PlayBilling.Result.Cancelled -> purchasingPlan = null
                is PlayBilling.Result.Failed -> {
                    purchasingPlan = null
                    notice = result.message
                }
            }
        }
    }

    DisposableEffect(Unit) {
        onDispose { billing.endConnection() }
    }

    fun subscribe(plan: PlanOption, details: ProductDetails, info: PlansInfo) {
        val activity = context as? Activity ?: return
        val accountId = info.play.accountId ?: return
        purchasingPlan = plan.plan
        notice = null
        scope.launch {
            // Log the decision inputs (never any token) so a failed in-place
            // replacement can be traced to a step on the next test run.
            Log.i("RabbleBilling", "plan switch: source=${info.current?.source} provider=${info.current?.provider} plan=${info.current?.plan}")
            // Fetch the device's active Play token only when the current plan is
            // a Play subscription; a fresh purchase has nothing to replace.
            val oldToken = if (replacesPlaySubscription(info.current)) {
                oldTokenForSwitch(info.current, billing.activeSubscriptionPurchaseToken())
            } else {
                null
            }
            billing.launchPurchaseFlow(activity, details, accountId, oldToken)
        }
    }

    Scaffold(
        containerColor = RabbleColors.Bg,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = RabbleColors.Bg),
                title = { Text(stringResource(R.string.plans_title), fontWeight = FontWeight.SemiBold) },
                navigationIcon = {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back)) }
                },
            )
        },
    ) { padding ->
        when (val s = state) {
            PlansState.Loading -> Loading()
            is PlansState.Failed -> ErrorPanel(s.message) { scope.launch { load() } }
            is PlansState.Ready -> Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.TopCenter) {
                Column(
                    Modifier.fillMaxWidth().widthIn(max = ContentMaxWidth).verticalScroll(rememberScrollState()).padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    Text(stringResource(R.string.plans_description), color = RabbleColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
                    notice?.let {
                        Text(it, color = RabbleColors.LiveText, style = MaterialTheme.typography.bodyMedium)
                    }
                    DISPLAY_ORDER.forEach { planId ->
                        val plan = s.info.plans.firstOrNull { it.plan == planId } ?: return@forEach
                        PlanCard(
                            plan = plan,
                            current = s.info.current,
                            productDetails = plan.productIdFor(s.info)?.let { s.productDetails[it] },
                            playEnabled = s.info.play.enabled,
                            purchasing = purchasingPlan == plan.plan,
                            onSubscribe = { details -> subscribe(plan, details, s.info) },
                        )
                    }
                    ManageSubscriptionCard(s.info)
                }
            }
        }
    }
}

/** The Play product id a plan row maps to, if any (Free has none). */
private fun PlanOption.productIdFor(info: PlansInfo): String? = when (plan) {
    "plus" -> info.play.productIdPlus
    "pro" -> info.play.productIdPro
    else -> null
}

@Composable
private fun PlanCard(
    plan: PlanOption,
    current: CurrentPlan?,
    productDetails: ProductDetails?,
    playEnabled: Boolean,
    purchasing: Boolean,
    onSubscribe: (ProductDetails) -> Unit,
) {
    val isCurrent = current?.plan == plan.plan
    val limits = plan.limits
    Card {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(plan.displayName, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                if (isCurrent) {
                    Text(stringResource(R.string.plans_current_badge), color = RabbleColors.Accent2Dark, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
                }
            }
            Text(
                if (plan.priceCents == 0) stringResource(R.string.plans_free_price) else stringResource(R.string.plans_price_monthly, plan.priceCents / 100.0),
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
            )
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    if (limits.maxListeners == null) stringResource(R.string.plans_no_listener_cap)
                    else pluralStringResourceCompat(limits.maxListeners),
                    color = RabbleColors.TextSecondary,
                    style = MaterialTheme.typography.bodySmall,
                )
                Text(
                    if (limits.maxStageSize == null) stringResource(R.string.plans_no_stage_cap)
                    else stringResource(R.string.plans_on_stage_count, limits.maxStageSize),
                    color = RabbleColors.TextSecondary,
                    style = MaterialTheme.typography.bodySmall,
                )
                Text(
                    if (limits.maxShowMinutes == null) stringResource(R.string.plans_unlimited_show_length)
                    else stringResource(R.string.plans_min_shows, limits.maxShowMinutes),
                    color = RabbleColors.TextSecondary,
                    style = MaterialTheme.typography.bodySmall,
                )
                if (limits.canRecord) {
                    Text(stringResource(R.string.plans_recording), color = RabbleColors.TextSecondary, style = MaterialTheme.typography.bodySmall)
                }
                if (limits.hasPodcastFeed) {
                    Text(stringResource(R.string.plans_podcast_feed), color = RabbleColors.TextSecondary, style = MaterialTheme.typography.bodySmall)
                }
            }
            if (plan.plan != "free" && playEnabled && !isCurrent && productDetails != null && current?.provider != "stripe" && current?.provider != "app_store") {
                val alreadyPaid = current?.plan == "plus" || current?.plan == "pro"
                Button(
                    onClick = { onSubscribe(productDetails) },
                    enabled = !purchasing,
                    modifier = Modifier.fillMaxWidth().height(48.dp),
                ) {
                    if (purchasing) {
                        CircularProgressIndicator(modifier = Modifier.height(20.dp), color = RabbleColors.TextOnAccent)
                    } else {
                        Text(
                            if (alreadyPaid) stringResource(R.string.plans_switch_to, plan.displayName)
                            else stringResource(R.string.plans_subscribe_to, plan.displayName)
                        )
                    }
                }
            }
        }
    }
}

/** maxListeners is always a count, so the shared `listener_count` plural reads naturally here too. */
@Composable
private fun pluralStringResourceCompat(count: Int): String =
    pluralStringResource(R.plurals.listener_count, count, count)

@Composable
private fun ManageSubscriptionCard(info: PlansInfo) {
    val context = LocalContext.current
    val current = info.current ?: return
    if (current.source != "subscription") return
    when (current.provider) {
        "stripe" -> Card {
            Text(stringResource(R.string.plans_manage_on_web), color = RabbleColors.TextSecondary, style = MaterialTheme.typography.bodySmall)
        }
        "app_store" -> Card {
            Text(stringResource(R.string.plans_manage_on_app_store), color = RabbleColors.TextSecondary, style = MaterialTheme.typography.bodySmall)
        }
        "play" -> Card {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.plans_billing_title), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                Button(
                    onClick = {
                        val productId = if (current.plan == "pro") info.play.productIdPro else info.play.productIdPlus
                        val url = "https://play.google.com/store/account/subscriptions?sku=$productId&package=${context.packageName}"
                        try {
                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                        } catch (e: ActivityNotFoundException) {
                            // No Play Store app on this device; nothing more to do.
                        }
                    },
                    modifier = Modifier.fillMaxWidth().height(48.dp),
                ) {
                    Text(stringResource(R.string.plans_manage_subscription))
                }
            }
        }
    }
}
