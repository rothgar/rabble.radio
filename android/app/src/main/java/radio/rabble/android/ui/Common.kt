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
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.People
import androidx.compose.material.icons.outlined.Sync
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.isStaticText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.Dp
import kotlinx.coroutines.launch
import radio.rabble.android.R
import radio.rabble.android.Reminders
import radio.rabble.android.data.Diagnostics
import radio.rabble.android.data.PlanBadge
import radio.rabble.android.data.PublicHost
import radio.rabble.android.data.RabbleApi
import radio.rabble.android.data.Show
import radio.rabble.android.data.WeeklyShowUsage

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
 * The "R" monogram: a heavy slab-serif R whose bowl becomes a dot and whose
 * right side becomes two radio waves. Same path data as
 * assets/brand/monogram.svg, src/lib/brand-mark.ts (web) and the iOS
 * `Monogram` (ios/Rabble/Theme.swift), on a 1024-unit artboard; the launcher
 * icon (res/drawable/ic_launcher_foreground.xml) carries the same paths.
 */
private const val MONOGRAM_LETTER_PATH =
    "M268,246 L436,246 L436,505 L522,505 L693,697 L756,716 L756,779 L612,779 L452,582 L436,582 " +
        "L436,705 L478,717 L478,779 L268,779 L268,717 L313,705 L313,318 L268,306 Z"

/** The two wave arcs, inner first: concentric with [MONOGRAM_WAVE_DOT_CENTER], same order as
 * `SignalMark` (`ui/SignalMark.kt`) animates them for the signal-arc motion vocabulary. */
internal val MONOGRAM_WAVE_ARCS = listOf(
    "M477.07,283.94 A167.20,167.20 0 0,1 617.53,513.13",
    "M472.09,175.77 A274.90,274.90 0 0,1 684.90,612.08",
)
internal val MONOGRAM_WAVE_DOT_CENTER = Offset(462.5f, 450.5f)
internal const val MONOGRAM_WAVE_DOT_RADIUS = 79.5f
internal const val MONOGRAM_WAVE_STROKE_WIDTH = 58.5f

internal val monogramLetter by lazy { PathParser().parsePathString(MONOGRAM_LETTER_PATH).toPath() }
internal val monogramWaves by lazy { MONOGRAM_WAVE_ARCS.map { PathParser().parsePathString(it).toPath() } }

@Composable
fun Monogram(size: Dp = 28.dp, letter: Color = RabbleColors.Ink, wave: Color = RabbleColors.Accent) {
    Canvas(Modifier.size(size)) {
        scale(this.size.width / 1024f, this.size.width / 1024f, pivot = Offset.Zero) {
            drawPath(monogramLetter, color = letter)
            drawCircle(wave, radius = MONOGRAM_WAVE_DOT_RADIUS, center = MONOGRAM_WAVE_DOT_CENTER)
            for (arc in monogramWaves) {
                drawPath(arc, color = wave, style = Stroke(width = MONOGRAM_WAVE_STROKE_WIDTH, cap = StrokeCap.Round))
            }
        }
    }
}

/**
 * Monogram plus the lower-case "rabble radio" wordmark, one accessibility
 * element. With [compact] the text is dropped on narrow screens (phones),
 * leaving the monogram alone — mirrors the web's `Wordmark({ compact })` and
 * iOS's `Wordmark(compact:)`, which hide the text below their wide
 * breakpoint.
 */
