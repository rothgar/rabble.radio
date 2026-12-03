package radio.rabble.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.IBinder
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * Keeps the process and the room's audio session alive while the app is
 * backgrounded (issue #398): runs for as long as [RoomHolder] is connected,
 * with a typed foreground service (microphone for the stage, media playback
 * for a listener) and lock-screen / notification mute controls that silence
 * local playback without auto-muting a publishing speaker (the owner's
 * #382 decisions).
 */
class RoomForegroundService : Service() {
    private var mediaSession: MediaSession? = null

    override fun onCreate() {
        super.onCreate()
        ensureChannel()
        mediaSession = MediaSession(this, "RabbleRoom").apply {
            setCallback(object : MediaSession.Callback() {
                override fun onPause() {
                    (application as RabbleApp).roomHolder.setMuted(true)
                }
                override fun onPlay() {
                    (application as RabbleApp).roomHolder.setMuted(false)
                }
            })
            isActive = true
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_MUTE -> (application as RabbleApp).roomHolder.setMuted(true)
            ACTION_UNMUTE -> (application as RabbleApp).roomHolder.setMuted(false)
            else -> post(
                title = intent?.getStringExtra(EXTRA_TITLE).orEmpty().ifEmpty { getString(R.string.app_name) },
                host = intent?.getStringExtra(EXTRA_HOST).orEmpty(),
                publishing = intent?.getBooleanExtra(EXTRA_PUBLISHING, false) ?: false,
                muted = intent?.getBooleanExtra(EXTRA_MUTED, false) ?: false,
            )
        }
        return START_NOT_STICKY
    }

    private fun post(title: String, host: String, publishing: Boolean, muted: Boolean) {
        mediaSession?.setMetadata(
            MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, host)
                .build()
        )
        mediaSession?.setPlaybackState(
            PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE)
                .setState(if (muted) PlaybackState.STATE_PAUSED else PlaybackState.STATE_PLAYING, 0, 1f)
                .build()
        )
        val contentIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val togglePending = PendingIntent.getService(
            this,
            0,
            Intent(this, RoomForegroundService::class.java).setAction(if (muted) ACTION_UNMUTE else ACTION_MUTE),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val toggleLabel = if (muted) getString(R.string.room_notification_resume) else getString(R.string.room_notification_pause)
        val toggleIcon = Icon.createWithResource(
            this,
            if (muted) android.R.drawable.ic_media_play else android.R.drawable.ic_media_pause,
        )
        val notification = Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(host)
            .setContentIntent(contentIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .addAction(Notification.Action.Builder(toggleIcon, toggleLabel, togglePending).build())
            .setStyle(Notification.MediaStyle().setMediaSession(mediaSession?.sessionToken).setShowActionsInCompactView(0))
            .build()
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, foregroundServiceTypeFor(publishing))
    }

    private fun ensureChannel() {
        val nm = getSystemService(NotificationManager::class.java)
        if (nm.getNotificationChannel(CHANNEL_ID) == null) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, getString(R.string.room_notification_channel), NotificationManager.IMPORTANCE_LOW).apply {
                    description = getString(R.string.room_notification_channel_description)
                    setShowBadge(false)
                }
            )
        }
    }

    override fun onDestroy() {
        mediaSession?.release()
        mediaSession = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val CHANNEL_ID = "room-playback"
        private const val NOTIFICATION_ID = 7001
        private const val ACTION_MUTE = "radio.rabble.android.room.MUTE"
        private const val ACTION_UNMUTE = "radio.rabble.android.room.UNMUTE"
        private const val EXTRA_TITLE = "title"
        private const val EXTRA_HOST = "host"
        private const val EXTRA_PUBLISHING = "publishing"
        private const val EXTRA_MUTED = "muted"

        fun start(context: Context, title: String, host: String, publishing: Boolean, muted: Boolean) {
            val intent = Intent(context, RoomForegroundService::class.java)
                .putExtra(EXTRA_TITLE, title)
                .putExtra(EXTRA_HOST, host)
                .putExtra(EXTRA_PUBLISHING, publishing)
                .putExtra(EXTRA_MUTED, muted)
            ContextCompat.startForegroundService(context, intent)
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, RoomForegroundService::class.java))
        }
    }
}
