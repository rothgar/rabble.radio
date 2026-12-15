package radio.rabble.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.material3.IconButton
import androidx.compose.material3.Icon
import androidx.compose.material.icons.outlined.LightMode
import androidx.compose.material.icons.outlined.DarkMode
import androidx.compose.material.icons.outlined.BrightnessAuto
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Search
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import radio.rabble.android.R
import radio.rabble.android.Tags
import radio.rabble.android.data.Diagnostics
import radio.rabble.android.data.HostEligibility
import radio.rabble.android.data.Me
import radio.rabble.android.data.RabbleApi
import radio.rabble.android.data.SessionStore
import radio.rabble.android.data.Show
import radio.rabble.android.data.Station
import radio.rabble.android.data.WeeklyShowUsage

sealed interface HomeState {
    data object Loading : HomeState
    data class Ready(val shows: List<Show>) : HomeState
    data class Failed(val message: String) : HomeState
}

/**
 * The landing screen: every visible show (on air first), the "Start a show"
 * call to action for signed-in users, and the stations to browse by topic.
 * Mirrors /stations on the web.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(
    api: RabbleApi,
    session: SessionStore,
    sessionVersion: Int,
    onOpenShow: (String) -> Unit,
    onOpenStation: (String) -> Unit,
    onOpenHost: (String) -> Unit,
    onCreateShow: () -> Unit,
    onLogin: () -> Unit,
    onOpenMe: () -> Unit,
    onOpenPlans: () -> Unit,
) {
    val context = LocalContext.current
    var state by remember { mutableStateOf<HomeState>(HomeState.Loading) }
    var me by remember { mutableStateOf<Me?>(null) }
    var reload by remember { mutableStateOf(0) }
    var isRefreshing by remember { mutableStateOf(false) }
    var searchQuery by remember { mutableStateOf("") }
    var searchResults by remember { mutableStateOf<List<Show>?>(null) }
    var searching by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) { Diagnostics.screen = "home" }
    LaunchedEffect(searchQuery) {
        val q = searchQuery.trim()
        if (q.isEmpty()) {
            searchResults = null
            searching = false
            return@LaunchedEffect
        }
        // A new query cancels this coroutine; CancellationException must keep
        // propagating (not be swallowed below) or a cancelled search would
        // still overwrite fresher state with its own stale result.
        searching = true
        delay(SEARCH_DEBOUNCE_MS)
        searchResults = try {
            api.search(q)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            emptyList()
        }
        searching = false
    }
    LaunchedEffect(reload, sessionVersion) {
        // Keep the current list on screen while it refreshes (after sign-in,
        // or a pull to refresh); only the very first load shows the spinner.
        if (state !is HomeState.Ready) state = HomeState.Loading else isRefreshing = true
        // Profile and listing are independent requests; fetch them together.
        val meDeferred = async { if (session.hasSession()) runCatching { api.me() }.getOrNull() else null }
        state = try {
            HomeState.Ready(api.listShows())
        } catch (e: Exception) {
            if (state is HomeState.Ready) state else HomeState.Failed(e.message ?: context.getString(R.string.home_error_load))
        }
        me = meDeferred.await()
        isRefreshing = false
    }

    Scaffold(
        containerColor = RabbleColors.Bg,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = RabbleColors.Bg),
                title = { Wordmark(compact = true) },
                actions = {
                    ThemeAction()
                    FeedbackAction(api)
                    val user = me
                    if (user != null) {
                        val accountMenuDescription = stringResource(R.string.account_menu)
                        // No padding at 48dp: the plan ring well is 44dp, and anything shorter squashes it into an oval.
                        TextButton(
                            onClick = onOpenMe,
                            shape = CircleShape,
                            contentPadding = PaddingValues(0.dp),
                            modifier = Modifier
                                .size(48.dp)
                                .clearAndSetSemantics { contentDescription = accountMenuDescription },
                        ) {
                            // 36dp, not the 24dp a bare top-bar icon would use:
                            // below MIN_PLAN_RING_AVATAR_DP the ring is
                            // dropped, and the top bar is one of the places
                            // it's wanted (matches web's SiteHeader, also 36px).
                            PlanRing(user.planBadge, 36) { Avatar(user.displayName ?: user.handle, user.avatarUrl, 36) }
                        }
                    } else {
                        TextButton(onClick = onLogin, modifier = Modifier.height(44.dp)) { Text(stringResource(R.string.action_sign_in)) }
                    }
                },
            )
        },
    ) { padding ->
        when (val s = state) {
            HomeState.Loading -> Loading()
            is HomeState.Failed -> ErrorPanel(s.message) { reload++ }
            is HomeState.Ready -> HomeContent(
                shows = s.shows,
                api = api,
                signedIn = me != null,
                viewerDid = me?.did,
                hostEligibility = me?.hostEligibility,
                weeklyShowUsage = me?.weeklyShowUsage,
                padding = padding,
                isRefreshing = isRefreshing,
                onRefresh = { reload++ },
                onOpenShow = onOpenShow,
                onOpenStation = onOpenStation,
                onOpenHost = onOpenHost,
                onCreateShow = onCreateShow,
                onLogin = onLogin,
                onOpenPlans = onOpenPlans,
                searchQuery = searchQuery,
                onSearchQueryChange = { searchQuery = it },
                searchResults = searchResults,
                searching = searching,
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HomeContent(
    shows: List<Show>,
    api: RabbleApi,
    signedIn: Boolean,
    viewerDid: String?,
    hostEligibility: HostEligibility?,
    weeklyShowUsage: WeeklyShowUsage?,
    padding: PaddingValues,
    isRefreshing: Boolean,
    onRefresh: () -> Unit,
    onOpenShow: (String) -> Unit,
    onOpenStation: (String) -> Unit,
    onOpenHost: (String) -> Unit,
    onCreateShow: () -> Unit,
    onLogin: () -> Unit,
    onOpenPlans: () -> Unit,
    searchQuery: String,
    onSearchQueryChange: (String) -> Unit,
    searchResults: List<Show>?,
    searching: Boolean,
) {
    val sections = buildHomeSections(shows)
    val forYou = sections.forYou
    val onAir = sections.onAir
    val offAir = sections.popular
    val stations = Tags.CATEGORIES.mapNotNull { tag ->
        val inStation = shows.filter { Tags.primaryTagOf(it.tags) == tag }
        if (inStation.isEmpty()) null else Station(tag, inStation)
    }

    val wide = isWideScreen()
    val gutter = if (wide) 24.dp else 16.dp
    val pullState = rememberPullToRefreshState()
    // One column on the cover screen, two (or more) once unfolded; headers span the row.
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
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
    LazyVerticalGrid(
        columns = GridCells.Adaptive(minSize = 320.dp),
        contentPadding = PaddingValues(
            start = gutter, end = gutter,
            top = padding.calculateTopPadding() + 8.dp,
            bottom = padding.calculateBottomPadding() + 24.dp,
        ),
        verticalArrangement = Arrangement.spacedBy(12.dp),
        horizontalArrangement = Arrangement.spacedBy(16.dp),
        modifier = Modifier.fillMaxSize().widthIn(max = ContentMaxWidth),
    ) {
        item(span = { GridItemSpan(maxLineSpan) }) {
            Column {
                Text(stringResource(R.string.home_title), style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
                Text(stringResource(R.string.home_subtitle), color = RabbleColors.TextSecondary)
            }
        }
        item(span = { GridItemSpan(maxLineSpan) }) {
            SearchField(searchQuery, onSearchQueryChange)
        }
        val trimmedSearch = searchQuery.trim()
        if (trimmedSearch.isNotEmpty()) {
            if (searching && searchResults == null) {
                item(span = { GridItemSpan(maxLineSpan) }) {
                    Text(stringResource(R.string.home_searching_ellipsis), color = RabbleColors.TextSecondary, style = MaterialTheme.typography.bodySmall)
                }
            } else if ((searchResults ?: emptyList()).isEmpty()) {
                item(span = { GridItemSpan(maxLineSpan) }) {
                    Text(
                        stringResource(R.string.home_search_empty, trimmedSearch),
                        color = RabbleColors.TextSecondary,
                        modifier = Modifier.padding(vertical = 8.dp),
                    )
                }
            } else {
                items(searchResults ?: emptyList(), key = { "search-" + it.id }) { ShowCard(it, api, signedIn, viewerDid, onOpenShow, onOpenHost) }
            }
        }
        item(span = { GridItemSpan(maxLineSpan) }) {
            StartShowCard(signedIn, hostEligibility, weeklyShowUsage, onCreateShow, onLogin, onOpenPlans)
        }
        if (shows.isEmpty()) {
            item(span = { GridItemSpan(maxLineSpan) }) {
                Column(
                    Modifier.fillMaxWidth().padding(vertical = 32.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(stringResource(R.string.home_no_shows), style = MaterialTheme.typography.titleMedium)
                    Text(
                        if (signedIn) stringResource(R.string.home_no_shows_signed_in) else stringResource(R.string.home_no_shows_signed_out),
                        color = RabbleColors.TextSecondary,
                        modifier = Modifier.padding(top = 8.dp),
                    )
                }
            }
        }
        if (forYou.isNotEmpty()) {
            item(span = { GridItemSpan(maxLineSpan) }) {
                Column {
                    SectionLabel(stringResource(R.string.home_section_for_you))
                    Text(stringResource(R.string.home_for_you_subtitle), color = RabbleColors.TextSecondary, style = MaterialTheme.typography.bodySmall)
                }
            }
            items(forYou, key = { "fy-" + it.id }) { ShowCard(it, api, signedIn, viewerDid, onOpenShow, onOpenHost) }
        }
        if (onAir.isNotEmpty()) {
            item(span = { GridItemSpan(maxLineSpan) }) { SectionLabel(stringResource(R.string.home_section_on_air)) }
            items(onAir, key = { "live-" + it.id }) { ShowCard(it, api, signedIn, viewerDid, onOpenShow, onOpenHost) }
        }
        if (offAir.isNotEmpty()) {
            item(span = { GridItemSpan(maxLineSpan) }) { SectionLabel(if (sections.anyLive) stringResource(R.string.home_section_popular_mixed) else stringResource(R.string.home_section_popular)) }
            items(offAir, key = { it.id }) { ShowCard(it, api, signedIn, viewerDid, onOpenShow, onOpenHost) }
        }
        if (stations.isNotEmpty()) {
            item(span = { GridItemSpan(maxLineSpan) }) {
                Column {
                    Spacer(Modifier.height(8.dp))
                    SectionLabel(stringResource(R.string.home_section_stations))
                    Text(stringResource(R.string.home_stations_subtitle), color = RabbleColors.TextSecondary, style = MaterialTheme.typography.bodySmall)
                }
            }
            item(span = { GridItemSpan(maxLineSpan) }) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    stations.forEach { station -> StationChip(station) { onOpenStation(station.tag) } }
                }
            }
        }
    }
    }
    }
}

/** Matches the web SearchBox's debounce (src/components/SearchBox.tsx). */
private const val SEARCH_DEBOUNCE_MS = 250L

