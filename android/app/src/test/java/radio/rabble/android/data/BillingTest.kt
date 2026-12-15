package radio.rabble.android.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class BillingTest {
    @Test
    fun pendingPurchasesParamsBuildsWithoutThrowing() {
        // Without enableOneTimeProducts() Play Billing throws here, and the Plans screen crashed on open.
        assertNotNull(pendingPurchasesParams())
    }

    @Test
    fun `an active Play purchase is always replaced in place`() {
        // Whatever the server reports as the current plan, an active Play
        // purchase on the device is replaced in place, never run alongside a
        // second subscription. This holds for a Play sub itself and for the
        // plans that can outrank it without cancelling it (admin, a gift, a
        // Stripe or App Store plan, or a signed-out viewer).
        assertEquals("tok", oldTokenForSwitch(CurrentPlan("plus", "subscription", "play"), "tok"))
        assertEquals("tok", oldTokenForSwitch(CurrentPlan("admin", "free", null), "tok"))
        assertEquals("tok", oldTokenForSwitch(CurrentPlan("plus", "gift", null), "tok"))
        assertEquals("tok", oldTokenForSwitch(CurrentPlan("free", "free", null), "tok"))
        assertEquals("tok", oldTokenForSwitch(CurrentPlan("pro", "subscription", "stripe"), "tok"))
        assertEquals("tok", oldTokenForSwitch(CurrentPlan("plus", "subscription", "app_store"), "tok"))
        assertEquals("tok", oldTokenForSwitch(null, "tok"))
    }

    @Test
    fun `no old token when the device has no active Play purchase`() {
        // With no active Play purchase on the device there is nothing to
        // replace, so a fresh purchase is started (null old token).
        assertNull(oldTokenForSwitch(CurrentPlan("plus", "subscription", "play"), null))
        assertNull(oldTokenForSwitch(CurrentPlan("admin", "free", null), null))
        assertNull(oldTokenForSwitch(null, null))
    }
}
