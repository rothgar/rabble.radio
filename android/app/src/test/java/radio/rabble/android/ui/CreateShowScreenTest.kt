package radio.rabble.android.ui

import java.time.LocalDateTime
import java.util.Locale
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CreateShowScreenTest {

    // formatDateTime (issue #498) used to hand-build "yyyy-MM-dd HH:mm", the
    // same English order and digits in every locale; it now follows the
    // locale's own date order, the way formatWhen in ShowScreen.kt does.

    private val scheduledAt = LocalDateTime.of(2026, 12, 25, 14, 0)

    @Test
    fun `formatDateTime follows each locale's own order and clock`() {
        val us = formatDateTime(scheduledAt, Locale.forLanguageTag("en-US"))
        val ja = formatDateTime(scheduledAt, Locale.forLanguageTag("ja-JP"))

        assertNotEquals("both locales read the same", us, ja)
        assertTrue("en-US was '$us', expected a 12-hour clock", Regex("2:00\\s?PM", RegexOption.IGNORE_CASE).containsMatchIn(us))
        assertTrue("ja-JP was '$ja', expected the year first", ja.startsWith("2026"))
    }
}
