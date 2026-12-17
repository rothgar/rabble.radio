package radio.rabble.android.ui

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlin.math.roundToInt
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import radio.rabble.android.BuildConfig
import radio.rabble.android.R
import radio.rabble.android.data.Diagnostics
import radio.rabble.android.data.HostedRecording
import radio.rabble.android.data.JoinedShow
import radio.rabble.android.data.Me
import radio.rabble.android.data.MyShows
import radio.rabble.android.data.PodcatcherLink
import radio.rabble.android.data.RabbleApi
import radio.rabble.android.data.Show

sealed interface MeState {
    data object Loading : MeState
    data class Ready(val me: Me, val shows: MyShows) : MeState
    data class Failed(val message: String) : MeState
}

/**
 * The account screen behind the username in the home top bar. Mirrors /me
 * on the web: the profile card (with the account's plan and a copyable
 * profile link), every show the user hosts, the "shows I follow" podcast
 * feed with its podcatcher links, the shows they joined, and an account
 * card holding the admin/about/log-out actions.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MeScreen(
    api: RabbleApi,
    sessionVersion: Int,
    onOpenShow: (String) -> Unit,
    onStartedShow: (String) -> Unit,
    onOpenAdmin: () -> Unit,
    onOpenAbout: () -> Unit,
    onOpenPlans: () -> Unit,
    onLogout: () -> Unit,
    onBack: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var state by remember { mutableStateOf<MeState>(MeState.Loading) }
    var reload by remember { mutableStateOf(0) }
    var startingId by remember { mutableStateOf<String?>(null) }
    var startError by remember { mutableStateOf<String?>(null) }
    var isRefreshing by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) { Diagnostics.screen = "me" }
    LaunchedEffect(reload, sessionVersion) {
        // Keep the current list on screen for a pull to refresh; only the
        // very first load shows the spinner.
        if (state !is MeState.Ready) state = MeState.Loading else isRefreshing = true
        state = try {
            val me = async { api.me() }
            val shows = async { api.myShows() }
            val profile = me.await() ?: throw IllegalStateException(context.getString(R.string.me_error_not_signed_in))
            MeState.Ready(profile, shows.await())
        } catch (e: Exception) {
            if (state is MeState.Ready) state else MeState.Failed(e.message ?: context.getString(R.string.me_error_load))
        }
        isRefreshing = false
    }

    /** Reopen [showId] (or the default show when null) and jump into it. */
    fun start(showId: String?) {
        if (startingId != null) return
        startingId = showId ?: ""
        startError = null
        scope.launch {
            try {
                val show = api.startShow(showId)
                onStartedShow(show.id)
            } catch (e: Exception) {
                // Non-fatal: the card stays tappable to retry.
                startError = e.message ?: context.getString(R.string.me_error_start)
            } finally {
                startingId = null
            }
        }
    }

    fun share(show: Show) {
        val url = show.shareableUrl.ifEmpty { api.absolute("/show/${show.id}") }
        val send = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_SUBJECT, show.title)
            putExtra(Intent.EXTRA_TEXT, context.getString(R.string.share_show_text, show.title, url))
        }
        context.startActivity(Intent.createChooser(send, context.getString(R.string.share_show_chooser_title)))
    }

    fun shareFeedUrl(url: String) {
        val send = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_SUBJECT, context.getString(R.string.following_feed_title))
            putExtra(Intent.EXTRA_TEXT, url)
        }
        context.startActivity(Intent.createChooser(send, context.getString(R.string.share_feed_chooser_title)))
    }

    fun copyFeedUrl(url: String) {
        val clipboard = context.getSystemService(ClipboardManager::class.java)
        clipboard?.setPrimaryClip(ClipData.newPlainText(context.getString(R.string.clip_label_following_feed_url), url))
    }

    Scaffold(
        containerColor = RabbleColors.Bg,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = RabbleColors.Bg),
                title = { Text(stringResource(R.string.me_title), fontWeight = FontWeight.SemiBold) },
                navigationIcon = {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back)) }
                },
                actions = { FeedbackAction(api) },
            )
        },
    ) { padding ->
        when (val s = state) {
            MeState.Loading -> Loading()
            is MeState.Failed -> ErrorPanel(s.message) { reload++ }
            is MeState.Ready -> MeContent(
                s, api, isRefreshing, { reload++ }, padding, onOpenShow, startingId, startError,
                ::start, ::share, ::shareFeedUrl, ::copyFeedUrl, onOpenAdmin, onOpenAbout, onOpenPlans, onLogout,
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MeContent(
    s: MeState.Ready,
    api: RabbleApi,
    isRefreshing: Boolean,
    onRefresh: () -> Unit,
    padding: PaddingValues,
    onOpenShow: (String) -> Unit,
    startingId: String?,
    startError: String?,
    onStart: (String?) -> Unit,
    onShare: (Show) -> Unit,
    onShareFeedUrl: (String) -> Unit,
    onCopyFeedUrl: (String) -> Unit,
    onOpenAdmin: () -> Unit,
    onOpenAbout: () -> Unit,
    onOpenPlans: () -> Unit,
    onLogout: () -> Unit,
) {
    val pullState = rememberPullToRefreshState()
    // Every hosted-show card shares one minimum height: the tallest card's top
    // section plus the action-button row. Giving every card the same height
    // keeps each grid row's cards equal height with their action buttons
    // bottom-aligned, without having to work out which cards share a row. Only
    // shows still on screen count, so deleting the tallest one does not leave
    // the rest padded to its now-empty slot's height.
    val density = LocalDensity.current
    val topHeights = remember { mutableStateMapOf<String, Int>() }
    val globalMinHeight = Dp(
        ((s.shows.hosted.mapNotNull { topHeights[it.id] }.maxOrNull() ?: 0) +
            with(density) { 56.dp.toPx() }.roundToInt())
            .toFloat() / density.density
    )
    PullToRefreshBox(
        isRefreshing = isRefreshing,
        onRefresh = onRefresh,
        state = pullState,
        indicator = {
            PullToRefreshDefaults.Indicator(
                state = pullState,
                isRefreshing = isRefreshing,
                color = RabbleColors.Accent,
                modifier = Modifier.align(Alignment.TopCenter),
            )
        },
        modifier = Modifier.fillMaxSize(),
    ) {
    Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.TopCenter) {
        LazyVerticalGrid(
            columns = GridCells.Adaptive(minSize = 320.dp),
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = ContentMaxWidth),
            contentPadding = PaddingValues(16.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item(span = { GridItemSpan(maxLineSpan) }) {
                ProfileHeader(
                    me = s.me,
                    profileUrl = api.absolute("/hosts/${s.me.handle}"),
                    onOpenPlans = onOpenPlans,
                )
            }
            item(span = { GridItemSpan(maxLineSpan) }) {
                SectionLabel(stringResource(R.string.me_your_shows_section, s.shows.hosted.size))
            }
            if (startError != null) {
                item(span = { GridItemSpan(maxLineSpan) }) {
                    Text(startError, color = RabbleColors.LiveText, style = MaterialTheme.typography.bodySmall)
                }
            }
            if (s.shows.hosted.isEmpty()) {
                item(span = { GridItemSpan(maxLineSpan) }) {
                    Card {
                        Text(
                            stringResource(R.string.me_hosted_empty),
                            color = RabbleColors.TextSecondary,
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }
            }
            items(s.shows.hosted, key = { "hosted-" + it.id }) { show ->
                HostedShowCard(
                    show = show,
                    api = api,
                    starting = startingId == show.id,
                    onOpen = { onOpenShow(show.id) },
                    onStart = { onStart(show.id) },
                    onShare = { onShare(show) },
                    onChanged = onRefresh,
                    minHeight = globalMinHeight,
                    onTopHeight = { topHeights[show.id] = it },
                )
            }
            item(span = { GridItemSpan(maxLineSpan) }) {
                SectionLabel(stringResource(R.string.me_following_section))
            }
            item(span = { GridItemSpan(maxLineSpan) }) {
                FollowingFeedCard(
                    links = s.me.followingFeedLinks,
                    onShare = { onShareFeedUrl(s.me.followingFeedUrl) },
                    onCopy = { onCopyFeedUrl(s.me.followingFeedUrl) },
                )
            }
            if (s.me.episodes.isEmpty()) {
                item(span = { GridItemSpan(maxLineSpan) }) {
                    Card {
                        Text(
                            stringResource(R.string.me_episodes_empty),
                            color = RabbleColors.TextSecondary,
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }
            } else {
                items(s.me.episodes, key = { "episode-" + it.replay.recordingId }) { episode ->
                    ReplayPanel(
                        title = episode.showTitle,
                        subtitle = null,
                        replay = episode.replay,
                        audioUrl = api.absolute(episode.replay.audioUrl),
                    )
                }
            }
            item(span = { GridItemSpan(maxLineSpan) }) {
                SectionLabel(stringResource(R.string.me_joined_section, s.shows.joined.size))
            }
            if (s.shows.joined.isEmpty()) {
                item(span = { GridItemSpan(maxLineSpan) }) {
                    Card {
                        Text(
                            stringResource(R.string.me_joined_empty),
                            color = RabbleColors.TextSecondary,
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }
            }
            items(s.shows.joined, key = { "joined-" + it.sessionId }) { joined ->
                JoinedShowCard(joined, api) { onOpenShow(joined.showId) }
            }
            item(span = { GridItemSpan(maxLineSpan) }) {
                SectionLabel(stringResource(R.string.me_account_section))
            }
            item(span = { GridItemSpan(maxLineSpan) }) {
                AccountCard(
                    showAdmin = s.me.isAdmin || s.me.isModerator,
                    onOpenAdmin = onOpenAdmin,
                    onOpenAbout = onOpenAbout,
                    onLogout = onLogout,
                )
            }
        }
    }
    }
}

@Composable
private fun ProfileHeader(me: Me, profileUrl: String, onOpenPlans: () -> Unit) {
    val context = LocalContext.current
    Card {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                PlanRing(me.planBadge, 48) { Avatar(me.displayName ?: me.handle, me.avatarUrl, 48) }
                Spacer(Modifier.width(12.dp))
                Text(
                    me.displayName?.takeIf { it.isNotBlank() } ?: "@${me.handle}",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                IconButton(onClick = { shareProfileUrl(context, profileUrl) }) {
                    Icon(
                        Icons.Default.Share,
                        contentDescription = stringResource(R.string.me_share_profile_link_desc),
                        tint = RabbleColors.Accent,
                    )
                }
            }
            me.planName?.let { planName ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        stringResource(R.string.me_your_plan, planName),
                        style = MaterialTheme.typography.bodyLarge,
                        modifier = Modifier.weight(1f),
                    )
                    TextButton(onClick = onOpenPlans) {
                        Text(stringResource(R.string.plans_see_plans), color = RabbleColors.Accent2Dark)
                    }
                }
            }
        }
    }
}

/**
 * The listener's "shows I follow" podcast feed: every published episode from
 * a host they follow, in one feed. The web podcatcher links (from
 * /api/me's followingFeedLinks) let a listener subscribe straight from the
 * card; the share sheet covers the rest.
 */
@Composable
private fun FollowingFeedCard(
    links: List<PodcatcherLink>,
    onShare: () -> Unit,
    onCopy: () -> Unit,
) {
    val context = LocalContext.current
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(2000)
            copied = false
        }
    }
    // Only the plain-web links open on a phone; app-scheme links are a no-op
    // here, so the card offers the web ones plus a copy of the raw feed URL.
    val webLinks = links.filter { it.kind == "web" }
    val buttons = webLinks.map { link ->
        link.name to { openUrl(context, link.href) }
    } + (stringResource(if (copied) R.string.action_copied else R.string.action_copy_link) to {
        onCopy()
        copied = true
    })
    Card {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    stringResource(R.string.following_feed_title),
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.weight(1f),
                )
                IconButton(onClick = onShare) {
                    Icon(Icons.Default.Share, contentDescription = stringResource(R.string.action_share))
                }
            }
            Text(
                stringResource(R.string.following_feed_description),
                color = RabbleColors.TextSecondary,
                style = MaterialTheme.typography.bodySmall,
            )
            buttons.chunked(2).forEach { row ->
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    row.forEach { (label, action) ->
                        OutlinedButton(onClick = action, modifier = Modifier.weight(1f).height(44.dp)) {
                            Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                    if (row.size == 1) Spacer(Modifier.weight(1f))
                }
            }
        }
    }
}

/** Opens the system share sheet with the profile URL; the sheet offers Copy. */
private fun shareProfileUrl(context: Context, url: String) {
    val send = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_TEXT, url)
    }
    context.startActivity(Intent.createChooser(send, context.getString(R.string.share_profile_chooser_title)))
}

