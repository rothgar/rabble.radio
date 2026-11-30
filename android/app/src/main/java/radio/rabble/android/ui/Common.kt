package radio.rabble.android.ui

import android.Manifest
import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.ui.layout.ContentScale
import coil3.compose.AsyncImage
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.Dp
import kotlinx.coroutines.launch
import radio.rabble.android.R
import radio.rabble.android.Reminders
import radio.rabble.android.data.Diagnostics
import radio.rabble.android.data.PublicHost
import radio.rabble.android.data.RabbleApi
import radio.rabble.android.data.Show

@Composable
fun Loading() {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        CircularProgressIndicator(color = RabbleColors.Accent)
    }
}

@Composable
fun ErrorPanel(message: String, onRetry: () -> Unit) {
    Column(
        Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(stringResource(R.string.error_title), style = MaterialTheme.typography.titleMedium)
        Text(
            message,
            color = RabbleColors.TextSecondary,
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(top = 8.dp, bottom = 16.dp),
        )
        Button(onClick = onRetry) { Text(stringResource(R.string.action_retry)) }
    }
}

/**
 * The "R" monogram: heavy slab stem, a bowl that becomes a dot, and two radio
 * wave arcs. Same geometry as assets/brand/monogram.svg and the iOS
 * `Monogram` (ios/Rabble/Theme.swift), drawn on a 64-unit canvas.
 */
@Composable
fun Monogram(size: Dp = 28.dp, letter: Color = RabbleColors.Ink, wave: Color = RabbleColors.Accent) {
    Canvas(Modifier.size(size)) {
        scale(this.size.width / 64f, this.size.width / 64f, pivot = Offset.Zero) {
            val slabs = Path().apply {
                addRect(Rect(Offset(9f, 10f), Size(11f, 45f)))
                addRoundRect(RoundRect(Rect(Offset(6f, 10f), Size(18f, 5f)), CornerRadius(1.5f, 1.5f)))
                addRoundRect(RoundRect(Rect(Offset(6f, 50f), Size(20f, 5f)), CornerRadius(1.5f, 1.5f)))
                addRoundRect(RoundRect(Rect(Offset(28f, 50f), Size(18f, 5f)), CornerRadius(1.5f, 1.5f)))
            }
            drawPath(slabs, color = letter)

            val bowl = Path().apply {
                moveTo(14f, 15.5f)
                lineTo(25.5f, 15.5f)
                arcTo(Rect(Offset(16.5f, 15.5f), Size(18f, 18f)), -90f, 180f, false)
                lineTo(14f, 33.5f)
            }
            drawPath(bowl, color = letter, style = Stroke(width = 11f, join = StrokeJoin.Round))

            val leg = Path().apply {
                moveTo(22.5f, 34f)
                lineTo(34f, 50.8f)
            }
            drawPath(leg, color = letter, style = Stroke(width = 11f))

            val waves = Path().apply {
                arcTo(Rect(Offset(5.6f, 4.5f), Size(40f, 40f)), -53f, 106f, true)
                moveTo(42.1f, 3.2f)
                arcTo(Rect(Offset(-1.4f, -2.5f), Size(54f, 54f)), -52f, 104f, false)
            }
            drawPath(waves, color = wave, style = Stroke(width = 5f, cap = StrokeCap.Round))
        }
    }
}

/** Monogram plus the lower-case "rabble radio" wordmark, one accessibility element. */
@Composable
fun Wordmark(monogramSize: Dp = 36.dp) {
    val wordmarkDescription = stringResource(R.string.wordmark_content_description)
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.clearAndSetSemantics { contentDescription = wordmarkDescription },
    ) {
        Monogram(size = monogramSize)
        Text(stringResource(R.string.wordmark_text), style = MaterialTheme.typography.headlineSmall)
    }
}

