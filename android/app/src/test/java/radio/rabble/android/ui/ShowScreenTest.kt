package radio.rabble.android.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class ShowScreenTest {

    // reactionMotion

    @Test
    fun `reactionMotion pops in, holds, then fades across progress`() {
        assertEquals(0f, reactionMotion(0f, reduceMotion = false).alpha, 0.001f)
        assertEquals(1f, reactionMotion(0.3f, reduceMotion = false).alpha, 0.001f)
        assertEquals(0f, reactionMotion(1f, reduceMotion = false).alpha, 0.001f)
    }

    @Test
    fun `reactionMotion scales down from an oversized pop-in to rest`() {
        assertEquals(1.35f, reactionMotion(0f, reduceMotion = false).scale, 0.001f)
        assertEquals(1f, reactionMotion(0.15f, reduceMotion = false).scale, 0.001f)
        assertEquals(0.95f, reactionMotion(1f, reduceMotion = false).scale, 0.001f)
    }

    @Test
    fun `reactionMotion carries progress as the rise and drift fraction`() {
        assertEquals(0.4f, reactionMotion(0.4f, reduceMotion = false).motion, 0.001f)
    }

    @Test
    fun `reactionMotion holds full strength and stays put with reduced motion`() {
        for (p in listOf(0f, 0.3f, 1f)) {
            val motion = reactionMotion(p, reduceMotion = true)
            assertEquals(1f, motion.alpha, 0.001f)
            assertEquals(1f, motion.scale, 0.001f)
            assertEquals(0f, motion.motion, 0.001f)
        }
    }
}
