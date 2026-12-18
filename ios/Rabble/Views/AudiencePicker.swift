import SwiftUI

/// The "who can join" sheet content: the audience options (with the named
/// allowlist editor when "invited" is on) and a Save button. Mirrors the
/// web's audience sheet in CreateSpaceForm.
///
/// A controlled component: the parent owns `draftAudience` and
/// `draftInvitees` and commits them when Save is tapped, so a dismissed
/// sheet reverts without a binding fighting the view.
struct AudienceSheetContent: View {
    @Binding var draftAudience: String
    @Binding var draftInvitees: [Invitee]
    /// The host has no paid plan: only "Everyone" can be picked.
    var locked: Bool
    var onOpenPlans: () -> Void
    var onSave: () -> Void

    @State private var lockedNote = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Who can join")
                .font(RabbleFont.style(.headline, .semibold))
                .foregroundStyle(RabbleColors.text)
            ForEach(AudienceOption.allCases) { option in
                optionRow(option)
            }
            if lockedNote {
                Text(AUDIENCE_LOCKED_MESSAGE)
                    .font(RabbleFont.style(.caption))
                    .foregroundStyle(RabbleColors.textSecondary)
                Button("See plans", action: onOpenPlans)
                    .font(RabbleFont.style(.body, .medium))
            }
            if Audience.hasMode("invited", in: draftAudience) {
                Text("Invite someone")
                    .font(RabbleFont.style(.caption))
                    .foregroundStyle(RabbleColors.textSecondary)
                ActorSearchPicker(
                    selected: $draftInvitees,
                    searchPlaceholder: "Search a handle",
                    emptyText: "Nobody invited yet — search for a handle above."
                )
            }
            Button(action: onSave) {
                Text("Save").frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .frame(minHeight: 44)
        }
        .padding(16)
    }

    private func optionRow(_ option: AudienceOption) -> some View {
        // "Everyone" is selected when no restricted mode is; the three
        // restricted options are each selected when in the OR'd set.
        let selected = option.value == "public"
            ? Audience.selectedModes(in: draftAudience).isEmpty
            : Audience.selectedModes(in: draftAudience).contains(option.value)
        let optionLocked = locked && option.value != "public"
        return Button {
            if optionLocked {
                lockedNote = true
                return
            }
            lockedNote = false
            draftAudience = Audience.toggled(draftAudience, option.value)
        } label: {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(option.label)
                        .font(RabbleFont.style(.subheadline, .medium))
                        .foregroundStyle(RabbleColors.text)
                    if optionLocked { PaidTag() }
                }
                Text(option.hint)
                    .font(RabbleFont.style(.caption))
                    .foregroundStyle(RabbleColors.textTertiary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(selected ? RabbleColors.accentMuted : RabbleColors.surface)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(selected ? RabbleColors.accent : RabbleColors.border, lineWidth: 1.5)
            )
        }
        .buttonStyle(.plain)
        .frame(minHeight: 44)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// A handle search with debounced typeahead, the picked actors as removable
/// chips, and an optional cap. Backs both the "invite someone" editor and
/// the co-host picker.
struct ActorSearchPicker: View {
    @Binding var selected: [Invitee]
    var searchPlaceholder: LocalizedStringKey
    var emptyText: LocalizedStringKey
    /// A format string with one `%@` for the removed actor's label, e.g.
    /// "Remove %@".
    var removeLabelFormat: String.LocalizationValue = "Remove %@"
    var maxItems: Int? = nil

    @State private var query = ""
    @State private var suggestions: [ActorSuggestion] = []

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField(searchPlaceholder, text: $query)
                .font(RabbleFont.style(.body))
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .frame(minHeight: 44)
                .padding(.horizontal, 12)
                .background(RabbleColors.surfaceRaised)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .strokeBorder(RabbleColors.border, lineWidth: 1.5)
                )
            if !suggestions.isEmpty {
                VStack(spacing: 0) {
                    ForEach(suggestions) { suggestion in
                        Button {
                            add(suggestion)
                        } label: {
                            HStack(spacing: 10) {
                                Avatar(name: suggestion.displayName ?? suggestion.handle,
                                       avatarUrl: suggestion.avatar, size: 28)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(suggestion.displayName ?? suggestion.handle)
                                        .font(RabbleFont.style(.subheadline))
                                        .foregroundStyle(RabbleColors.text)
                                        .lineLimit(1)
                                    Text("@\(suggestion.handle)")
                                        .font(RabbleFont.style(.caption))
                                        .foregroundStyle(RabbleColors.textSecondary)
                                }
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 12)
                            .frame(minHeight: 44)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .background(RabbleColors.surface)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .strokeBorder(RabbleColors.border, lineWidth: 1.5)
                )
            }
            if selected.isEmpty {
                Text(emptyText)
                    .font(RabbleFont.style(.caption))
                    .foregroundStyle(RabbleColors.textTertiary)
            } else {
                FlowLayout(spacing: 8) {
                    ForEach(selected) { invitee in
                        let label = "@" + (invitee.handle ?? invitee.did)
                        HStack(spacing: 4) {
                            Text(verbatim: label)
                                .font(RabbleFont.style(.caption))
                                .foregroundStyle(RabbleColors.text)
                            Button {
                                selected.removeAll { $0.did == invitee.did }
                            } label: {
                                Image(systemName: "xmark")
                                    .font(RabbleFont.sans(10, .semibold))
                                    .foregroundStyle(RabbleColors.textTertiary)
                                    .frame(width: 44, height: 44)
                                    .contentShape(Rectangle())
                            }
                            .accessibilityLabel(Text(verbatim: String(format: String(localized: removeLabelFormat), label)))
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(RabbleColors.surface)
                        .clipShape(Capsule())
                        .overlay(Capsule().strokeBorder(RabbleColors.border, lineWidth: 1))
                    }
                }
            }
        }
        // Debounced typeahead: each keystroke restarts the task, and the
        // sleep at the top acts as the debounce window (200 ms, like the
        // web).
        .task(id: query) {
            let trimmed = query.trimmingCharacters(in: .whitespaces)
            guard !trimmed.isEmpty else {
                suggestions = []
                return
            }
            try? await Task.sleep(for: .milliseconds(200))
            guard !Task.isCancelled else { return }
            if let results = try? await searchActorsTypeahead(trimmed) {
                suggestions = results
            }
        }
    }

    private func add(_ suggestion: ActorSuggestion) {
        query = ""
        suggestions = []
        if let maxItems, selected.count >= maxItems { return }
        guard !selected.contains(where: { $0.did == suggestion.did }) else { return }
        selected.append(Invitee(did: suggestion.did, handle: suggestion.handle))
    }
}

/// The four audience options, in display order (mirrors the web's OPTIONS).
private struct AudienceOption: Identifiable {
    let value: String
    let label: LocalizedStringKey
    let hint: LocalizedStringKey
    var id: String { value }

    static let allCases: [AudienceOption] = [
        AudienceOption(value: "public", label: "Everyone", hint: "Anyone can join"),
        AudienceOption(value: "followers", label: "Your followers", hint: "People who follow you"),
        AudienceOption(value: "following", label: "People you follow", hint: "People you follow"),
        AudienceOption(value: "invited", label: "People you invite", hint: "Only the people you name below"),
    ]
}

/// Shown when a host without a paid plan taps a restricted option.
let AUDIENCE_LOCKED_MESSAGE: LocalizedStringKey = "Choosing who can join is part of a paid plan. Your show is open to everyone."
