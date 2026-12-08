import SwiftUI

/// The "Start a show" form (mirrors the web's CreateSpaceForm at
/// /stations/new): a title, up to three topics, when (now or scheduled) and
/// who can join. Scheduling and restricting who can join need a paid plan
/// (src/lib/paid-features.ts); without one they stay on screen, tagged
/// "Paid", but can't be picked.
struct CreateShowView: View {
    @EnvironmentObject private var env: AppEnvironment
    @EnvironmentObject private var nav: Navigator

    @State private var me: Me?
    @State private var title = ""
    @State private var tags: [String] = []
    @State private var mode: Mode = .now
    @State private var scheduleDate: Date
    @State private var audience = "public"
    @State private var invitees: [Invitee] = []
    @State private var scheduleLockedNote = false
    @State private var submitting = false
    @State private var error: String?

    private enum Mode: String {
        case now
        case schedule
    }

    init() {
        _scheduleDate = State(initialValue: Self.defaultScheduleDate())
    }

    private var paidFeatures: Bool { me?.paidFeatures ?? false }

    /// The title a Start-now show gets when the host leaves the title
    /// blank, shown as that field's placeholder (issue #700) instead of a
    /// generic hint.
    private var defaultTitle: String {
        guard let me else { return "" }
        return Self.defaultShowTitle(handle: me.handle, displayName: me.displayName)
    }

