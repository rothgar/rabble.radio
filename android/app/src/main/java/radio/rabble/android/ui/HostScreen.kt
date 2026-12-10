package radio.rabble.android.ui

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.NotificationsActive
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import radio.rabble.android.R
import radio.rabble.android.data.Diagnostics
import radio.rabble.android.data.HostPage
import radio.rabble.android.data.HostShowPodcast
import radio.rabble.android.data.Me
import radio.rabble.android.data.RabbleApi
import radio.rabble.android.data.SessionStore

sealed interface HostPageState {
    data object Loading : HostPageState
    data class Ready(val page: HostPage) : HostPageState
    data class Failed(val message: String) : HostPageState
}

/**
 * A host's own public page (mirroring the web's
 * `/hosts/<handle>`): avatar, display name, handle, a follow button,
 * their live show, upcoming scheduled shows, past shows with a replay,
 * their published shows as podcast cards and the stations they've hosted in.
 * Reached from a host's name/avatar on a show card or the show screen's host
 * row, keyed by DID since the apps already know it from the show they came
 * from.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HostScreen(
    api: RabbleApi,
    session: SessionStore,
    hostDid: String,
    onOpenShow: (String) -> Unit,
    onOpenStation: (String) -> Unit,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    var state by remember { mutableStateOf<HostPageState>(HostPageState.Loading) }
    var reload by remember { mutableStateOf(0) }
    var me by remember { mutableStateOf<Me?>(null) }

    LaunchedEffect(hostDid) { Diagnostics.screen = "host/$hostDid" }
    LaunchedEffect(Unit) { me = if (session.hasSession()) runCatching { api.me() }.getOrNull() else null }
    LaunchedEffect(hostDid, reload) {
        state = HostPageState.Loading
        state = try {
            HostPageState.Ready(api.hostPage(hostDid))
        } catch (e: Exception) {
            HostPageState.Failed(e.message ?: context.getString(R.string.host_page_error_load))
        }
    }

    Scaffold(
        containerColor = RabbleColors.Bg,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = RabbleColors.Bg),
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
                title = {
                    val ready = state as? HostPageState.Ready
                    if (ready != null) {
                        val host = ready.page.host
                        Text(host.displayName?.takeIf { it.isNotBlank() } ?: host.handle, fontWeight = FontWeight.SemiBold, maxLines = 1)
                    }
                },
            )
        },
    ) { padding ->
        when (val s = state) {
            HostPageState.Loading -> Loading()
            is HostPageState.Failed -> ErrorPanel(s.message) { reload++ }
            is HostPageState.Ready -> HostPageBody(s.page, api, session.hasSession(), me?.did, padding, onOpenShow, onOpenStation)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HostPageBody(
    page: HostPage,
    api: RabbleApi,
    signedIn: Boolean,
    viewerDid: String?,
    padding: PaddingValues,
    onOpenShow: (String) -> Unit,
    onOpenStation: (String) -> Unit,
) {
    val live = page.shows.filter { it.isLive }
    val upcoming = page.shows
        .filter { !it.isLive && it.status == "scheduled" }
        .sortedBy { it.scheduledAt ?: "" }
    val past = page.shows
        .filter { !it.isLive && it.status != "scheduled" }
        .sortedByDescending { it.lastLiveAt ?: it.updatedAt }
    val hasContent = live.isNotEmpty() || upcoming.isNotEmpty() || past.isNotEmpty() ||
        page.podcastShows.isNotEmpty() || page.stationTags.isNotEmpty()

    Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.TopCenter) {
        LazyVerticalGrid(
            columns = GridCells.Adaptive(minSize = 320.dp),
            modifier = Modifier.fillMaxSize().widthIn(max = ContentMaxWidth),
            contentPadding = PaddingValues(16.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item(span = { GridItemSpan(maxLineSpan) }) {
                HostProfileHeader(page, api, signedIn)
            }
            if (!hasContent) {
                item(span = { GridItemSpan(maxLineSpan) }) {
                    Card {
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(stringResource(R.string.host_page_no_shows_yet), style = MaterialTheme.typography.titleMedium)
                            Text(
                                stringResource(R.string.host_page_no_shows_yet_hint),
                                color = RabbleColors.TextSecondary,
                                style = MaterialTheme.typography.bodySmall,
                            )
                        }
                    }
                }
            }
            if (live.isNotEmpty()) {
                item(span = { GridItemSpan(maxLineSpan) }) { SectionLabel(stringResource(R.string.host_page_live_now)) }
                items(live, key = { "live-" + it.id }) { show -> ShowCard(show, api, signedIn, viewerDid, onOpenShow) }
            }
            if (upcoming.isNotEmpty()) {
                item(span = { GridItemSpan(maxLineSpan) }) { SectionLabel(stringResource(R.string.host_page_upcoming)) }
                items(upcoming, key = { "up-" + it.id }) { show -> ShowCard(show, api, signedIn, viewerDid, onOpenShow) }
            }
            if (past.isNotEmpty()) {
                item(span = { GridItemSpan(maxLineSpan) }) { SectionLabel(stringResource(R.string.host_page_past_shows)) }
                items(past, key = { "past-" + it.id }) { show -> ShowCard(show, api, signedIn, viewerDid, onOpenShow) }
            }
            if (page.podcastShows.isNotEmpty()) {
                item(span = { GridItemSpan(maxLineSpan) }) {
                    val feedUrl = page.feedUrl
                    val context = LocalContext.current
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        SectionLabel(stringResource(R.string.host_page_podcasts))
                        if (feedUrl != null) {
                            Box(Modifier.defaultMinSize(minHeight = 44.dp).clickable { shareFeedUrl(context, feedUrl) }, contentAlignment = Alignment.CenterEnd) {
                                Text(
                                    stringResource(R.string.host_page_podcast_feed),
                                    color = RabbleColors.Accent2Dark,
                                    style = MaterialTheme.typography.labelSmall,
                                )
                            }
                        }
                    }
                }
                items(page.podcastShows, key = { "pod-" + it.spaceId }) { show -> PodcastShowCard(show, onOpenShow) }
            }
            if (page.stationTags.isNotEmpty()) {
                item(span = { GridItemSpan(maxLineSpan) }) { SectionLabel(stringResource(R.string.host_page_stations)) }
                item(span = { GridItemSpan(maxLineSpan) }) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        page.stationTags.forEach { tag ->
                            Box(
                                Modifier.defaultMinSize(minHeight = 44.dp).clickable { onOpenStation(tag) },
                                contentAlignment = Alignment.CenterStart,
                            ) { Pill(tag) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun HostProfileHeader(page: HostPage, api: RabbleApi, signedIn: Boolean) {
    val host = page.host
    val name = host.displayName?.takeIf { it.isNotBlank() } ?: host.handle
    val (following, busy, toggle) = rememberHostFollowToggle(api, host.did, page.following)
    Card {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (page.isSelf) {
                    HostAvatar(publicHostFor(host), 56)
                } else {
                    HostAvatarButton(publicHostFor(host), signedIn, following, busy, toggle, 56)
                }
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text(name, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, maxLines = 1)
                    Text("@${host.handle}", color = RabbleColors.TextSecondary, style = MaterialTheme.typography.labelSmall, maxLines = 1)
                }
            }
            if (!page.isSelf) {
                if (signedIn) {
                    Button(onClick = toggle, enabled = !busy, modifier = Modifier.fillMaxWidth().height(44.dp)) {
                        Icon(if (following) Icons.Filled.NotificationsActive else Icons.Outlined.Notifications, contentDescription = null)
                        Spacer(Modifier.width(8.dp))
                        Text(if (following) stringResource(R.string.host_page_following, name) else stringResource(R.string.host_follow_desc, name))
                    }
                }
            }
        }
    }
}

/** [HostPage]'s profile carries a field [radio.rabble.android.data.PublicHost] doesn't
 *  (isSupporter) and is missing isSystem — never true for a page with its own URL. */
