package radio.rabble.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DatePicker
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import kotlinx.coroutines.launch
import radio.rabble.android.R
import radio.rabble.android.Tags
import radio.rabble.android.data.Invitee
import radio.rabble.android.data.Me
import radio.rabble.android.data.RabbleApi
import radio.rabble.android.data.audienceHasMode
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/**
 * The "Start a show" form, mirroring the web's CreateSpaceForm:
 * an optional title, up to three topic tags, a "when" picker (start now /
 * schedule for later) and, for start-now, who may join. Scheduling and a
 * restricted audience need a paid plan; without one those options stay
 * visible but locked and tagged "Paid".
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CreateShowScreen(
    api: RabbleApi,
    onStarted: (String) -> Unit,
    onScheduled: () -> Unit,
    onBack: () -> Unit,
    onOpenPlans: () -> Unit,
) {
    val scope = rememberCoroutineScope()

    var me by remember { mutableStateOf<Me?>(null) }
    LaunchedEffect(Unit) {
        me = runCatching { api.me() }.getOrNull()
    }
    val paidFeatures = me?.paidFeatures ?: false
    val defaultTitle = me?.let { defaultShowTitle(it.handle, it.displayName) } ?: ""

    var title by remember { mutableStateOf("") }
    var tags by remember { mutableStateOf<List<String>>(emptyList()) }
    var scheduleMode by remember { mutableStateOf(false) }
    var scheduleLockedNote by remember { mutableStateOf(false) }
    var scheduledAt by remember { mutableStateOf(nextQuarterHour(LocalDateTime.now())) }
    var audience by remember { mutableStateOf("public") }
    var invitees by remember { mutableStateOf<List<Invitee>>(emptyList()) }
    var submitting by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var showDatePicker by remember { mutableStateOf(false) }
    var showTimePicker by remember { mutableStateOf(false) }
    var pendingDate by remember { mutableStateOf<LocalDate?>(null) }

    // Pre-computed in the composable body (a composable context) so the
    // non-composable submit() below can reuse them.
    val strTitleRequired = stringResource(R.string.create_title_required_schedule)
    val strErrorGeneric = stringResource(R.string.create_error_generic)

    val toggleTag: (String) -> Unit = { tag ->
        tags = if (tag in tags) tags - tag
        else if (tags.size < MAX_TAGS) tags + tag
        else tags
    }

    fun submit() {
        if (submitting) return
        if (scheduleMode && title.isBlank()) {
            error = strTitleRequired
            return
        }
        error = null
        submitting = true
        scope.launch {
            try {
                val show = if (scheduleMode) {
                    api.createShow(
                        title = title.trim().ifBlank { null },
                        tags = tags,
                        startNow = false,
                        scheduledAt = scheduledAt.atZone(ZoneId.systemDefault()).toInstant().toString(),
                    )
                } else {
                    api.createShow(
                        title = title.trim().ifBlank { null },
                        tags = tags,
                        startNow = true,
                        audience = audience,
                        inviteDids = if (audienceHasMode(audience, "invited")) invitees else null,
                    )
                }
                if (scheduleMode) onScheduled() else onStarted(show.id)
            } catch (e: Exception) {
                error = e.message ?: strErrorGeneric
                submitting = false
            }
        }
    }

    Scaffold(
        containerColor = RabbleColors.Bg,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = RabbleColors.Bg),
                title = { Text(stringResource(R.string.create_title)) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
            )
        },
    ) { padding ->
        Column(
            Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(20.dp),
        ) {
            // Title
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    buildString {
                        append(stringResource(R.string.create_title_label))
                        if (!scheduleMode) append("  ").append(stringResource(R.string.create_title_optional))
                    },
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                OutlinedTextField(
                    value = title,
                    onValueChange = { title = it.take(200) },
                    singleLine = true,
                    placeholder = {
                        Text(
                            if (scheduleMode) stringResource(R.string.create_title_placeholder_schedule)
                            else defaultTitle
                        )
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            // Tags
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    stringResource(R.string.create_tags_label, MAX_TAGS),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Tags.CATEGORIES.forEach { tag ->
                        val selected = tag in tags
                        val disabled = !selected && tags.size >= MAX_TAGS
                        Row(
                            modifier = Modifier
                                .heightIn(min = 44.dp)
                                .clip(RoundedCornerShape(999.dp))
                                .background(if (selected) RabbleColors.Accent else RabbleColors.Surface)
                                .border(
                                    1.dp,
                                    if (selected) RabbleColors.Accent else RabbleColors.Border,
                                    RoundedCornerShape(999.dp),
                                )
                                .then(
                                    if (disabled) Modifier
                                    else Modifier.clickable(role = Role.Button) { toggleTag(tag) },
                                )
                                .padding(horizontal = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                tag,
                                color = if (selected) RabbleColors.TextOnAccent else RabbleColors.TextSecondary,
                                style = MaterialTheme.typography.labelMedium,
                            )
                        }
                    }
                }
                Text(
                    stringResource(R.string.create_tags_count, tags.size, MAX_TAGS),
                    color = RabbleColors.TextTertiary,
                    style = MaterialTheme.typography.bodySmall,
                )
            }

            // When
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    stringResource(R.string.create_when_label),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                ModeOption(
                    selected = !scheduleMode,
                    label = stringResource(R.string.create_mode_now_label),
                    hint = stringResource(R.string.create_mode_now_hint),
                    locked = false,
                    onClick = { scheduleMode = false },
                )
                ModeOption(
                    selected = scheduleMode,
                    label = stringResource(R.string.create_mode_schedule_label),
                    hint = stringResource(R.string.create_mode_schedule_hint),
                    locked = !paidFeatures,
                    onClick = {
                        if (paidFeatures) {
                            scheduleLockedNote = false
                            scheduleMode = true
                        } else {
                            scheduleLockedNote = true
                        }
                    },
                )
                if (scheduleLockedNote) {
                    Text(
                        stringResource(R.string.create_schedule_locked_note),
                        color = RabbleColors.TextSecondary,
                        style = MaterialTheme.typography.bodySmall,
                    )
                    SeePlansLink(onOpenPlans)
                }
            }

            if (scheduleMode) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        stringResource(R.string.create_schedule_label),
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                    OutlinedButton(
                        onClick = { showDatePicker = true },
                        modifier = Modifier.fillMaxWidth().height(48.dp),
                    ) {
                        Text(formatDateTime(scheduledAt))
                    }
                    Text(
                        stringResource(R.string.create_schedule_hint),
                        color = RabbleColors.TextTertiary,
                        style = MaterialTheme.typography.bodySmall,
                    )
                    Text(
                        stringResource(R.string.create_schedule_note),
                        color = RabbleColors.TextTertiary,
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            } else {
                AudiencePicker(
                    audience = audience,
                    onAudienceChange = { audience = it },
                    invitees = invitees,
                    onInviteesChange = { invitees = it },
                    locked = !paidFeatures,
                    searchActors = { q -> api.searchActors(q) },
                    disabled = submitting,
                    onOpenPlans = onOpenPlans,
                )
            }

            error?.let {
                Text(
                    it,
                    color = RabbleColors.LiveText,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }

            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                OutlinedButton(
                    onClick = onBack,
                    modifier = Modifier.weight(1f).height(48.dp),
                ) {
                    Text(stringResource(R.string.action_cancel))
                }
                Button(
                    onClick = { submit() },
                    enabled = !submitting,
                    modifier = Modifier.weight(1f).height(48.dp),
                ) {
                    if (submitting) {
                        CircularProgressIndicator(
                            color = RabbleColors.TextOnAccent,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(Modifier.width(8.dp))
                    }
                    Text(
                        if (submitting) stringResource(R.string.create_submitting)
                        else if (scheduleMode) stringResource(R.string.create_submit_schedule)
                        else stringResource(R.string.create_submit_now),
                    )
                }
            }
        }
    }

    if (showDatePicker) {
        val datePickerState = rememberDatePickerState(
            initialSelectedDateMillis = scheduledAt.toLocalDate()
                .atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli(),
        )
        Dialog(onDismissRequest = { showDatePicker = false }) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                DatePicker(state = datePickerState)
                TextButton(
                    onClick = {
                        datePickerState.selectedDateMillis?.let { millis ->
                            pendingDate = Instant.ofEpochMilli(millis).atZone(ZoneOffset.UTC).toLocalDate()
                        }
                        showDatePicker = false
                        showTimePicker = true
                    },
                ) { Text(stringResource(R.string.action_done)) }
            }
        }
    }

    if (showTimePicker) {
        val timePickerState = rememberTimePickerState(
            initialHour = scheduledAt.hour,
            initialMinute = scheduledAt.minute,
        )
        Dialog(onDismissRequest = { showTimePicker = false }) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                TimePicker(state = timePickerState)
                TextButton(
                    onClick = {
                        val base = pendingDate ?: scheduledAt.toLocalDate()
                        scheduledAt = LocalDateTime.of(base, LocalTime.of(timePickerState.hour, timePickerState.minute))
                            .let { snapToQuarter(it) }
                            .let { clampTo30Days(it) }
                        showTimePicker = false
                    },
                ) { Text(stringResource(R.string.action_done)) }
            }
        }
    }
}

/** A labelled radio-style option used by the "When" picker. */
@Composable
private fun ModeOption(
    selected: Boolean,
    label: String,
    hint: String,
    locked: Boolean,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .border(
                1.5.dp,
                if (selected) RabbleColors.Accent else RabbleColors.Border,
                RoundedCornerShape(8.dp),
            )
            .background(if (selected) RabbleColors.AccentMuted else RabbleColors.Surface)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(label, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                if (locked) PaidTag()
            }
            Text(hint, color = RabbleColors.TextTertiary, style = MaterialTheme.typography.bodySmall)
        }
    }
}