/** Fire-and-forget ACTION_VIEW; a missing handler is not an error. */
private fun openUrl(context: Context, url: String) {
    try {
        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
    } catch (_: ActivityNotFoundException) {
    }
}

/** The newest recording's start, or null when the show has none. */
internal fun lastRecordedAt(recordings: List<HostedRecording>): OffsetDateTime? =
    recordings
        .mapNotNull { it.startedAt.takeIf(String::isNotBlank) }
        .mapNotNull { runCatching { OffsetDateTime.parse(it) }.getOrNull() }
        .maxOrNull()

/**
 * One hosted show: status, lifetime numbers, share link, new session, each
 * recording, and deleting the whole show (mirroring the web account page's
 * HostedShowCard). Delete lives in the header's overflow menu.
 */
@Composable
private fun HostedShowCard(
    show: Show,
    api: RabbleApi,
    starting: Boolean,
    onOpen: () -> Unit,
    onStart: () -> Unit,
    onShare: () -> Unit,
    onChanged: () -> Unit,
    minHeight: Dp,
    onTopHeight: (Int) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var deleteShowBusy by remember(show.id) { mutableStateOf(false) }
    var deleteShowError by remember(show.id) { mutableStateOf<String?>(null) }
    var confirmDeleteShow by remember(show.id) { mutableStateOf(false) }
    var showMenu by remember(show.id) { mutableStateOf(false) }
    val deleteShowFailedMessage = stringResource(R.string.me_delete_show_failed)
    // Lifetime stats line. The per-episode download counts are summed into a
    // per-show total and only shown once it is non-zero (mirrors the web card).
    // The plural strings are resolved here, in the composable context, because
    // pluralStringResource is @Composable and can't run inside the builder below.
    val showCount = pluralStringResource(R.plurals.show_count, show.sessionCount, show.sessionCount)
    val listenerCount = pluralStringResource(R.plurals.listener_count, show.totalListeners, show.totalListeners)
    val likeCount = pluralStringResource(R.plurals.like_count, show.likeCount, show.likeCount)
    val downloadTotal = show.hostedRecordings.sumOf { it.downloadCount }
    val downloadCountText = if (downloadTotal > 0) {
        pluralStringResource(R.plurals.download_count, downloadTotal, downloadTotal)
    } else {
        null
    }
    val statsLine = buildString {
        append(showCount)
        append(" · ")
        append(listenerCount)
        append(" · ")
        append(likeCount)
        if (downloadCountText != null) {
            append(" · ")
            append(downloadCountText)
        }
    }
    val lastRecorded = lastRecordedAt(show.hostedRecordings)
    val lastRecordedText = if (lastRecorded == null) {
        stringResource(R.string.me_not_recorded_yet)
    } else {
        stringResource(
            R.string.me_last_recorded,
            lastRecorded.atZoneSameInstant(ZoneId.systemDefault()).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)),
        )
    }

    // Every card shares one minimum height (the tallest card's top section plus
    // the action-button row). The top section sits at the top of the card and
    // the action buttons are pinned to the bottom, so the buttons line up across
    // a row of equal-height cards.
    Card {
        Box(Modifier.fillMaxWidth().heightIn(min = minHeight)) {
            Column(
                Modifier
                    .align(Alignment.TopStart)
                    .fillMaxWidth()
                    .onSizeChanged { onTopHeight(it.height) },
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(show.title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, maxLines = 2)
                        Text(
                            statsLine,
                            color = RabbleColors.TextSecondary,
                            style = MaterialTheme.typography.labelSmall,
                        )
                        Text(
                            lastRecordedText,
                            color = RabbleColors.TextTertiary,
                            style = MaterialTheme.typography.labelSmall,
                        )
                    }
                    Spacer(Modifier.width(8.dp))
                    when {
                        show.isLive -> LiveBadge()
                        show.status == "scheduled" -> Pill(stringResource(R.string.pill_scheduled))
                        show.replay != null -> Pill(stringResource(R.string.pill_replay))
                        show.status == "active" -> Pill(stringResource(R.string.pill_off_air))
                    }
                    Spacer(Modifier.width(4.dp))
                    IconButton(onClick = onShare) {
                        Icon(Icons.Default.Share, contentDescription = stringResource(R.string.share_show_link_desc), tint = RabbleColors.Accent)
                    }
                    Box {
                        IconButton(onClick = { showMenu = true }) {
                            Icon(Icons.Default.MoreVert, contentDescription = stringResource(R.string.me_show_options_desc), tint = RabbleColors.TextSecondary)
                        }
                        DropdownMenu(expanded = showMenu, onDismissRequest = { showMenu = false }) {
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.me_delete_show), color = RabbleColors.LiveText) },
                                onClick = {
                                    showMenu = false
                                    confirmDeleteShow = true
                                },
                            )
                        }
                    }
                }
                if (show.tags.isNotEmpty()) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { show.tags.forEach { Pill(it) } }
                }
                if (show.hostedRecordings.isNotEmpty()) {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        show.hostedRecordings.forEach { recording ->
                            RecordingDeleteRow(recording = recording, api = api, onDeleted = onChanged)
                        }
                    }
                }
                if (deleteShowError != null) {
                    Text(deleteShowError.orEmpty(), color = RabbleColors.LiveText, style = MaterialTheme.typography.labelSmall)
                }
            }
            Row(
                Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .height(44.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (show.isLive) {
                    Button(onClick = onOpen, modifier = Modifier.weight(1f).height(44.dp)) { Text(stringResource(R.string.show_back_to_room)) }
                } else {
                    Button(onClick = onStart, enabled = !starting, modifier = Modifier.weight(1f).height(44.dp)) {
                        Text(if (starting) stringResource(R.string.action_starting_ellipsis) else stringResource(R.string.action_start_a_show))
                    }
                    OutlinedButton(onClick = onOpen, modifier = Modifier.weight(1f).height(44.dp)) { Text(stringResource(R.string.show_page)) }
                }
            }
        }
    }

    if (confirmDeleteShow) {
        AlertDialog(
            onDismissRequest = { confirmDeleteShow = false },
            title = { Text(stringResource(R.string.me_delete_show)) },
            text = { Text(stringResource(R.string.me_delete_show_confirm)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmDeleteShow = false
                        deleteShowBusy = true
                        deleteShowError = null
                        scope.launch {
                            try {
                                api.deleteShow(show.id)
                                onChanged()
                            } catch (e: Exception) {
                                deleteShowError = e.message ?: deleteShowFailedMessage
                            } finally {
                                deleteShowBusy = false
                            }
                        }
                    },
                    modifier = Modifier.height(44.dp),
                ) { Text(stringResource(R.string.me_delete_show), color = RabbleColors.LiveText) }
            },
            dismissButton = { TextButton(onClick = { confirmDeleteShow = false }, modifier = Modifier.height(44.dp)) { Text(stringResource(R.string.action_cancel)) } },
        )
    }
}

