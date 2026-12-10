package radio.rabble.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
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
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import radio.rabble.android.R
import radio.rabble.android.data.ActorSuggestion
import radio.rabble.android.data.Invitee
import radio.rabble.android.data.audienceHasMode
import radio.rabble.android.data.audienceModes
import radio.rabble.android.data.audienceToggled

/**
 * The little "Paid" badge shown on an option a host can see but cannot use
 * without a paid plan (scheduling, choosing who can join). Mirrors the web
 * PaidTag: mustard backing, teal text, a lock glyph.
 */
@Composable
fun PaidTag() {
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(RabbleColors.Highlight)
            .padding(horizontal = 8.dp, vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Icon(
            imageVector = Icons.Filled.Lock,
            contentDescription = null,
            tint = RabbleColors.HighlightText,
            modifier = Modifier.size(12.dp),
        )
        Text(
            stringResource(R.string.paid_tag),
            color = RabbleColors.HighlightText,
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.SemiBold,
        )
    }
}

private data class AudienceOption(val value: String, val labelRes: Int, val hintRes: Int)

private val AUDIENCE_OPTIONS = listOf(
    AudienceOption("public", R.string.audience_public_label, R.string.audience_public_hint),
    AudienceOption("followers", R.string.audience_followers_label, R.string.audience_followers_hint),
    AudienceOption("following", R.string.audience_following_label, R.string.audience_following_hint),
    AudienceOption("invited", R.string.audience_invited_label, R.string.audience_invited_hint),
)

/**
 * "Who can join" picker: "Everyone"
 * (the exclusive default) or any OR'd combination of "Your followers",
 * "People you follow" and "People you invite", plus a named allowlist for
 * the "People you invite" option. Mirrors src/components/AudiencePicker.tsx.
 *
 * When [locked] is true the restricted options still render (tagged "Paid")
 * but picking one only explains that it needs a paid plan; only "Everyone"
 * can be chosen. [searchActors] backs the handle search used to build the
 * invited allowlist.
 */
@Composable
fun AudiencePicker(
    audience: String,
    onAudienceChange: (String) -> Unit,
    invitees: List<Invitee>,
    onInviteesChange: (List<Invitee>) -> Unit,
    locked: Boolean,
    searchActors: suspend (String) -> List<ActorSuggestion>,
    disabled: Boolean = false,
    /** Null where there's nowhere to send "See plans" yet (e.g. ShowScreen's own audience picker) — then no link renders. */
    onOpenPlans: (() -> Unit)? = null,
) {
    var lockedNote by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    var suggestions by remember { mutableStateOf<List<ActorSuggestion>>(emptyList()) }

    // Debounced typeahead for the "invite someone" search. A new query
    // cancels this coroutine; CancellationException must keep propagating
    // (not be swallowed below) or a cancelled search would still overwrite
    // fresher state with its own stale result.
    LaunchedEffect(query) {
        val q = query.trim().removePrefix("@")
        if (q.isEmpty()) {
            suggestions = emptyList()
            return@LaunchedEffect
        }
        delay(250)
        suggestions = try {
            searchActors(q)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            emptyList()
        }
    }

    // The modes currently OR'd into the stored audience; empty
    // means "public", which the "Everyone" option represents.
    val selectedModes = audienceModes(audience)

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            stringResource(R.string.audience_who_can_join),
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
        )
        Text(
            stringResource(R.string.audience_select_any),
            color = RabbleColors.TextTertiary,
            style = MaterialTheme.typography.bodySmall,
        )
        AUDIENCE_OPTIONS.forEach { opt ->
            // "Everyone" is selected when no restricted mode is; the three
            // restricted options are each selected when in the OR'd set.
            val selected = if (opt.value == "public") selectedModes.isEmpty() else opt.value in selectedModes
            val optionLocked = locked && opt.value != "public"
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(8.dp))
                    .border(
                        width = 1.5.dp,
                        color = if (selected) RabbleColors.Accent else RabbleColors.Border,
                        shape = RoundedCornerShape(8.dp),
                    )
                    .background(if (selected) RabbleColors.AccentMuted else RabbleColors.Surface)
                    .then(
                        if (disabled) Modifier
                        else Modifier.clickable(role = Role.Button) {
                            if (optionLocked) {
                                lockedNote = true
                            } else {
                                lockedNote = false
                                onAudienceChange(audienceToggled(audience, opt.value))
                            }
                        },
                    )
                    .padding(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            stringResource(opt.labelRes),
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = RabbleColors.Text,
                        )
                        if (optionLocked) PaidTag()
                    }
                    Text(
                        stringResource(opt.hintRes),
                        color = RabbleColors.TextTertiary,
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        }
        if (lockedNote) {
            Text(
                stringResource(R.string.audience_locked_note),
                color = RabbleColors.TextSecondary,
                style = MaterialTheme.typography.bodySmall,
            )
            onOpenPlans?.let { SeePlansLink(it) }
        }
        if (audienceHasMode(audience, "invited")) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    stringResource(R.string.audience_invite_label),
                    color = RabbleColors.TextSecondary,
                    style = MaterialTheme.typography.bodySmall,
                )
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    placeholder = { Text(stringResource(R.string.audience_invite_search_placeholder)) },
                    singleLine = true,
                    enabled = !disabled,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (suggestions.isNotEmpty()) {
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(8.dp))
                            .border(1.dp, RabbleColors.Border, RoundedCornerShape(8.dp))
                            .height(200.dp)
                            .verticalScroll(rememberScrollState()),
                    ) {
                        suggestions.forEach { s ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 44.dp)
                                    .clickable(role = Role.Button) {
                                        if (invitees.none { it.did == s.did }) {
                                            onInviteesChange(invitees + Invitee(s.did, s.handle))
                                        }
                                        query = ""
                                        suggestions = emptyList()
                                    }
                                    .padding(horizontal = 12.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    s.displayName ?: s.handle,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = RabbleColors.Text,
                                    maxLines = 1,
                                )
                                Text(
                                    "@${s.handle}",
                                    color = RabbleColors.TextSecondary,
                                    style = MaterialTheme.typography.labelSmall,
                                    modifier = Modifier.weight(1f).width(0.dp).padding(start = 8.dp),
                                )
                            }
                        }
                    }
                }
                if (invitees.isEmpty()) {
                    Text(
                        stringResource(R.string.audience_invite_empty),
                        color = RabbleColors.TextTertiary,
                        style = MaterialTheme.typography.bodySmall,
                    )
                } else {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        invitees.forEach { inv ->
                            val label = inv.handle?.let { "@$it" } ?: inv.did
                            Row(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(999.dp))
                                    .border(1.dp, RabbleColors.Border, RoundedCornerShape(999.dp))
                                    .background(RabbleColors.SurfaceRaised)
                                    .padding(horizontal = 8.dp, vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Text(label, style = MaterialTheme.typography.labelSmall, color = RabbleColors.Text)
                                Box(
                                    modifier = Modifier
                                        .size(44.dp)
                                        .clickable(role = Role.Button) {
                                            onInviteesChange(invitees.filter { it.did != inv.did })
                                        },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Icon(
                                        Icons.Filled.Close,
                                        contentDescription = stringResource(R.string.audience_invite_remove, label),
                                        tint = RabbleColors.TextTertiary,
                                        modifier = Modifier.size(16.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
