package radio.rabble.android.ui

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import radio.rabble.android.BuildConfig
import radio.rabble.android.R
import radio.rabble.android.data.Diagnostics
import radio.rabble.android.data.ServerStore

private const val KOFI_URL = "https://ko-fi.com/jgarr"

/**
 * The "About" row on My shows: app name, version, and the Ko-fi support link.
 * Tapping the version line seven times reveals the server switch (issue #569).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AboutScreen(
    onBack: () -> Unit,
    activeServer: String,
    onServerSelected: (String) -> Unit,
) {
    val context = LocalContext.current
    var taps by remember { mutableIntStateOf(0) }
    var pickerVisible by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { Diagnostics.screen = "about" }
    Scaffold(
        containerColor = RabbleColors.Bg,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = RabbleColors.Bg),
                title = { Text(stringResource(R.string.about), fontWeight = FontWeight.SemiBold) },
                navigationIcon = {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back)) }
                },
            )
        },
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.TopCenter) {
            Column(
                Modifier.fillMaxWidth().widthIn(max = ContentMaxWidth).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Card {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Wordmark()
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(44.dp)
                                .clickable(
                                    indication = null,
                                    interactionSource = remember { MutableInteractionSource() },
                                ) {
                                    taps++
                                    if (taps >= 7) {
                                        taps = 0
                                        pickerVisible = true
                                    }
                                },
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text(
                                stringResource(R.string.about_version, BuildConfig.VERSION_NAME),
                                color = RabbleColors.TextSecondary,
                                style = MaterialTheme.typography.labelSmall,
                            )
                            if (activeServer != ServerStore.RADIO) {
                                Text(
                                    activeServer.removePrefix("https://"),
                                    color = RabbleColors.TextTertiary,
                                    style = MaterialTheme.typography.labelSmall,
                                )
                            }
                        }
                    }
                }
                Button(
                    onClick = {
                        try {
                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(KOFI_URL)))
                        } catch (e: ActivityNotFoundException) {
                            // No app can handle it (no browser installed); nothing more to do.
                        }
                    },
                    modifier = Modifier.fillMaxWidth().height(48.dp),
                ) {
                    Text(stringResource(R.string.about_support_kofi))
                }
            }
        }
    }
    if (pickerVisible) {
        AlertDialog(
            onDismissRequest = { pickerVisible = false },
            confirmButton = {
                TextButton(onClick = { pickerVisible = false }) {
                    Text(stringResource(R.string.action_cancel))
                }
            },
            title = { Text(stringResource(R.string.server_picker_title)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    ServerStore.SERVERS.forEach { url ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(48.dp)
                                .clickable {
                                    pickerVisible = false
                                    if (url != activeServer) onServerSelected(url)
                                },
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Text(url.removePrefix("https://"), style = MaterialTheme.typography.bodyLarge)
                            if (url == activeServer) {
                                Icon(
                                    Icons.Default.Check,
                                    contentDescription = stringResource(R.string.server_current),
                                    tint = RabbleColors.Accent,
                                )
                            }
                        }
                    }
                }
            },
        )
    }
}
