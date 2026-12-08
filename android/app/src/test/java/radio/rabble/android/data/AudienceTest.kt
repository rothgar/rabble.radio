package radio.rabble.android.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The client-side audience helpers (issue #675), mirroring the web's
 * tests/lib/audience.test.ts for the parts the app needs: parsing a stored
 * audience into its OR'd modes, encoding a mode set back to the canonical
 * stored string, and the picker's tap-to-toggle behaviour.
 */
class AudienceTest {

    @Test
    fun `audienceModes is empty for public`() {
        assertEquals(emptyList<String>(), audienceModes("public"))
    }

    @Test
    fun `audienceModes parses a single mode`() {
        assertEquals(listOf("followers"), audienceModes("followers"))
        assertEquals(listOf("following"), audienceModes("following"))
        assertEquals(listOf("invited"), audienceModes("invited"))
    }

    @Test
    fun `audienceModes returns the selected modes in canonical order`() {
        assertEquals(listOf("followers", "invited"), audienceModes("invited,followers"))
        assertEquals(
            listOf("followers", "following", "invited"),
            audienceModes("invited,following,followers"),
        )
    }

    @Test
    fun `audienceModes ignores unknown modes`() {
        assertEquals(listOf("followers"), audienceModes("followers,unlisted"))
        assertEquals(listOf("followers"), audienceModes("public,followers"))
    }

    @Test
    fun `encodeAudienceModes is public for an empty set`() {
        assertEquals("public", encodeAudienceModes(emptyList()))
    }

    @Test
    fun `encodeAudienceModes sorts, de-duplicates and joins`() {
        assertEquals("followers,invited", encodeAudienceModes(listOf("invited", "followers")))
        assertEquals("followers", encodeAudienceModes(listOf("followers", "followers")))
        assertEquals(
            "followers,following,invited",
            encodeAudienceModes(listOf("invited", "following", "followers", "invited")),
        )
    }

    @Test
    fun `encodeAudienceModes drops unknown modes`() {
        assertEquals("followers", encodeAudienceModes(listOf("followers", "unlisted")))
    }

    @Test
    fun `audienceHasMode is true only for a mode in the set`() {
        assertTrue(audienceHasMode("followers,invited", "invited"))
        assertTrue(audienceHasMode("followers,invited", "followers"))
        assertFalse(audienceHasMode("followers,invited", "following"))
        assertFalse(audienceHasMode("public", "followers"))
    }

    @Test
    fun `audienceToggled adds a mode that is not selected`() {
        assertEquals("followers", audienceToggled("public", "followers"))
        assertEquals("followers,invited", audienceToggled("followers", "invited"))
    }

    @Test
    fun `audienceToggled removes a selected mode and falls back to public`() {
        assertEquals("invited", audienceToggled("followers,invited", "followers"))
        assertEquals("public", audienceToggled("followers", "followers"))
    }

    @Test
    fun `audienceToggled resets to public when public is tapped`() {
        assertEquals("public", audienceToggled("followers,invited", "public"))
        assertEquals("public", audienceToggled("public", "public"))
    }

    @Test
    fun `a canonical audience round-trips through parse and encode`() {
        for (a in listOf("public", "followers", "followers,invited", "followers,following,invited")) {
            assertEquals(a, encodeAudienceModes(audienceModes(a)))
        }
    }
}