/** One recording under a hosted show, with its own delete control. */
@Composable
private fun RecordingDeleteRow(recording: HostedRecording, api: RabbleApi, onDeleted: () -> Unit) {
    val scope = rememberCoroutineScope()
    var busy by remember(recording.id) { mutableStateOf(false) }
    var error by remember(recording.id) { mutableStateOf<String?>(null) }
    var confirmDelete by remember(recording.id) { mutableStateOf(false) }
    val deleteFailedMessage = stringResource(R.string.me_delete_recording_failed)
    val meta = recording.startedAt
        .takeIf { it.isNotEmpty() }
        ?.let { formatWhen(it) }
        ?: stringResource(R.string.me_recording_fallback)

    Row(
        Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(meta, color = RabbleColors.TextSecondary, style = MaterialTheme.typography.labelSmall)
            if (error != null) {
                Text(error.orEmpty(), color = RabbleColors.LiveText, style = MaterialTheme.typography.labelSmall)
            }
        }
        Spacer(Modifier.width(8.dp))
        TextButton(
            onClick = { confirmDelete = true },
            enabled = !busy,
            modifier = Modifier.height(44.dp),
        ) {
            Text(
                if (busy) stringResource(R.string.action_working_ellipsis) else stringResource(R.string.action_delete),
                color = RabbleColors.LiveText,
            )
        }
    }

    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text(stringResource(R.string.action_delete)) },
            text = { Text(stringResource(R.string.me_delete_recording_confirm)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmDelete = false
                        busy = true
                        error = null
                        scope.launch {
                            try {
                                api.deleteRecording(recording.id)
                                onDeleted()
                            } catch (e: Exception) {
                                error = e.message ?: deleteFailedMessage
                            } finally {
                                busy = false
                            }
                        }
                    },
                    modifier = Modifier.height(44.dp),
                ) { Text(stringResource(R.string.action_delete), color = RabbleColors.LiveText) }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = false }, modifier = Modifier.height(44.dp)) { Text(stringResource(R.string.action_cancel)) } },
        )
    }
}