/** Round avatar: the Bluesky picture when there is one, initials otherwise. */
@Composable
fun Avatar(
    name: String,
    avatarUrl: String?,
    size: Int = 36,
    ring: androidx.compose.ui.graphics.Color? = null,
    modifier: Modifier = Modifier,
) {
    val initials = name.trim().removePrefix("@").take(2).uppercase()
    var base = modifier
        .size(size.dp)
        .clip(CircleShape)
        .background(RabbleColors.SurfaceRaised)
    if (ring != null) base = base.border(2.dp, ring, CircleShape)
    Box(base, contentAlignment = Alignment.Center) {
        if (avatarUrl != null) {
            AsyncImage(
                model = avatarUrl,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
        } else {
            Text(initials, style = MaterialTheme.typography.labelSmall, color = RabbleColors.Text)
        }
    }
}

@Composable
fun HostAvatar(host: PublicHost, size: Int = 36) {
    Avatar(host.displayName ?: host.handle, host.avatarUrl, size)
}

/**
 * [Avatar] doubling as a "follow this host" quick-toggle (issue #246,
 * mirroring the web avatar from #240): ring-highlighted while followed,
 * tap posts through [RabbleApi.followHost]. Falls back to a plain [Avatar]
 * signed out, and grows to the 44dp touch target while interactive.
 */
@Composable
fun HostAvatarButton(
    host: PublicHost,
    signedIn: Boolean,
    following: Boolean,
    busy: Boolean,
    onToggle: () -> Unit,
    size: Int = 36,
) {
    if (!signedIn) {
        Avatar(host.displayName ?: host.handle, host.avatarUrl, size)
        return
    }
    val name = host.displayName ?: "@${host.handle}"
    val toggleDescription = if (following) stringResource(R.string.host_following_desc, name) else stringResource(R.string.host_follow_desc, name)
    Avatar(
        name = host.displayName ?: host.handle,
        avatarUrl = host.avatarUrl,
        size = maxOf(size, 44),
        ring = if (following) RabbleColors.Accent else null,
        modifier = Modifier
            .clickable(enabled = !busy, role = Role.Button, onClick = onToggle)
            .clearAndSetSemantics {
                contentDescription = toggleDescription
            },
    )
}

/**
 * Follow state and toggle for one host avatar in a list row: posts through
 * [RabbleApi.followHost] and keeps its own local state, since a list row
 * has no view-model of its own to hang it on (unlike the show screen's
 * `hostFollowing`/`toggleHostFollow`, which this mirrors).
 */
@Composable
fun rememberHostFollowToggle(api: RabbleApi, hostDid: String, initial: Boolean): Triple<Boolean, Boolean, () -> Unit> {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var following by remember(hostDid) { mutableStateOf(initial) }
    var busy by remember(hostDid) { mutableStateOf(false) }
    val notifPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    val toggle: () -> Unit = toggle@{
        if (busy) return@toggle
        busy = true
        val next = !following
        scope.launch {
            try {
                following = api.followHost(hostDid, next)
                if (following && !Reminders.canPost(context)) {
                    notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
                }
                if (following) Reminders.schedule(context.applicationContext)
            } catch (e: Exception) {
                Diagnostics.event("host_follow_failed", e.message ?: "")
            } finally {
                busy = false
            }
        }
    }
    return Triple(following, busy, toggle)
}

@Composable
fun LiveBadge() {
    Box(
        Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(RabbleColors.AccentMuted)
            .border(1.dp, RabbleColors.Live, RoundedCornerShape(999.dp))
            .padding(horizontal = 10.dp, vertical = 4.dp)
    ) {
        Text(stringResource(R.string.on_air_badge), color = RabbleColors.Live, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.labelSmall)
    }
}

@Composable
fun SectionLabel(text: String) {
    Text(text, style = MaterialTheme.typography.labelSmall, color = RabbleColors.TextSecondary, fontWeight = FontWeight.SemiBold)
}

@Composable
fun Pill(text: String) {
    Box(
        Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(RabbleColors.InkMuted)
            .padding(horizontal = 10.dp, vertical = 4.dp)
    ) {
        Text(text, color = RabbleColors.TextSecondary, style = MaterialTheme.typography.labelSmall)
    }
}

@Composable
fun Card(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Box(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .background(RabbleColors.Surface)
            .border(1.5.dp, RabbleColors.Border, RoundedCornerShape(8.dp))
            .padding(16.dp)
    ) { content() }
}

@Composable
fun HostRow(hosts: List<PublicHost>) {
    Row(horizontalArrangement = Arrangement.spacedBy((-8).dp), verticalAlignment = Alignment.CenterVertically) {
        hosts.take(3).forEach { HostAvatar(it, 28) }
    }
}

/** One show in a list: host avatar, title, on-air badge, counts and tags. */
@Composable
fun ShowCard(show: Show, api: RabbleApi, signedIn: Boolean, viewerDid: String?, onOpen: (String) -> Unit) {
    val (following, busy, toggle) = rememberHostFollowToggle(api, show.host.did, show.hostSubscribed)
    Card(Modifier.clickable(role = Role.Button) { onOpen(show.id) }) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                HostAvatarButton(show.host, signedIn && show.host.did != viewerDid, following, busy, toggle)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text(show.title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, maxLines = 1)
                    Text("@${show.host.handle}", color = RabbleColors.TextTertiary, style = MaterialTheme.typography.labelSmall, maxLines = 1)
                }
                when {
                    show.isLive -> LiveBadge()
                    show.replay != null -> Pill(stringResource(R.string.pill_replay))
                    show.status == "scheduled" -> Pill(if (show.reminded) stringResource(R.string.pill_scheduled_reminded) else stringResource(R.string.pill_scheduled))
                    else -> Pill(if (show.reminded) stringResource(R.string.pill_off_air_reminded) else stringResource(R.string.pill_off_air))
                }
            }
            if (show.hostFollowed || show.followedInRoom.isNotEmpty()) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (show.followedInRoom.isNotEmpty()) {
                        Row(horizontalArrangement = Arrangement.spacedBy((-6).dp)) {
                            show.followedInRoom.take(3).forEach { HostAvatar(it, 20) }
                        }
                    }
                    val first = show.followedInRoom.firstOrNull()
                    Text(
                        when {
                            first != null && show.followedInRoom.size == 1 -> stringResource(R.string.show_followed_single, first.displayName ?: "@" + first.handle)
                            first != null -> stringResource(R.string.show_followed_multiple, first.displayName ?: "@" + first.handle, show.followedInRoom.size - 1)
                            else -> stringResource(R.string.show_follow_host_only)
                        },
                        color = RabbleColors.Accent,
                        style = MaterialTheme.typography.labelSmall,
                        maxLines = 1,
                    )
                }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(stringResource(R.string.count_listening, show.listenerCount), color = RabbleColors.TextSecondary, style = MaterialTheme.typography.labelSmall)
                Text(stringResource(R.string.count_on_stage, show.speakerCount), color = RabbleColors.TextSecondary, style = MaterialTheme.typography.labelSmall)
                Text(stringResource(R.string.count_reactions, show.reactionCount), color = RabbleColors.TextSecondary, style = MaterialTheme.typography.labelSmall)
            }
            if (show.tags.isNotEmpty()) {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { show.tags.forEach { Pill(it) } }
            }
        }
    }
}