    private var submitLabel: LocalizedStringKey {
        if submitting { return "Creating…" }
        return mode == .now ? "Start now" : "Schedule"
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                titleSection
                tagsSection
                whenSection
                audienceSection
                if let error {
                    Text(error)
                        .font(RabbleFont.style(.caption))
                        .foregroundStyle(RabbleColors.liveText)
                }
                buttons
            }
            .padding(16)
            .frame(maxWidth: contentMaxWidth)
            .frame(maxWidth: .infinity)
        }
        .background(RabbleColors.bg.ignoresSafeArea())
        .navigationTitle("Start a show")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            if let m = try? await env.api.me() {
                me = m
            }
        }
    }

    // MARK: - Sections

    private var titleSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 4) {
                Text("Title").font(RabbleFont.style(.subheadline, .medium))
                if mode == .now {
                    Text("(optional)").foregroundStyle(RabbleColors.textTertiary)
                }
            }
            TextField(
                mode == .now ? defaultTitle : String(localized: "e.g. Weekly Builders Roundup"),
                text: $title
            )
            .font(RabbleFont.style(.body))
            .autocorrectionDisabled()
            .frame(minHeight: 44)
            .padding(.horizontal, 12)
            .background(RabbleColors.surface)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(RabbleColors.border, lineWidth: 1.5)
            )
        }
    }

    private var tagsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 4) {
                Text("Tags").font(RabbleFont.style(.subheadline, .medium))
                Text("(pick up to 3)").foregroundStyle(RabbleColors.textTertiary)
            }
            FlowLayout(spacing: 8) {
                ForEach(Tags.categories, id: \.self) { tag in
                    tagButton(tag)
                }
            }
            Text("\(tags.count)/3 selected")
                .font(RabbleFont.style(.caption))
                .foregroundStyle(RabbleColors.textTertiary)
        }
    }

    private func tagButton(_ tag: String) -> some View {
        let selected = tags.contains(tag)
        let disabled = !selected && tags.count >= 3
        return Button {
            toggleTag(tag)
        } label: {
            Text(tag)
                .font(RabbleFont.style(.caption, .medium))
                .padding(.horizontal, 10)
                .frame(minHeight: 44)
                .foregroundStyle(selected ? RabbleColors.textOnAccent : RabbleColors.textSecondary)
                .background(selected ? RabbleColors.accent : RabbleColors.surface)
                .clipShape(Capsule())
                .overlay(Capsule().strokeBorder(selected ? RabbleColors.accent : RabbleColors.border, lineWidth: 1.5))
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled ? 0.4 : 1)
    }

    private var whenSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("When").font(RabbleFont.style(.subheadline, .medium))
            modeOption(.now, label: "Start now", hint: "Open the studio and go on air when you're ready")
            modeOption(.schedule, label: "Schedule for later", hint: "Pick a time; followers can set a reminder")
            if scheduleLockedNote {
                Text("Scheduling a show is part of a paid plan. You can start one now.")
                    .font(RabbleFont.style(.caption))
                    .foregroundStyle(RabbleColors.textSecondary)
            }
            if mode == .schedule {
                DatePicker(
                    "Schedule for later",
                    selection: $scheduleDate,
                    in: Date()...maxScheduleDate,
                    displayedComponents: [.date, .hourAndMinute]
                )
                .font(RabbleFont.style(.body))
                .frame(maxWidth: .infinity, alignment: .leading)
                Text("15-minute increments, up to 30 days in the future.")
                    .font(RabbleFont.style(.caption))
                    .foregroundStyle(RabbleColors.textTertiary)
            }
        }
    }

    @ViewBuilder
    private var audienceSection: some View {
        if mode == .now {
            AudiencePicker(
                audience: audience,
                onAudienceChange: { audience = $0 },
                invitees: invitees,
                onInviteesChange: { invitees = $0 },
                disabled: submitting,
                locked: !paidFeatures
            )
        } else {
            Text("A scheduled show is open to everyone; restricting who can join is only available when you start now.")
                .font(RabbleFont.style(.caption))
                .foregroundStyle(RabbleColors.textTertiary)
        }
    }

    private var buttons: some View {
        VStack(spacing: 8) {
            Button {
                submit()
            } label: {
                Text(submitLabel)
            }
            .buttonStyle(.borderedProminent)
            .disabled(submitting)
            .wideButton()
            Button("Cancel") { nav.pop() }
                .buttonStyle(.bordered)
                .wideButton()
        }
    }

    // MARK: - Actions

    private func toggleTag(_ tag: String) {
        if let idx = tags.firstIndex(of: tag) {
            tags.remove(at: idx)
        } else if tags.count < 3 {
            tags.append(tag)
        }
    }

    private func chooseMode(_ newMode: Mode) {
        if newMode == .schedule && !paidFeatures {
            scheduleLockedNote = true
            return
        }
        scheduleLockedNote = false
        mode = newMode
    }

    private func submit() {
        if submitting { return }
        let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        if mode == .schedule && trimmedTitle.isEmpty {
            error = String(localized: "Give a scheduled show a title.")
            return
        }
        submitting = true
        error = nil
        Task {
            do {
                let show: Show
                if mode == .now {
                    show = try await env.api.createShow(
                        title: trimmedTitle.isEmpty ? nil : trimmedTitle,
                        tags: tags,
                        audience: audience,
                        inviteDids: Audience.hasMode("invited", in: audience) ? invitees : []
                    )
                } else {
                    show = try await env.api.createShow(
                        title: trimmedTitle.isEmpty ? nil : trimmedTitle,
                        tags: tags,
                        scheduledAt: snapToQuarter(scheduleDate)
                    )
                }
                if mode == .now {
                    nav.goToShow(id: show.id, title: show.title, autoJoin: true, hostingShow: env.hostingShow)
                } else {
                    nav.pop()
                }
            } catch {
                self.error = error.localizedDescription
            }
            submitting = false
        }
    }

    // MARK: - Mode options

    private func modeOption(_ mode: Mode, label: LocalizedStringKey, hint: LocalizedStringKey) -> some View {
        let selected = self.mode == mode
        let locked = (mode == .schedule) && !paidFeatures
        return Button {
            chooseMode(mode)
        } label: {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(label)
                        .font(RabbleFont.style(.subheadline, .medium))
                        .foregroundStyle(RabbleColors.text)
                    if locked { PaidTag() }
                }
                Text(hint)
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
    }

    // MARK: - Date helpers

    /// Next 15-minute boundary strictly after now, clamped to 30 days out
    /// (mirrors the web's computeDefaultSchedule).
    private static func defaultScheduleDate() -> Date {
        let now = Date()
        let cal = Calendar.current
        var comps = cal.dateComponents([.year, .month, .day, .hour, .minute], from: now)
        let minute = comps.minute ?? 0
        comps.minute = minute + (minute % 15 == 0 ? 15 : 15 - (minute % 15))
        let candidate = cal.date(from: comps) ?? now
        let maxDate = now.addingTimeInterval(30 * 24 * 60 * 60)
        return candidate > maxDate ? maxDate : candidate
    }

    private var maxScheduleDate: Date {
        Date().addingTimeInterval(30 * 24 * 60 * 60)
    }

    /// Mirrors `defaultShowTitle` in src/lib/spaces.ts: the title a
    /// Start-now show gets when the host leaves the title blank.
    static func defaultShowTitle(handle: String, displayName: String?) -> String {
        let trimmedHandle = handle.trimmingCharacters(in: .whitespacesAndNewlines)
        let handleOrFallback = trimmedHandle.isEmpty ? "new host" : trimmedHandle
        let fallback = handleOrFallback.hasPrefix("@") ? handleOrFallback : "@\(handleOrFallback)"
        let trimmedDisplayName = displayName?.trimmingCharacters(in: .whitespacesAndNewlines)
        let name = (trimmedDisplayName?.isEmpty == false) ? trimmedDisplayName! : fallback
        return "The \(name) show"
    }

    /// Snap a chosen time up to the next 15-minute boundary, matching the
    /// web's 15-minute-increment schedule input.
    private func snapToQuarter(_ date: Date) -> Date {
        let secs = date.timeIntervalSince1970
        return Date(timeIntervalSince1970: (ceil(secs / 900.0)) * 900)
    }
}
