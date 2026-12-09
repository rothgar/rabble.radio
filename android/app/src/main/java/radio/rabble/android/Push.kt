package radio.rabble.android

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkRequest
import androidx.work.WorkerParameters
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import radio.rabble.android.data.Diagnostics
import radio.rabble.android.data.RabbleApi
import radio.rabble.android.data.SessionStore
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * FCM device registration (#375), under the push fan-out #374 added on the
 * server. The WorkManager poll in Reminders.kt stays as the fallback; the
 * server marks a reminder notified when it pushes, so the poll simply finds
 * nothing due once this is working.
 */
object PushRegistration {
    private const val RETRY_WORK_NAME = "push-token-register-retry"

    /** App start and token rotation: register when a session exists, never blocking the UI. */
    fun register(context: Context) {
        val app = context.applicationContext as? RabbleApp ?: return
        if (!app.session.hasSession()) return
        CoroutineScope(Dispatchers.IO).launch {
            runCatching { registerNow(app) }.onFailure { e ->
                Diagnostics.event("push_register_failed", e.message ?: e.javaClass.simpleName)
                scheduleRetry(context)
            }
        }
    }

    /**
     * Log out: forget this device. [sessionCookie] must be read by the caller *before* it
     * clears the session — this runs on a background dispatcher, and currentToken()'s round
     * trip through Play Services means session.clear()'s synchronous cookie wipe would
     * otherwise almost always win the race, sending the DELETE with no session to authenticate it.
     * The caller passes the api of the server to forget the device on: the request is sent
     * from a background dispatcher, so a captured instance keeps it on the right server.
     */
    fun deregister(api: RabbleApi, sessionCookie: String?) {
        if (sessionCookie?.contains(SessionStore.SESSION_COOKIE) != true) return
        CoroutineScope(Dispatchers.IO).launch {
            runCatching { api.unregisterDevice(currentToken(), sessionCookie) }
        }
    }

    internal suspend fun registerNow(app: RabbleApp) {
        app.api.registerDevice(currentToken(), BuildConfig.VERSION_NAME)
    }

    private fun scheduleRetry(context: Context) {
        val request = OneTimeWorkRequestBuilder<PushRegisterRetryWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, WorkRequest.MIN_BACKOFF_MILLIS, TimeUnit.MILLISECONDS)
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(RETRY_WORK_NAME, ExistingWorkPolicy.REPLACE, request)
    }

    // getToken() is deprecated in this FCM SDK with no replacement yet; it's still the
    // documented way to read the current registration token.
    @Suppress("DEPRECATION")
    private suspend fun currentToken(): String = suspendCancellableCoroutine { cont ->
        FirebaseMessaging.getInstance().getToken()
            .addOnSuccessListener { token -> cont.resume(token) }
            .addOnFailureListener { e -> cont.resumeWithException(e) }
    }
}

class PushRegisterRetryWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext as? RabbleApp ?: return Result.success()
        if (!app.session.hasSession()) return Result.success()
        return try {
            PushRegistration.registerNow(app)
            Result.success()
        } catch (e: Exception) {
            Diagnostics.event("push_register_retry_failed", e.message ?: e.javaClass.simpleName)
            Result.retry()
        }
    }
}

/** A message with no showId or no title isn't one of ours to show (or was already shown by the system). */
internal data class ShowNotification(val showId: String, val title: String, val body: String)

/**
 * Pulled out of [RabbleMessagingService.onMessageReceived] so it's testable
 * without a real `RemoteMessage`: its backing Bundle needs the Android
 * runtime, which these unit tests don't have (no Robolectric).
 */
internal fun showNotificationFrom(data: Map<String, String>, notificationTitle: String?, notificationBody: String?): ShowNotification? {
    val showId = data["showId"] ?: return null
    val title = notificationTitle ?: return null
    return ShowNotification(showId, title, notificationBody ?: "")
}

/** Registered in the manifest for com.google.firebase.MESSAGING_EVENT. */
class RabbleMessagingService : FirebaseMessagingService() {
    // onNewToken is deprecated in this FCM SDK with no replacement yet; it's still the
    // documented way to learn about a rotated token.
    @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
    override fun onNewToken(token: String) {
        PushRegistration.register(applicationContext)
    }

    /** Foreground delivery; a backgrounded app gets the system tray post from the message's own `notification` block instead. */
    override fun onMessageReceived(message: RemoteMessage) {
        val shown = showNotificationFrom(message.data, message.notification?.title, message.notification?.body) ?: return
        Reminders.notifyOnAir(applicationContext, shown.showId, shown.title, shown.body)
    }
}