@Composable
private fun JoinedShowCard(joined: JoinedShow, api: RabbleApi, onOpen: () -> Unit) {
    val (following, busy, toggle) = rememberHostFollowToggle(api, joined.host.did, joined.hostSubscribed)
    Card {
        Row(verticalAlignment = Alignment.CenterVertically) {
            HostAvatarButton(joined.host, signedIn = true, following = following, busy = busy, onToggle = toggle)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(joined.title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, maxLines = 1)
                Text(
                    "@${joined.host.handle} · " + (if (joined.role == "audience") stringResource(R.string.status_listened) else stringResource(R.string.status_on_stage)),
                    color = RabbleColors.TextTertiary,
                    style = MaterialTheme.typography.labelSmall,
                    maxLines = 1,
                )
            }
            if (joined.isLive) LiveBadge()
            Spacer(Modifier.width(8.dp))
            TextButton(onClick = onOpen, modifier = Modifier.height(44.dp)) { Text(stringResource(R.string.action_open)) }
        }
    }
}

/**
 * The account card: one row per account-level action. Admin only shows for
 * admins/moderators; the debug crash row is a debug-build-only backdoor.
 */
@Composable
private fun AccountCard(
    showAdmin: Boolean,
    onOpenAdmin: () -> Unit,
    onOpenAbout: () -> Unit,
    onLogout: () -> Unit,
) {
    Card {
        Column {
            if (showAdmin) {
                AccountRow(stringResource(R.string.admin), chevron = true, onClick = onOpenAdmin)
                HorizontalDivider(color = RabbleColors.Divider)
            }
            AccountRow(stringResource(R.string.about), chevron = true, onClick = onOpenAbout)
            HorizontalDivider(color = RabbleColors.Divider)
            AccountRow(
                stringResource(R.string.action_log_out),
                chevron = false,
                textColor = RabbleColors.LiveText,
                onClick = onLogout,
            )
            if (BuildConfig.DEBUG) {
                HorizontalDivider(color = RabbleColors.Divider)
                AccountRow(
                    stringResource(R.string.me_debug_crash_label),
                    chevron = false,
                    textColor = RabbleColors.TextTertiary,
                    onClick = { throw RuntimeException("Debug: forced crash from Me screen") },
                )
            }
        }
    }
}

@Composable
private fun AccountRow(
    label: String,
    onClick: () -> Unit,
    chevron: Boolean = true,
    textColor: Color = RabbleColors.Text,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .height(48.dp)
            .clickable(role = Role.Button, onClick = onClick),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, color = textColor, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
        if (chevron) {
            Icon(
                Icons.AutoMirrored.Filled.ArrowForward,
                contentDescription = null,
                tint = RabbleColors.TextTertiary,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}