@Composable
fun Wordmark(monogramSize: Dp = 36.dp, compact: Boolean = false) {
    val wordmarkDescription = stringResource(R.string.wordmark_content_description)
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.clearAndSetSemantics { contentDescription = wordmarkDescription },
    ) {
        Monogram(size = monogramSize)
        if (!compact || isWideScreen()) {
            Text(
                stringResource(R.string.wordmark_text),
                style = MaterialTheme.typography.headlineSmall,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/**
 * How far the paid-plan ring's deepest band (Producer) reaches past the
 * avatar's own edge (DESIGN.md, "The plan ring"; mirrors web's
 * `PlanRing.RING_REACH_PX`). Reserved on every qualifying avatar whether a
 * ring is drawn or not, so a mixed list of tiers never reflows.
 */
private val PLAN_RING_HAIRLINE = 1.5.dp
private val PLAN_RING_DJ_BAND = 1.5.dp
private val PLAN_RING_PRODUCER_BAND = 2.5.dp
private val PLAN_RING_REACH = PLAN_RING_HAIRLINE + PLAN_RING_PRODUCER_BAND

/** Below this, the band is mush and collides with an overlapping facepile
 *  (mirrors web's `PlanRing.MIN_RING_AVATAR_PX`): no well, no ring. */
const val MIN_PLAN_RING_AVATAR_DP = 32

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
    // A facepile under MIN_PLAN_RING_AVATAR_DP is too small to carry a state
    // ring, so it wears the 2dp `pile` band (page background) that separates
    // overlapping avatars; every other avatar wears its state ring, defaulting
    // to the quiet 1.5dp hairline (DESIGN.md "Avatars"; the web's
    // `small ? 'pile' : ring`).
    val isPile = size < MIN_PLAN_RING_AVATAR_DP
    val ringWidth = when {
        isPile -> 2.dp
        ring != null -> 2.dp
        else -> 1.5.dp
    }
    val ringColor = when {
        isPile -> RabbleColors.Bg
        else -> ring ?: RabbleColors.Border
    }
    val base = Modifier
        .size(size.dp)
        .clip(CircleShape)
        .background(RabbleColors.SurfaceRaised)
        .border(ringWidth, ringColor, CircleShape)
    Box(modifier.then(base), contentAlignment = Alignment.Center) {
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

/**
 * Reserves the paid-plan ring's well around [content] (mirroring the web
 * `PlanRing.tsx`): opt in per call site, same as web,
 * rather than baked into [Avatar] itself, so a caller that wraps something
 * other than a bare avatar (a badge overlay, a pseudo-host tile) controls
 * exactly what the well surrounds. [badge] is the paid-plan mark to draw, or
 * null to reserve the same space without drawing a ring — every non-person
 * tile sharing a line with a ringed [Avatar] (the music, share and invite
 * tiles) passes null so the line stays aligned (DESIGN.md, "The plan ring").
 * Below [MIN_PLAN_RING_AVATAR_DP] this is a no-op: no well, no ring, so a
 * small facepile stays exactly its own size.
 *
 * [modifier] goes on this composable's own outer node — the full reserved
 * well, not just the avatar inside it — so a caller that makes the avatar
 * tappable ([HostAvatarButton]) passes its `clickable` here: the ring is
 * drawn right up to the well's edge, and a hit area that stopped at the
 * avatar's own bounds would leave the visible ring a dead zone around a
 * live-looking button.
 */
@Composable
fun PlanRing(badge: PlanBadge?, avatarSize: Int, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    if (avatarSize < MIN_PLAN_RING_AVATAR_DP) {
        Box(modifier) { content() }
        return
    }
    Box(modifier.size(avatarSize.dp + PLAN_RING_REACH * 2), contentAlignment = Alignment.Center) {
        if (badge != null) {
            val bandWidth = if (badge == PlanBadge.PRODUCER) PLAN_RING_PRODUCER_BAND else PLAN_RING_DJ_BAND
            val bandColor = if (badge == PlanBadge.PRODUCER) RabbleColors.Accent2 else RabbleColors.Highlight
            // Outer band first, then the inner hairline flush against the
            // avatar's own edge: box-shadow spreads redrawn as two concentric
            // borders, widest to narrowest, with no gap between them.
            Box(Modifier.size(avatarSize.dp + (PLAN_RING_HAIRLINE + bandWidth) * 2).border(bandWidth, bandColor, CircleShape))
            Box(Modifier.size(avatarSize.dp + PLAN_RING_HAIRLINE * 2).border(PLAN_RING_HAIRLINE, RabbleColors.Border, CircleShape))
        }
        content()
    }
}

@Composable
fun HostAvatar(host: PublicHost, size: Int = 36) {
    PlanRing(host.planBadge, size) { Avatar(host.displayName ?: host.handle, host.avatarUrl, size) }
}

/**
 * [Avatar] doubling as a "follow this host" quick-toggle (mirroring the web
 * avatar): ring-highlighted while followed, tap posts through
 * [RabbleApi.followHost]. Falls back to a plain [Avatar] signed out, and
 * grows to the 44dp touch target while interactive.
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
        PlanRing(host.planBadge, size) { Avatar(host.displayName ?: host.handle, host.avatarUrl, size) }
        return
    }
    val name = host.displayName ?: "@${host.handle}"
    val toggleDescription = if (following) stringResource(R.string.host_following_desc, name) else stringResource(R.string.host_follow_desc, name)
    val buttonSize = maxOf(size, 44)
    PlanRing(
        badge = host.planBadge,
        avatarSize = buttonSize,
        modifier = Modifier
            .clickable(enabled = !busy, role = Role.Button, onClick = onToggle)
            .clearAndSetSemantics {
                contentDescription = toggleDescription
            },
    ) {
        Avatar(
            name = host.displayName ?: host.handle,
            avatarUrl = host.avatarUrl,
            size = buttonSize,
            ring = if (following) RabbleColors.Accent else null,
        )
    }
}

/**
 * The host's own avatar while they're on stage, standing in for the "Mute
 * mic"/"Unmute mic" button: tapping calls the same
 * [onToggleMic], and the muted state shows as the same 🔇 badge
 * [MemberTile][radio.rabble.android.ui.MemberTile] uses for other on-stage
 * members. Off stage there's nothing to toggle, so it falls back to a plain
 * [Avatar]. Carries the plan ring like any other person's avatar (web draws
 * it on this exact surface: `SpaceRoom.tsx`'s `SpeakerCard` for the host's
 * own card is the same component as every other speaker's) — [PlanRing]'s
 * well wraps the whole badge group from the outside, same as [MemberTile],
 * so the 🔇 badge still pins to the avatar's own corner rather than the
 * well's.
 */
@Composable
fun HostSelfMicAvatarButton(
    host: PublicHost,
    onStage: Boolean,
    micOn: Boolean,
    onToggleMic: () -> Unit,
    size: Int = 36,
) {
    if (!onStage) {
        PlanRing(host.planBadge, size) { Avatar(host.displayName ?: host.handle, host.avatarUrl, size) }
        return
    }
    val toggleDescription = if (micOn) stringResource(R.string.show_mute_mic) else stringResource(R.string.show_unmute_mic)
    val buttonSize = maxOf(size, 44)
    PlanRing(
        badge = host.planBadge,
        avatarSize = buttonSize,
        modifier = Modifier
            .clickable(role = Role.Button, onClick = onToggleMic)
            .clearAndSetSemantics { contentDescription = toggleDescription },
    ) {
        Box(contentAlignment = Alignment.BottomEnd) {
            Avatar(
                name = host.displayName ?: host.handle,
                avatarUrl = host.avatarUrl,
                size = buttonSize,
            )
            if (!micOn) {
                Box(
                    Modifier
                        .size(18.dp)
                        .clip(RoundedCornerShape(9.dp))
                        .background(RabbleColors.Surface),
                    contentAlignment = Alignment.Center,
                ) { Text("🔇", fontSize = 10.sp) }
            }
        }
    }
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
        Text(stringResource(R.string.on_air_badge), color = RabbleColors.LiveText, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.labelSmall)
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
fun Card(
    modifier: Modifier = Modifier,
    outlineColor: Color = RabbleColors.Border,
    outlineWidth: Dp = 1.5.dp,
    content: @Composable () -> Unit,
) {
    Box(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .background(RabbleColors.Surface)
            .border(outlineWidth, outlineColor, RoundedCornerShape(8.dp))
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
fun ShowCard(
    show: Show,
    api: RabbleApi,
    signedIn: Boolean,
    viewerDid: String?,
    onOpen: (String) -> Unit,
    onOpenHost: ((String) -> Unit)? = null,
) {
    val (following, busy, toggle) = rememberHostFollowToggle(api, show.host.did, show.hostSubscribed)
    Card(Modifier.clickable(role = Role.Button) { onOpen(show.id) }) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                HostAvatarButton(show.host, signedIn && show.host.did != viewerDid, following, busy, toggle)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text(show.title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, maxLines = 1)
                    // A host's own page, not the show's: a
                    // separate clickable from the card's own, so it wins the
                    // tap instead of opening the show underneath it.
                    Text(
                        "@${show.host.handle}",
                        color = RabbleColors.TextTertiary,
                        style = MaterialTheme.typography.labelSmall,
                        maxLines = 1,
                        modifier = if (onOpenHost != null) {
                            Modifier.clickable(role = Role.Button) { onOpenHost(show.host.did) }
                        } else {
                            Modifier
                        },
                    )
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
                ShowStat(Icons.Outlined.People, show.audienceCount, stringResource(R.string.count_audience, show.audienceCount))
                ShowStat(
                    Icons.Outlined.Mic,
                    show.hostsCount,
                    pluralStringResource(R.plurals.host_count, show.hostsCount, show.hostsCount),
                )
                ShowStat(
                    Icons.Outlined.Sync,
                    show.shareCount,
                    pluralStringResource(R.plurals.share_count, show.shareCount, show.shareCount),
                )
            }
            if (show.tags.isNotEmpty()) {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { show.tags.forEach { Pill(it) } }
            }
        }
    }
}

/**
 * One show-card stat: icon plus bare count. The full wording ("9 audience",
 * "2 hosts", …) is the card's accessible name for the pair.
 */
@Composable
private fun ShowStat(icon: ImageVector, count: Int, label: String) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.clearAndSetSemantics {
            contentDescription = label
            isStaticText = true
        },
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            modifier = Modifier.size(14.dp),
            tint = RabbleColors.TextSecondary,
        )
        Text("$count", color = RabbleColors.TextSecondary, style = MaterialTheme.typography.labelSmall)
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

/**
 * "N shows left this week" near the start-show action, or the web's
 * at-the-limit message once there, shared by Home's
 * "Go live" card and the Show screen's on-air control. Nothing renders for
 * an unlimited plan ([WeeklyShowUsage.limit] null).
 */
@Composable
fun WeeklyShowUsageNotice(usage: WeeklyShowUsage, onSeePlans: (() -> Unit)? = null) {
    val limit = usage.limit ?: return
    Text(
        if (usage.atLimit) {
            buildString {
                append(stringResource(R.string.weekly_show_limit_message, limit))
                usage.resetsAt?.let {
                    append(' ')
                    append(stringResource(R.string.weekly_show_limit_next_slot, formatWhen(it)))
                }
            }
        } else {
            pluralStringResource(R.plurals.weekly_shows_left, usage.showsLeft ?: 0, usage.showsLeft ?: 0)
        },
        color = RabbleColors.TextSecondary,
        style = MaterialTheme.typography.bodySmall,
    )
    if (usage.atLimit && onSeePlans != null) SeePlansLink(onSeePlans)
}

/** "See plans" under a paid-feature lock or at-the-limit message (issue #484), so the limit is never a dead end. */
@Composable
fun SeePlansLink(onClick: () -> Unit) {
    TextButton(onClick = onClick, contentPadding = PaddingValues(0.dp), modifier = Modifier.height(44.dp)) {
        Text(stringResource(R.string.plans_see_plans), style = MaterialTheme.typography.bodySmall)
    }
}