/** Widest a column of cards should grow before it reads as stretched. */
val ContentMaxWidth: Dp = 1040.dp

/**
 * True on the Fold's inner display (about 700dp wide) and tablets, where a
 * single phone-width column wastes most of the screen. Material's "medium"
 * width class starts at 600dp.
 */
@Composable
fun isWideScreen(): Boolean = LocalConfiguration.current.screenWidthDp >= 600

/**
 * True when the system's reduce-motion signal is on. Accessibility's "Remove
 * animations" switch and the developer-options animator-scale slider write
 * the same [Settings.Global.ANIMATOR_DURATION_SCALE] key, so reading it
 * directly (rather than Compose's own animation-scale local) catches the
 * accessibility toggle too, and a [ContentObserver] keeps it live if the
 * setting changes while a screen is open.
 */
@Composable
fun isReduceMotionEnabled(): Boolean {
    val context = LocalContext.current
    val resolver = context.contentResolver
    var enabled by remember {
        mutableStateOf(Settings.Global.getFloat(resolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f)
    }
    DisposableEffect(resolver) {
        val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
            override fun onChange(selfChange: Boolean) {
                enabled = Settings.Global.getFloat(resolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
            }
        }
        resolver.registerContentObserver(Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE), false, observer)
        onDispose { resolver.unregisterContentObserver(observer) }
    }
    return enabled
}
