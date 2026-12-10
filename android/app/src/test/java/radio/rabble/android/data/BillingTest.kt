package radio.rabble.android.data

import org.junit.Assert.assertNotNull
import org.junit.Test

class BillingTest {
    @Test
    fun pendingPurchasesParamsBuildsWithoutThrowing() {
        // Without enableOneTimeProducts() Play Billing throws here, and the Plans screen crashed on open.
        assertNotNull(pendingPurchasesParams())
    }
}
