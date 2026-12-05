package radio.rabble.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Feedback
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import radio.rabble.android.R
import radio.rabble.android.data.Diagnostics
import radio.rabble.android.data.RabbleApi

/** Top-bar entry point: tap to open the report dialog. */
@Composable
fun FeedbackAction(api: RabbleApi, showId: String? = null) {
    var open by remember { mutableStateOf(false) }
    IconButton(onClick = { open = true }) {
        Icon(Icons.Outlined.Feedback, contentDescription = stringResource(R.string.feedback_report_a_problem), tint = RabbleColors.TextSecondary)
    }
    if (open) FeedbackDialog(api = api, showId = showId, onDismiss = { open = false })
}

/**
 * Problem report: a category, a message, and everything [Diagnostics] knows
 * (screen, room state, device, display, network, recent API errors).
 */
@Composable
fun FeedbackDialog(api: RabbleApi, showId: String?, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var category by remember { mutableStateOf("problem") }
    var message by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var sent by remember { mutableStateOf(false) }
    val categories = listOf(
        "problem" to stringResource(R.string.feedback_category_problem),
        "idea" to stringResource(R.string.feedback_category_idea),
        "other" to stringResource(R.string.feedback_category_other),
    )
    val requiredError = stringResource(R.string.feedback_error_required)
    val sendFailedError = stringResource(R.string.feedback_error_send_failed)

    fun send() {
        if (busy) return
        if (message.isBlank()) { error = requiredError; return }
        busy = true
        error = null
        scope.launch {
            try {
                api.sendFeedback(message.trim(), category, showId, Diagnostics.collect(context))
                sent = true
            } catch (e: Exception) {
                error = e.message ?: sendFailedError
            } finally {
                busy = false
            }
        }
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = RabbleColors.Surface,
        title = { Text(if (sent) stringResource(R.string.feedback_sent_title) else stringResource(R.string.feedback_report_a_problem), color = RabbleColors.Text) },
        text = {
            if (sent) {
                Text(
                    stringResource(R.string.feedback_sent_body),
                    color = RabbleColors.TextSecondary,
                )
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(
                        stringResource(R.string.feedback_prompt),
                        color = RabbleColors.TextSecondary,
                        style = MaterialTheme.typography.bodySmall,
                    )
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        categories.forEach { (value, label) ->
                            FilterChip(selected = category == value, onClick = { category = value }, label = { Text(label) })
                        }
                    }
                    OutlinedTextField(
                        value = message,
                        onValueChange = { message = it.take(4000) },
                        label = { Text(stringResource(R.string.feedback_details_label)) },
                        placeholder = { Text(stringResource(R.string.feedback_details_placeholder)) },
                        minLines = 4,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    error?.let { Text(it, color = RabbleColors.LiveText, style = MaterialTheme.typography.bodySmall) }
                }
            }
        },
        confirmButton = {
            if (sent) {
                Button(onClick = onDismiss) { Text(stringResource(R.string.action_done)) }
            } else {
                Button(onClick = ::send, enabled = !busy) { Text(if (busy) stringResource(R.string.feedback_sending_ellipsis) else stringResource(R.string.feedback_send_report)) }
            }
        },
        dismissButton = { if (!sent) TextButton(onClick = onDismiss, modifier = Modifier.height(44.dp)) { Text(stringResource(R.string.action_cancel)) } },
    )
}
