import SwiftUI

/// Who can join a show (issue #331, multi-select issue #675): "Everyone"
/// (the exclusive default) or any OR'd combination of "Your followers",
/// "People you follow" and "People you invite", plus a named allowlist for
/// the "People you invite" option.
/// Mirrors src/components/AudiencePicker.tsx.
///
/// A controlled component: the parent owns `audience` and `invitees` and gets
/// changes back through the callbacks, so a failed save can revert the values
/// without a binding fighting the view.
struct AudiencePicker: View {
    let audience: String
    let onAudienceChange: (String) -> Void
    let invitees: [Invitee]
    let onInviteesChange: ([Invitee]) -> Void
    var disabled: Bool = false
    /// The host has no paid plan: only "Everyone" can be picked.
    var locked: Bool = false

    @State private var inviteQuery = ""
    @State private var suggestions: [ActorSuggestion] = []
    @State private var lockedNote = false

    /// The modes currently OR'd into the stored audience (issue #675);
    /// empty means "public", which the "Everyone" option represents.
    private var selectedModes: [String] { Audience.selectedModes(in: audience) }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Who can join")
                .font(RabbleFont.style(.subheadline, .semibold))
                .foregroundStyle(RabbleColors.text)
            Text("Select any that apply")
                .font(RabbleFont.style(.caption))
                .foregroundStyle(RabbleColors.textTertiary)
            VStack(spacing: 8) {
                ForEach(AudienceOption.allCases) { option in
                    optionRow(option)
                }
            }
            if lockedNote {
                Text(AUDIENCE_LOCKED_MESSAGE)
                    .font(RabbleFont.style(.caption))
                    .foregroundStyle(RabbleColors.textSecondary)
            }
            if Audience.hasMode("invited", in: audience) {
                inviteEditor
            }
        }
    }

    private func optionRow(_ option: AudienceOption) -> some View {
        // "Everyone" is selected when no restricted mode is; the three
        // restricted options are each selected when in the OR'd set.
        let selected = option.value == "public" ? selectedModes.isEmpty : selectedModes.contains(option.value)
        let optionLocked = locked && option.value != "public"
        return Button {
            if optionLocked {
                lockedNote = true
                return
            }
            lockedNote = false
            onAudienceChange(Audience.toggled(audience, option.value))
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
        .disabled(disabled)
        .frame(minHeight: 44)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    /// The named-allowlist editor, shown only for an "invited" show.
    private var inviteEditor: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Invite someone")
                .font(RabbleFont.style(.caption))
                .foregroundStyle(RabbleColors.textSecondary)
            TextField("Search a handle", text: $inviteQuery)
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
                            addInvitee(suggestion)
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
            if invitees.isEmpty {
                Text("Nobody invited yet — search for a handle above.")
                    .font(RabbleFont.style(.caption))
                    .foregroundStyle(RabbleColors.textTertiary)
            } else {
                FlowLayout(spacing: 8) {
                    ForEach(invitees) { invitee in
                        HStack(spacing: 4) {
                            Text("@\((invitee.handle ?? invitee.did))")
                                .font(RabbleFont.style(.caption))
                                .foregroundStyle(RabbleColors.text)
                            Button {
                                onInviteesChange(invitees.filter { $0.did != invitee.did })
                            } label: {
                                Image(systemName: "xmark")
                                    .font(RabbleFont.sans(10, .semibold))
                                    .foregroundStyle(RabbleColors.textTertiary)
                                    .frame(width: 44, height: 44)
                                    .contentShape(Rectangle())
                            }
                            .accessibilityLabel("Remove \(invitee.handle ?? invitee.did)")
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
        // Debounced typeahead: each keystroke restarts the task, and the sleep
        // at the top acts as the debounce window (200 ms, like the web).
        .task(id: inviteQuery) {
            let query = inviteQuery.trimmingCharacters(in: .whitespaces)
            guard !query.isEmpty else {
                suggestions = []
                return
            }
            try? await Task.sleep(for: .milliseconds(200))
            guard !Task.isCancelled else { return }
            if let results = try? await searchActorsTypeahead(query) {
                suggestions = results
            }
        }
    }

    private func addInvitee(_ suggestion: ActorSuggestion) {
        inviteQuery = ""
        suggestions = []
        guard !invitees.contains(where: { $0.did == suggestion.did }) else { return }
        onInviteesChange(invitees + [Invitee(did: suggestion.did, handle: suggestion.handle)])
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
