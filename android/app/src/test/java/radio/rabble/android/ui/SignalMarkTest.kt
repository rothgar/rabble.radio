package radio.rabble.android.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class SignalMarkTest {

    // signalArcScale/signalArcAlpha — the spring easing (SignalMotionSpec.OUT_EASING)
    // overshoots past 1, which the arc's own stroke scale should show, but alpha has to
    // clamp or a frame would try to paint beyond full strength.

    @Test
    fun `scale tracks progress and never goes negative`() {
        assertEquals(0f, signalArcScale(0f), 0f)
        assertEquals(0.58f, signalArcScale(0.58f), 0f)
        assertEquals(1.076f, signalArcScale(1.076f), 0.0001f)
        assertEquals(0f, signalArcScale(-0.2f), 0f)
    }

    @Test
    fun `alpha clamps to the 0-1 a frame can actually paint`() {
        assertEquals(0f, signalArcAlpha(0f), 0f)
        assertEquals(0.58f, signalArcAlpha(0.58f), 0f)
        assertEquals(1f, signalArcAlpha(1.076f), 0f)
        assertEquals(0f, signalArcAlpha(-0.2f), 0f)
    }

    // #438: a mark at rest must never show the bare dot — every moment settles at full.

    @Test
    fun `every moment rests at the full mark, never the bare dot`() {
        assertEquals(1f, signalArcRestingTarget(SignalMoment.Quiet), 0f)
        assertEquals(1f, signalArcRestingTarget(SignalMoment.Out), 0f)
        assertEquals(1f, signalArcRestingTarget(SignalMoment.In), 0f)
        assertEquals(1f, signalArcRestingTarget(SignalMoment.Reverse), 0f)
    }
}
