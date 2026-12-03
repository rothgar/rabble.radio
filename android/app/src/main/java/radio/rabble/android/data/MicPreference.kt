package radio.rabble.android.data

import android.content.Context

/**
 * The host's last deliberate mic choice, persisted locally so joining a show
 * doesn't auto-unmute every time (issue #449; the mobile analog of web's
 * `rabble-mic`, `src/lib/mic-preference.ts`).
 */
object MicPreference {
    private const val PREFS = "rabble"
    private const val KEY = "mic_enabled"

    fun isEnabled(context: Context): Boolean =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY, true)

    fun setEnabled(context: Context, enabled: Boolean) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY, enabled).apply()
    }
}