@Composable
private fun SearchField(query: String, onQueryChange: (String) -> Unit) {
    OutlinedTextField(
        value = query,
        onValueChange = onQueryChange,
        // One line only: a wrapping label grows the field past 56dp on narrow
        // phones; it ellipsizes instead.
        label = {
            Text(
                stringResource(R.string.home_search_label),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        },
        placeholder = {
            Text(
                stringResource(R.string.home_search_placeholder),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        },
        singleLine = true,
        leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null, tint = RabbleColors.TextTertiary) },
        trailingIcon = {
            if (query.isNotEmpty()) {
                IconButton(onClick = { onQueryChange("") }) {
                    Icon(Icons.Filled.Close, contentDescription = stringResource(R.string.action_clear_search), tint = RabbleColors.TextTertiary)
                }
            }
        },
        modifier = Modifier.fillMaxWidth(),
    )
}

@Composable
private fun StartShowCard(
    signedIn: Boolean,
    hostEligibility: HostEligibility?,
    weeklyShowUsage: WeeklyShowUsage?,
    onCreateShow: () -> Unit,
    onLogin: () -> Unit,
    onOpenPlans: () -> Unit,
) {
    Card {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(stringResource(R.string.start_show_title), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            Text(
                if (signedIn) stringResource(R.string.start_show_body_signed_in)
                else stringResource(R.string.start_show_body_signed_out),
                color = RabbleColors.TextSecondary,
                style = MaterialTheme.typography.bodySmall,
            )
            if (signedIn && hostEligibility?.eligible == false) {
                // The requirement, in place of the form: same copy as web's
                // /stations/new.
                Text(hostEligibility.ineligibleMessage(), color = RabbleColors.LiveText, style = MaterialTheme.typography.bodySmall)
            } else if (signedIn) {
                weeklyShowUsage?.let { WeeklyShowUsageNotice(it, onOpenPlans) }
                Button(onClick = onCreateShow, modifier = Modifier.fillMaxWidth().height(48.dp)) {
                    SignalMark(moment = SignalMoment.Quiet, size = 18.dp)
                    Spacer(Modifier.width(8.dp))
                    Text(stringResource(R.string.action_start_a_show))
                }
            } else {
                OutlinedButton(onClick = onLogin, modifier = Modifier.fillMaxWidth().height(48.dp)) { Text(stringResource(R.string.home_sign_in_to_start)) }
            }
        }
    }
}

@Composable
private fun StationChip(station: Station, onClick: () -> Unit) {
    Row(
        Modifier
            .clickable(role = Role.Button, onClick = onClick)
            .padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Pill("${station.tag} · ${station.shows.size}" + if (station.liveCount > 0) stringResource(R.string.station_on_air_suffix) else "")
    }
}

/** Cycles the appearance preference: system -> light -> dark. */
@Composable
private fun ThemeAction() {
    val context = LocalContext.current
    val pref = ThemePreference.current.value
    IconButton(onClick = { ThemePreference.set(context, ThemePreference.next(pref)) }) {
        Icon(
            when (pref) {
                ThemePreference.LIGHT -> Icons.Outlined.LightMode
                ThemePreference.DARK -> Icons.Outlined.DarkMode
                else -> Icons.Outlined.BrightnessAuto
            },
            contentDescription = stringResource(R.string.theme_appearance_desc, ThemePreference.label(pref)),
            tint = RabbleColors.TextSecondary,
        )
    }
}