/**
 * Mirrors `defaultShowTitle` in src/lib/spaces.ts: the title a Start-now
 * show gets when the host leaves the title blank, shown as that field's
 * placeholder instead of a generic hint.
 */
internal fun defaultShowTitle(handle: String, displayName: String?): String {
    val trimmedHandle = handle.trim().ifBlank { "new host" }
    val fallback = if (trimmedHandle.startsWith("@")) trimmedHandle else "@$trimmedHandle"
    val name = displayName?.trim()?.ifBlank { null } ?: fallback
    return "The $name show"
}

private const val MAX_TAGS = 3

/** Next 15-minute boundary strictly after [from] (mirrors the web default). */
private fun nextQuarterHour(from: LocalDateTime): LocalDateTime {
    val c = from.withSecond(0).withNano(0)
    val add = if (c.minute % 15 == 0) 15L else (15 - c.minute % 15).toLong()
    return c.plusMinutes(add)
}

/** Snap [ldt] to the nearest 15-minute boundary (rounding to nearest). */
private fun snapToQuarter(ldt: LocalDateTime): LocalDateTime {
    val snapped = ((ldt.minute + 7) / 15) * 15
    return ldt
        .withMinute(snapped % 60)
        .plusHours((snapped / 60).toLong())
        .withSecond(0)
        .withNano(0)
}

/** Clamp to no more than 30 days out, on a 15-minute boundary. */
private fun clampTo30Days(ldt: LocalDateTime): LocalDateTime {
    val cap = LocalDateTime.now().plusDays(30)
    if (ldt.isAfter(cap)) {
        val c = cap.withSecond(0).withNano(0)
        return c.withMinute(c.minute / 15 * 15)
    }
    return ldt
}

internal fun formatDateTime(ldt: LocalDateTime, locale: java.util.Locale = java.util.Locale.getDefault()): String =
    ldt.format(
        DateTimeFormatter.ofLocalizedDateTime(
            java.time.format.FormatStyle.MEDIUM,
            java.time.format.FormatStyle.SHORT,
        ).withLocale(locale),
    )
