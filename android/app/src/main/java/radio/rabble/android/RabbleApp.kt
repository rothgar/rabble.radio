package radio.rabble.android

import android.app.Application
import android.os.Process
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import org.json.JSONObject
import radio.rabble.android.data.Diagnostics
import radio.rabble.android.data.RabbleApi
import radio.rabble.android.data.ServerStore
import radio.rabble.android.data.SessionStore
import java.io.File

class RabbleApp : Application() {
    /** The server the app talks to; [switchServer] changes it (issue #569). */
    @Volatile
    var baseUrl: String = BuildConfig.BASE_URL
        private set

    @Volatile private var apiInstance: RabbleApi? = null
    @Volatile private var sessionInstance: SessionStore? = null
    @Volatile private var builtForUrl: String? = null

    /** Shared across server switches so connection pools are not leaked. */
    private val httpClient = OkHttpClient()

    val api: RabbleApi
        get() = instance().first

    val session: SessionStore
        get() = instance().second

    /** Owns the live room's connection for as long as the process runs (issue #398): outlives any one screen. */
    val roomHolder: RoomHolder by lazy { RoomHolder(this) }

    override fun onCreate() {
        super.onCreate()
        baseUrl = ServerStore.fromContext(this).current
        installCrashHandler()
        sendPendingCrashReport()
        Reminders.ensureChannel(this)
        Reminders.schedule(this)
        PushRegistration.register(this)
    }

    /**
     * Repoints the app at [url] (issue #569): the push token is unregistered
     * from the current server, whose session cookie is then cleared, and the
     * token is re-registered on the new server if a session exists there.
     * The caller resets the UI (navigation, session version) afterwards.
     */
    fun switchServer(url: String) {
        if (url == baseUrl) return
        // Capture before switching: the deregister request runs on a
        // background dispatcher and must reach the old server.
        val oldApi = api
        PushRegistration.deregister(oldApi, session.cookieHeader())
        session.clearOwn()
        roomHolder.leave()
        baseUrl = url
        ServerStore.fromContext(this).set(url)
        if (session.hasSession()) PushRegistration.register(this)
    }

    /**
     * The api/session pair for [baseUrl], rebuilt when the server changes.
     * The fast path is a plain read; the rebuild is rare (a user-initiated
     * server switch) and happens under a lock.
     */
    private fun instance(): Pair<RabbleApi, SessionStore> {
        val a = apiInstance
        val s = sessionInstance
        if (a != null && s != null && builtForUrl == baseUrl) return a to s
        synchronized(this) {
            if (apiInstance == null || builtForUrl != baseUrl) {
                val s = SessionStore(baseUrl)
                val a = RabbleApi(baseUrl, s, httpClient)
                sessionInstance = s
                apiInstance = a
                builtForUrl = baseUrl
            }
            return apiInstance!! to sessionInstance!!
        }
    }

    private fun crashFile(): File = File(filesDir, "pending-crash.json")

    /**
     * The process is about to die, so the report is a plain synchronous file
     * write (no DB, no network) before handing off to the previous handler
     * so the crash still surfaces in logcat / Play Vitals as before.
     */
    private fun installCrashHandler() {
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            runCatching {
                val report = JSONObject()
                    .put("exceptionClass", throwable.javaClass.name)
                    .put("message", throwable.message ?: throwable.javaClass.name)
                    .put("stack", throwable.stackTraceToString())
                    .put("screen", Diagnostics.screen)
                crashFile().writeText(report.toString())
            }
            if (previous != null) {
                previous.uncaughtException(thread, throwable)
            } else {
                Process.killProcess(Process.myPid())
            }
        }
    }

    /**
     * Send a crash written on a prior run. All of this — including the
     * exists()/readText() check — runs off the main thread so a cold start
     * never blocks on disk. The file is deleted right after it's read, not
     * after the send attempt: if the app crashes again while the send is
     * still in flight, the new crash's write must land in a file this
     * coroutine no longer owns, or its own delete() would wipe out a report
     * it never read.
     */
    private fun sendPendingCrashReport() {
        CoroutineScope(Dispatchers.IO).launch {
            val file = crashFile()
            if (!file.exists()) return@launch
            val report = runCatching { JSONObject(file.readText()) }.getOrNull()
            file.delete()
            if (report == null) return@launch
            runCatching {
                api.reportCrash(
                    exceptionClass = report.optString("exceptionClass", "Unknown"),
                    message = report.optString("message", "crash"),
                    stack = report.optString("stack", ""),
                    screen = report.optString("screen", "launch"),
                )
            }
        }
    }
}
