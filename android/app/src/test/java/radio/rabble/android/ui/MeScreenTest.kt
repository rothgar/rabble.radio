package radio.rabble.android.ui

import java.time.OffsetDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import radio.rabble.android.data.HostedRecording

/**
 * lastRecordedAt: the newest recording's start across a show's recordings,
 * as shown on the Me screen's hosted show cards.
 */
class MeScreenTest {

    private fun recording(startedAt: String) =
        HostedRecording(id = "rec-$startedAt", status = "available", startedAt = startedAt, endedAt = null, sizeBytes = null)

    @Test
    fun `no recordings means no last recorded date`() {
        assertNull(lastRecordedAt(emptyList()))
    }

    @Test
    fun `blank startedAt values are ignored`() {
        assertNull(lastRecordedAt(listOf(recording(""))))
        assertNull(lastRecordedAt(listOf(recording(""), recording("   "))))
    }

    @Test
    fun `unparseable dates are ignored, a valid one still wins`() {
        assertNull(lastRecordedAt(listOf(recording("not-a-date"))))
        assertEquals(
            OffsetDateTime.parse("2026-01-02T10:00:00Z"),
            lastRecordedAt(listOf(recording("not-a-date"), recording("2026-01-02T10:00:00Z"))),
        )
    }

    @Test
    fun `the newest recording wins across time zones`() {
        // 09:00-05:00 is 14:00Z, later than 12:00Z.
        assertEquals(
            OffsetDateTime.parse("2026-01-02T09:00:00-05:00"),
            lastRecordedAt(
                listOf(
                    recording("2026-01-02T12:00:00Z"),
                    recording("2026-01-02T09:00:00-05:00"),
                ),
            ),
        )
    }
}
