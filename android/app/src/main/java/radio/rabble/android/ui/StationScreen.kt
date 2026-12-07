package radio.rabble.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import radio.rabble.android.R
import radio.rabble.android.data.Me
import radio.rabble.android.data.RabbleApi
import radio.rabble.android.data.SessionStore
import radio.rabble.android.data.Show

sealed interface StationState {
    data object Loading : StationState
    data class Ready(val shows: List<Show>) : StationState
    data class Failed(val message: String) : StationState
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun StationScreen(api: RabbleApi, session: SessionStore, tag: String, onOpenShow: (String) -> Unit, onOpenHost: (String) -> Unit, onBack: () -> Unit) {
    val context = LocalContext.current
    var state by remember { mutableStateOf<StationState>(StationState.Loading) }
    var reload by remember { mutableStateOf(0) }
    var isRefreshing by remember { mutableStateOf(false) }
    var me by remember { mutableStateOf<Me?>(null) }

    LaunchedEffect(Unit) { me = if (session.hasSession()) runCatching { api.me() }.getOrNull() else null }
    LaunchedEffect(tag) { radio.rabble.android.data.Diagnostics.screen = "station/$tag" }
    LaunchedEffect(tag, reload) {
        // Keep the current list on screen for a pull to refresh; only the
        // very first load shows the spinner.
        if (state !is StationState.Ready) state = StationState.Loading else isRefreshing = true
        state = try {
            StationState.Ready(api.showsForStation(tag))
        } catch (e: Exception) {
            if (state is StationState.Ready) state else StationState.Failed(e.message ?: context.getString(R.string.station_error_load))
        }
        isRefreshing = false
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
                title = { Text(tag, fontWeight = FontWeight.SemiBold) },
            )
        },
    ) { padding ->
        when (val s = state) {
            StationState.Loading -> Loading()
            is StationState.Failed -> ErrorPanel(s.message) { reload++ }
            is StationState.Ready -> ShowList(s.shows, api, session.hasSession(), me?.did, tag, padding, isRefreshing, { reload++ }, onOpenShow, onOpenHost)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ShowList(
    shows: List<Show>,
    api: RabbleApi,
    signedIn: Boolean,
    viewerDid: String?,
    tag: String,
    padding: PaddingValues,
    isRefreshing: Boolean,
    onRefresh: () -> Unit,
    onOpen: (String) -> Unit,
    onOpenHost: (String) -> Unit,
) {
    if (shows.isEmpty()) {
        Column(
            Modifier.fillMaxSize().padding(padding).padding(24.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(stringResource(R.string.station_empty_title), style = MaterialTheme.typography.titleMedium)
            Text(stringResource(R.string.station_empty_body, tag), color = RabbleColors.TextSecondary, modifier = Modifier.padding(top = 8.dp))
        }
        return
    }
    val gutter = if (isWideScreen()) 24.dp else 16.dp
    val pullState = rememberPullToRefreshState()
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
                bottom = padding.calculateBottomPadding() + 16.dp,
            ),
            verticalArrangement = Arrangement.spacedBy(12.dp),
            horizontalArrangement = Arrangement.spacedBy(16.dp),
            modifier = Modifier.fillMaxSize().widthIn(max = ContentMaxWidth),
        ) {
            items(shows, key = { it.id }) { show -> ShowCard(show, api, signedIn, viewerDid, onOpen, onOpenHost) }
        }
    }
    }
}
