package radio.rabble.android.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BillingTest {
    @Test
    fun pendingPurchasesParamsBuildsWithoutThrowing() {
        // Without enableOneTimeProducts() Play Billing throws here, and the Plans screen crashed on open.
        assertNotNull(pendingPurchasesParams())
    }

    @Test
    fun `a Play subscriber's switch passes the old token`() {
        // A viewer whose current plan is a Play subscription (e.g. DJ/plus via
        // Play) must have their active Play purchase token passed through so
        // Play replaces it in place instead of adding a second subscription.
        val dj = CurrentPlan(plan = "plus", source = "subscription", provider = "play")
        assertTrue(replacesPlaySubscription(dj))
        assertEquals("tok_dj", oldTokenForSwitch(dj, "tok_dj"))
    }

    @Test
    fun `a non-Play switch passes no old token`() {
        // Stripe and App Store subscribers, gift plans, and signed-out viewers
        // all start a fresh purchase with nothing to replace.
        assertNull(oldTokenForSwitch(CurrentPlan("pro", "subscription", "stripe"), "tok"))
        assertNull(oldTokenForSwitch(CurrentPlan("plus", "subscription", "app_store"), "tok"))
        assertNull(oldTokenForSwitch(CurrentPlan("plus", "gift", null), "tok"))
        assertNull(oldTokenForSwitch(null, "tok"))
        assertFalse(replacesPlaySubscription(CurrentPlan("pro", "subscription", "stripe")))
        assertFalse(replacesPlaySubscription(null))
    }
}
