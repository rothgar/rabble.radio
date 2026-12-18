package radio.rabble.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material.icons.filled.Tag
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DatePicker
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.TimePicker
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import kotlinx.coroutines.launch
import radio.rabble.android.R
import radio.rabble.android.Tags
import radio.rabble.android.data.Invitee
import radio.rabble.android.data.Me
import radio.rabble.android.data.RabbleApi
import radio.rabble.android.data.audienceHasMode
import radio.rabble.android.data.audienceModes
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/**
 * The "Start a show" form, mirroring the web's CreateSpaceForm: a top bar
 * with Cancel / Schedule / Go live, the host's avatar beside the title
 * field, a "who can join" pill, and icon buttons that open sheets for tags
 * and co-hosts. Scheduling, restricting who can join and inviting co-hosts
 * need a paid plan (src/lib/paid-features.ts); without one those sheets
 * explain that instead.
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
    var audience by remember { mutableStateOf("public") }
    var invitees by remember { mutableStateOf<List<Invitee>>(emptyList()) }
    var coHosts by remember { mutableStateOf<List<Invitee>>(emptyList()) }
    var scheduledAt by remember { mutableStateOf(nextQuarterHour(LocalDateTime.now())) }
    var submitting by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    // Which sheet is open; null means all are closed.
    var openSheet by remember { mutableStateOf<Sheet?>(null) }
    // Sheet drafts: edited inside the sheet, committed on Save.
    var draftAudience by remember { mutableStateOf("public") }
    var draftInvitees by remember { mutableStateOf<List<Invitee>>(emptyList()) }
    var draftTags by remember { mutableStateOf<List<String>>(emptyList()) }
    var draftCoHosts by remember { mutableStateOf<List<Invitee>>(emptyList()) }

    var showDatePicker by remember { mutableStateOf(false) }
    var showTimePicker by remember { mutableStateOf(false) }
    var pendingDate by remember { mutableStateOf<LocalDate?>(null) }

    // Pre-computed in the composable body (a composable context) so the
    // non-composable submit() below can reuse them.
    val strTitleRequired = stringResource(R.string.create_title_required_schedule)
    val strErrorGeneric = stringResource(R.string.create_error_generic)

    fun submitNow() {
        if (submitting) return
        error = null
        submitting = true
        scope.launch {
            try {
                val show = api.createShow(
                    title = title.trim().ifBlank { null },
                    tags = tags,
                    startNow = true,
                    audience = audience,
                    inviteDids = if (audienceHasMode(audience, "invited")) invitees else null,
                    coHostDids = coHosts.ifEmpty { null },
                )
                onStarted(show.id)
            } catch (e: Exception) {
                error = e.message ?: strErrorGeneric
                submitting = false
            }
        }
    }

    fun confirmSchedule() {
        if (submitting) return
        if (title.isBlank()) {
            error = strTitleRequired
            openSheet = null
            return
        }
        error = null
        submitting = true
        scope.launch {
            try {
                api.createShow(
                    title = title.trim(),
                    tags = tags,
                    startNow = false,
                    scheduledAt = scheduledAt.atZone(ZoneId.systemDefault()).toInstant().toString(),
                    coHostDids = coHosts.ifEmpty { null },
                )
                openSheet = null
                onScheduled()
            } catch (e: Exception) {
                error = e.message ?: strErrorGeneric
                submitting = false
                openSheet = null
            }
        }
    }

    Scaffold(
        containerColor = RabbleColors.Bg,
        topBar = {
            TopAppBar(
                title = {},
                colors = TopAppBarDefaults.topAppBarColors(containerColor = RabbleColors.Bg),
                navigationIcon = {
                    TextButton(onClick = onBack) {
                        Text(stringResource(R.string.action_cancel))
                    }
                },
                actions = {
                    TextButton(
                        onClick = { openSheet = Sheet.Schedule },
                        enabled = !submitting,
                    ) {
                        Text(stringResource(R.string.create_submit_schedule))
                    }
                    Button(onClick = { submitNow() }, enabled = !submitting) {
                        if (submitting) {
                            CircularProgressIndicator(
                                color = RabbleColors.TextOnAccent,
                                modifier = Modifier.size(16.dp),
                            )
                            Spacer(Modifier.width(8.dp))
                        }
                        Text(stringResource(R.string.create_go_live))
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
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            // Avatar + title
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Avatar(
                    name = me?.displayName ?: me?.handle.orEmpty(),
                    avatarUrl = me?.avatarUrl,
                    size = 44,
                )
                OutlinedTextField(
                    value = title,
                    onValueChange = { title = it.take(200) },
                    singleLine = true,
                    placeholder = { Text(defaultTitle) },
                    modifier = Modifier.weight(1f),
                )
            }

            // Who can join
            OutlinedButton(
                onClick = {
                    draftAudience = audience
                    draftInvitees = invitees
                    openSheet = Sheet.Audience
                },
                colors = ButtonDefaults.outlinedButtonColors(
                    containerColor = RabbleColors.Surface,
                    contentColor = RabbleColors.Text,
                ),
                border = BorderStroke(1.5.dp, RabbleColors.Border),
                shape = RoundedCornerShape(8.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp),
            ) {
                Text(
                    audiencePillLabel(
                        audience,
                        stringResource(R.string.audience_public_hint),
                        mapOf(
                            "followers" to stringResource(R.string.audience_followers_label),
                            "following" to stringResource(R.string.audience_following_label),
                            "invited" to stringResource(R.string.audience_invited_label),
                        ),
                    ),
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    textAlign = TextAlign.Start,
                )
                Icon(Icons.Filled.ExpandMore, contentDescription = null)
            }

            // Tags and co-hosts
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                CountedIconButton(
                    icon = Icons.Filled.Tag,
                    contentDescription = stringResource(R.string.create_tags_label),
                    count = if (openSheet == Sheet.Tags) draftTags.size else tags.size,
                    onClick = {
                        draftTags = tags
                        openSheet = Sheet.Tags
                    },
                )
                CountedIconButton(
                    icon = Icons.Filled.Groups,
                    contentDescription = stringResource(R.string.create_cohosts_label),
                    count = if (openSheet == Sheet.Cohosts) draftCoHosts.size else coHosts.size,
                    onClick = {
                        draftCoHosts = coHosts
                        openSheet = Sheet.Cohosts
                    },
                )
            }

            error?.let {
                Text(
                    it,
                    color = RabbleColors.LiveText,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
        }
    }

    when (openSheet) {
        Sheet.Audience -> ModalBottomSheet(onDismissRequest = { openSheet = null }) {
            AudienceSheetContent(
                draftAudience = draftAudience,
                onAudienceChange = { draftAudience = it },
                draftInvitees = draftInvitees,
                onInviteesChange = { draftInvitees = it },
                locked = !paidFeatures,
                searchActors = { q -> api.searchActors(q) },
                onOpenPlans = {
                    openSheet = null
                    onOpenPlans()
                },
                onSave = {
                    audience = draftAudience
                    invitees = draftInvitees
                    openSheet = null
                },
            )
        }

        Sheet.Tags -> ModalBottomSheet(onDismissRequest = { openSheet = null }) {
            Column(
                Modifier
                    .padding(horizontal = 20.dp)
                    .padding(bottom = 32.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(
                    stringResource(R.string.create_tags_label),
                    style = MaterialTheme.typography.titleMedium,
                )
                FlowRowTags(draftTags) { tag ->
                    draftTags = if (tag in draftTags) draftTags - tag else draftTags + tag
                }
                Button(
                    onClick = {
                        tags = draftTags
                        openSheet = null
                    },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(stringResource(R.string.create_save))
                }
            }
        }

        Sheet.Cohosts -> ModalBottomSheet(onDismissRequest = { openSheet = null }) {
            Column(
                Modifier
                    .padding(horizontal = 20.dp)
                    .padding(bottom = 32.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(
                    stringResource(R.string.create_cohosts_label),
                    style = MaterialTheme.typography.titleMedium,
                )
                if (paidFeatures) {
                    ActorSearchPicker(
                        selected = draftCoHosts,
                        onSelectedChange = { draftCoHosts = it },
                        searchActors = { q -> api.searchActors(q) },
                        searchPlaceholder = stringResource(R.string.create_cohost_search_placeholder),
                        emptyText = stringResource(R.string.create_cohost_none_yet),
                        removeLabelFormat = stringResource(R.string.create_cohost_remove),
                        maxItems = MAX_COHOSTS,
                    )
                    Button(
                        onClick = {
                            coHosts = draftCoHosts
                            openSheet = null
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(stringResource(R.string.create_save))
                    }
                } else {
                    Text(
                        stringResource(R.string.create_cohost_locked),
                        color = RabbleColors.TextSecondary,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    TextButton(onClick = {
                        openSheet = null
                        onOpenPlans()
                    }) {
                        Text(stringResource(R.string.create_see_plans))
                    }
                }
            }
        }

        Sheet.Schedule -> ModalBottomSheet(onDismissRequest = { openSheet = null }) {
            Column(
                Modifier
                    .padding(horizontal = 20.dp)
                    .padding(bottom = 32.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(
                    stringResource(R.string.create_submit_schedule),
                    style = MaterialTheme.typography.titleMedium,
                )
                if (paidFeatures) {
                    Text(
                        stringResource(R.string.create_start_time),
                        color = RabbleColors.TextSecondary,
                        style = MaterialTheme.typography.labelLarge,
                    )
                    OutlinedButton(
                        onClick = { showDatePicker = true },
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(48.dp),
                    ) {
                        Text(formatDateTime(scheduledAt))
                    }
                    Button(
                        onClick = { confirmSchedule() },
                        enabled = !submitting,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        if (submitting) {
                            CircularProgressIndicator(
                                color = RabbleColors.TextOnAccent,
                                modifier = Modifier.size(16.dp),
                            )
                            Spacer(Modifier.width(8.dp))
                        }
                        Text(stringResource(R.string.create_submit_schedule))
                    }
                } else {
                    Text(
                        stringResource(R.string.create_schedule_locked_note),
                        color = RabbleColors.TextSecondary,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    TextButton(onClick = {
                        openSheet = null
                        onOpenPlans()
                    }) {
                        Text(stringResource(R.string.create_see_plans))
                    }
                }
            }
        }

        null -> {}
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

private enum class Sheet { Audience, Tags, Cohosts, Schedule }

/** The tag chips inside the tags sheet, capped at [MAX_TAGS]. */
@Composable
private fun FlowRowTags(selectedTags: List<String>, onToggle: (String) -> Unit) {
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Tags.CATEGORIES.forEach { tag ->
            val selected = tag in selectedTags
            val disabled = !selected && selectedTags.size >= MAX_TAGS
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
                        else Modifier.clickable(role = Role.Button, onClick = { onToggle(tag) }),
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
}

/** An icon button with a count badge (tags, co-hosts). */
@Composable
private fun CountedIconButton(
    icon: ImageVector,
    contentDescription: String,
    count: Int,
    onClick: () -> Unit,
) {
    Box {
        IconButton(onClick = onClick) {
            Icon(imageVector = icon, contentDescription = contentDescription)
        }
        if (count > 0) {
            Text(
                count.toString(),
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .offset(x = 8.dp, y = (-4).dp)
                    .clip(CircleShape)
                    .background(RabbleColors.Accent)
                    .padding(horizontal = 5.dp),
                style = MaterialTheme.typography.labelSmall,
                color = RabbleColors.TextOnAccent,
            )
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

/**
 * The "who can join" pill label: "Anyone can join" for a public show,
 * otherwise the picked modes' labels joined by commas (mirrors the web's
 * audiencePillLabel).
 */
internal fun audiencePillLabel(audience: String, everyoneLabel: String, modeLabels: Map<String, String>): String {
    if (audience == "public") return everyoneLabel
    return audienceModes(audience).joinToString(", ") { modeLabels[it] ?: it }
}

private const val MAX_TAGS = 3

/** Mirrors MAX_SHOW_COHOSTS in src/lib/cohosts.ts. */
private const val MAX_COHOSTS = 3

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
