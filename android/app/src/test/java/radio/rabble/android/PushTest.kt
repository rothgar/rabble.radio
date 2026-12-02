package radio.rabble.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PushTest {

    @Test
    fun `maps a message's data and notification block to a show notification`() {
        val shown = showNotificationFrom(
            data = mapOf("showId" to "show-1", "url" to "https://rabble.radio/show/show-1"),
            notificationTitle = "Ship It Friday is on air",
            notificationBody = "Alice just went live on Rabble Radio.",
        )

        assertEquals("show-1", shown?.showId)
        assertEquals("Ship It Friday is on air", shown?.title)
        assertEquals("Alice just went live on Rabble Radio.", shown?.body)
    }

    @Test
    fun `a message with no showId in data is not ours to show`() {
        val shown = showNotificationFrom(
            data = mapOf("url" to "https://rabble.radio"),
            notificationTitle = "Something",
            notificationBody = "Something else",
        )

        assertNull(shown)
    }

    @Test
    fun `a message with no notification title is not ours to show`() {
        val shown = showNotificationFrom(
            data = mapOf("showId" to "show-1"),
            notificationTitle = null,
            notificationBody = "Alice just went live on Rabble Radio.",
        )

        assertNull(shown)
    }

    @Test
    fun `a missing notification body defaults to blank rather than throwing`() {
        val shown = showNotificationFrom(
            data = mapOf("showId" to "show-1"),
            notificationTitle = "Ship It Friday is on air",
            notificationBody = null,
        )

        assertEquals("", shown?.body)
    }
}