private fun publicHostFor(host: radio.rabble.android.data.HostProfile) = radio.rabble.android.data.PublicHost(
    did = host.did,
    handle = host.handle,
    displayName = host.displayName,
    avatarUrl = host.avatarUrl,
    isSystem = false,
    planBadge = host.planBadge,
)

/** Mirrors [MeScreen]'s `shareFeedUrl`: the podcast feed is for a podcatcher, not a browser. */
private fun shareFeedUrl(context: android.content.Context, url: String) {
    val send = android.content.Intent(android.content.Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(android.content.Intent.EXTRA_SUBJECT, context.getString(R.string.host_page_podcast_feed))
        putExtra(android.content.Intent.EXTRA_TEXT, url)
    }
    context.startActivity(android.content.Intent.createChooser(send, context.getString(R.string.share_feed_chooser_title)))
}

/**
 * One of a host's shows as a podcast card: cover art, title, a two-line-
 * clamped description and "N episodes · <latest date>". Opens the show's
 * own feed page in a browser when it has one, otherwise the show screen —
 * mirroring the web host page's per-show cards.
 */
@Composable
private fun PodcastShowCard(show: HostShowPodcast, onOpenShow: (String) -> Unit) {
    val context = LocalContext.current
    Card(
        Modifier.clickable(role = Role.Button) {
            val url = show.pageUrl
            if (url != null) {
                try {
                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                } catch (e: ActivityNotFoundException) {
                    // No browser installed; nothing more to do.
                }
            } else {
                onOpenShow(show.spaceId)
            }
        },
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                Modifier
                    .size(64.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(RabbleColors.SurfaceRaised),
            ) {
                if (show.artUrl.isNotEmpty()) {
                    AsyncImage(
                        model = show.artUrl,
                        contentDescription = null,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize(),
                    )
                }
            }
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    show.title,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    show.description,
                    color = RabbleColors.TextSecondary,
                    style = MaterialTheme.typography.bodySmall,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    pluralStringResource(R.plurals.host_page_podcast_episodes, show.episodeCount, show.episodeCount) +
                        " · " +
                        formatWhen(show.latestAt),
                    color = RabbleColors.TextTertiary,
                    style = MaterialTheme.typography.labelSmall,
                )
            }
        }
    }
}
