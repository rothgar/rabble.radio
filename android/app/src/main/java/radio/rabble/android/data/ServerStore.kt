package radio.rabble.android.data

import android.content.Context
import android.content.SharedPreferences
import radio.rabble.android.BuildConfig

/**
 * The server the app talks to (issue #569). Defaults to the build-time
 * [BuildConfig.BASE_URL]; the hidden switch on the About screen can point
 * the app at either live server, and the choice persists across restarts.
 */
class ServerStore(private val prefs: SharedPreferences) {
    /** The active server: the persisted choice, or the build default. */
    val current: String
        get() = prefs.getString(KEY, null) ?: BuildConfig.BASE_URL

    fun set(url: String) {
        prefs.edit().putString(KEY, url).apply()
    }

    companion object {
        const val RADIO = "https://rabble.radio"
        const val RODEO = "https://rabble.rodeo"

        /** The two servers the switch offers, in display order. */
        val SERVERS = listOf(RADIO, RODEO)

        private const val PREFS = "rabble"
        private const val KEY = "server"

        fun fromContext(context: Context): ServerStore =
            ServerStore(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE))
    }
}
