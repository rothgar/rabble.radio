package radio.rabble.android.data

import android.content.SharedPreferences
import org.junit.Assert.assertEquals
import org.junit.Test
import radio.rabble.android.BuildConfig

class ServerStoreTest {

    @Test
    fun `defaults to the build base url when nothing is stored`() {
        val store = ServerStore(FakeSharedPreferences())
        assertEquals(BuildConfig.BASE_URL, store.current)
    }

    @Test
    fun `persists the chosen server`() {
        val store = ServerStore(FakeSharedPreferences())
        store.set(ServerStore.RODEO)
        assertEquals(ServerStore.RODEO, store.current)
        store.set(ServerStore.RADIO)
        assertEquals(ServerStore.RADIO, store.current)
    }

    @Test
    fun `switching servers replaces the previous choice`() {
        val store = ServerStore(FakeSharedPreferences())
        store.set(ServerStore.RODEO)
        store.set(ServerStore.RADIO)
        assertEquals(ServerStore.RADIO, store.current)
    }

    @Test
    fun `ignores a stored value that is not a known server`() {
        val store = ServerStore(FakeSharedPreferences())
        store.set("https://not-a-rabble-server.example")
        assertEquals(BuildConfig.BASE_URL, store.current)
    }

    /** Just enough of SharedPreferences for [ServerStore]. */
    private class FakeSharedPreferences : SharedPreferences {
        private val values = mutableMapOf<String, Any?>()
        private val removed = Any()

        override fun getAll(): MutableMap<String, *> = values.toMutableMap()
        override fun getString(key: String?, defValue: String?): String? = values[key] as? String ?: defValue
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? = null
        override fun getInt(key: String?, defValue: Int): Int = values[key] as? Int ?: defValue
        override fun getLong(key: String?, defValue: Long): Long = values[key] as? Long ?: defValue
        override fun getFloat(key: String?, defValue: Float): Float = values[key] as? Float ?: defValue
        override fun getBoolean(key: String?, defValue: Boolean): Boolean = values[key] as? Boolean ?: defValue
        override fun contains(key: String?): Boolean = values.containsKey(key)
        override fun edit(): SharedPreferences.Editor = Editor()
        override fun registerOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) {}
        override fun unregisterOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) {}

        private inner class Editor : SharedPreferences.Editor {
            private val edits = mutableMapOf<String, Any?>()

            override fun putString(key: String?, value: String?): SharedPreferences.Editor = put(key, value)
            override fun putStringSet(key: String?, values: MutableSet<String>?): SharedPreferences.Editor = put(key, values)
            override fun putInt(key: String?, value: Int): SharedPreferences.Editor = put(key, value)
            override fun putLong(key: String?, value: Long): SharedPreferences.Editor = put(key, value)
            override fun putFloat(key: String?, value: Float): SharedPreferences.Editor = put(key, value)
            override fun putBoolean(key: String?, value: Boolean): SharedPreferences.Editor = put(key, value)
            override fun remove(key: String?): SharedPreferences.Editor =
                apply { edits[key!!] = this@FakeSharedPreferences.removed }

            override fun clear(): SharedPreferences.Editor =
                apply {
                    this@FakeSharedPreferences.values.clear()
                    edits.clear()
                }

            override fun commit(): Boolean {
                apply()
                return true
            }

            override fun apply() {
                for ((key, value) in edits) {
                    if (value === this@FakeSharedPreferences.removed) {
                        this@FakeSharedPreferences.values.remove(key)
                    } else {
                        this@FakeSharedPreferences.values[key] = value
                    }
                }
                edits.clear()
            }

            private fun put(key: String?, value: Any?): SharedPreferences.Editor =
                apply { edits[key!!] = value }
        }
    }
}
