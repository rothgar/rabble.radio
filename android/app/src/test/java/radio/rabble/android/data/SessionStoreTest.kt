package radio.rabble.android.data

import android.webkit.CookieManager
import io.mockk.mockk
import io.mockk.verify
import org.junit.Test

class SessionStoreTest {

    @Test
    fun `clearOwn expires only this servers session cookie`() {
        val manager = mockk<CookieManager>(relaxed = true)
        val store = SessionStore("https://rabble.radio", manager)

        store.clearOwn()

        verify(exactly = 1) {
            manager.setCookie(
                "https://rabble.radio/",
                "bs_spaces_session=; Expires=Wed, 01 Jan 1970 00:00:00 GMT",
            )
        }
        verify(exactly = 1) { manager.flush() }
    }
}
