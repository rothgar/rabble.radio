import SwiftUI

/// The "Start a show" form, mirroring the web's CreateSpaceForm: a top bar
/// with Cancel / Schedule / Go live, the host's avatar beside the title
/// field, a "who can join" pill, and icon buttons that open sheets for
/// tags and co-hosts. Scheduling, restricting who can join and inviting
/// co-hosts need a paid plan (src/lib/paid-features.ts); without one those
/// sheets explain that instead.
struct CreateShowView: View {
    @EnvironmentObject private var env: AppEnvironment
    @EnvironmentObject private var nav: Navigator

    @State private var me: Me?
    @State private var title = ""
    @State private var tags: [String] = []
    @State private var audience = "public"
    @State private var invitees: [Invitee] = []
    @State private var coHosts: [Invitee] = []
    @State private var scheduledAt: Date
    @State private var submitting = false
    @State private var error: String?
    /// Which sheet is open; nil means all are closed.
    @State private var openSheet: Sheet?

    // Sheet drafts: edited inside the sheet, committed on Save.
    @State private var draftAudience = "public"
    @State private var draftInvitees: [Invitee] = []
    @State private var draftTags: [String] = []
    @State private var draftCoHosts: [Invitee] = []

    private enum Sheet: String, Identifiable {
        case audience, tags, cohosts, schedule
        var id: String { rawValue }
    }

    init() {
        _scheduledAt = State(initialValue: Self.defaultScheduleDate())
    }

    private var paidFeatures: Bool { me?.paidFeatures ?? false }

    /// The title a Start-now show gets when the host leaves the title
    /// blank, shown as that field's placeholder instead of a
    /// generic hint.
    private var defaultTitle: String {
        guard let me else { return "" }
        return Self.defaultShowTitle(handle: me.handle, displayName: me.displayName)
    }

    /// The "who can join" pill label: "Anyone can join" for a public show,
    /// otherwise the picked modes' labels joined by commas (mirrors the
    /// web's audiencePillLabel).
    private var audiencePillLabel: String {
        let modes = Audience.selectedModes(in: audience)
        guard !modes.isEmpty else { return String(localized: "Anyone can join") }
        let labels: [String: String] = [
            "followers": String(localized: "Your followers"),
            "following": String(localized: "People you follow"),
            "invited": String(localized: "People you invite"),
        ]
        return modes.compactMap { labels[$0] }.joined(separator: ", ")
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                // Avatar + title
                HStack(spacing: 12) {
                    Avatar(
                        name: me?.displayName ?? me?.handle ?? "",
                        avatarUrl: me?.avatarUrl,
                        size: 44
                    )
                    TextField(defaultTitle, text: $title)
                        .font(RabbleFont.style(.body))
                        .autocorrectionDisabled()
                        .onChange(of: title) { _, newValue in
                            // Same 200-character cap as the web form and the
                            // Android client.
                            if newValue.count > 200 {
                                title = String(newValue.prefix(200))
                            }
                        }
                        .frame(minHeight: 44)
                        .padding(.horizontal, 12)
                        .background(RabbleColors.surface)
                        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                .strokeBorder(RabbleColors.border, lineWidth: 1.5)
                        )
                }
                audiencePillButton
                HStack(spacing: 8) {
                    countedIconButton(
                        systemName: "tag",
                        label: "Tags",
                        count: openSheet == .tags ? draftTags.count : tags.count
                    ) {
                        draftTags = tags
                        openSheet = .tags
                    }
                    countedIconButton(
                        systemName: "person.2",
                        label: "Co-hosts",
                        count: openSheet == .cohosts ? draftCoHosts.count : coHosts.count
                    ) {
                        draftCoHosts = coHosts
                        openSheet = .cohosts
                    }
                }
                if let error {
                    Text(error)
                        .font(RabbleFont.style(.body))
                        .foregroundStyle(RabbleColors.liveText)
                }
            }
            .padding(16)
            .frame(maxWidth: contentMaxWidth)
            .frame(maxWidth: .infinity)
        }
        .background(RabbleColors.bg.ignoresSafeArea())
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(true)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button("Cancel") { nav.pop() }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button("Schedule") { openSheet = .schedule }
                    .disabled(submitting)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    submitNow()
                } label: {
                    HStack(spacing: 6) {
                        if submitting {
                            ProgressView().controlSize(.small)
                        }
                        Text("Go live")
                    }
                }
                .buttonStyle(.borderedProminent)
                .disabled(submitting)
            }
        }
        .sheet(item: $openSheet) { sheet in
            switch sheet {
            case .audience:
                audienceSheet
            case .tags:
                tagsSheet
            case .cohosts:
                coHostsSheet
            case .schedule:
                scheduleSheet
            }
        }
        .task {
            if let m = try? await env.api.me() {
                me = m
            }
        }
    }

    // MARK: - Sheets

    private var audienceSheet: some View {
        AudienceSheetContent(
            draftAudience: $draftAudience,
            draftInvitees: $draftInvitees,
            locked: !paidFeatures,
            onOpenPlans: {
                openSheet = nil
                nav.push(.plans)
            },
            onSave: {
                audience = draftAudience
                invitees = draftInvitees
                openSheet = nil
            }
        )
    }

    private var tagsSheet: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Tags").font(RabbleFont.style(.headline, .semibold))
            FlowLayout(spacing: 8) {
                ForEach(Tags.categories, id: \.self) { tag in
                    tagChip(tag)
                }
            }
            Button {
                tags = draftTags
                openSheet = nil
            } label: {
                Text("Save").frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .frame(minHeight: 44)
        }
        .padding(16)
    }

    @ViewBuilder
    private var coHostsSheet: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Co-hosts").font(RabbleFont.style(.headline, .semibold))
            if paidFeatures {
                ActorSearchPicker(
                    selected: $draftCoHosts,
                    searchPlaceholder: "Search to invite a co-host",
                    emptyText: "No co-hosts invited yet.",
                    maxItems: MAX_COHOSTS
                )
                Button {
                    coHosts = draftCoHosts
                    openSheet = nil
                } label: {
                    Text("Save").frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .frame(minHeight: 44)
            } else {
                Text("Inviting co-hosts is part of a paid plan.")
                    .font(RabbleFont.style(.body))
                    .foregroundStyle(RabbleColors.textSecondary)
                Button("See plans") {
                    openSheet = nil
                    nav.push(.plans)
                }
                .font(RabbleFont.style(.body, .medium))
            }
        }
        .padding(16)
    }

    @ViewBuilder
    private var scheduleSheet: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Schedule").font(RabbleFont.style(.headline, .semibold))
            if paidFeatures {
                Text("Start time")
                    .font(RabbleFont.style(.subheadline, .medium))
                DatePicker(
                    "Start time",
                    selection: $scheduledAt,
                    in: Date()...maxScheduleDate,
                    displayedComponents: [.date, .hourAndMinute]
                )
                .font(RabbleFont.style(.body))
                Button {
                    confirmSchedule()
                } label: {
                    HStack(spacing: 6) {
                        if submitting {
                            ProgressView().controlSize(.small)
                        }
                        Text("Schedule")
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .frame(minHeight: 44)
                .disabled(submitting)
            } else {
                Text("Scheduling a show is part of a paid plan. You can start one now.")
                    .font(RabbleFont.style(.body))
                    .foregroundStyle(RabbleColors.textSecondary)
                Button("See plans") {
                    openSheet = nil
                    nav.push(.plans)
                }
                .font(RabbleFont.style(.body, .medium))
            }
        }
        .padding(16)
    }

    // MARK: - Actions

    private func submitNow() {
        guard !submitting else { return }
        let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        submitting = true
        error = nil
        Task {
            do {
                let show = try await env.api.createShow(
                    title: trimmedTitle.isEmpty ? nil : trimmedTitle,
                    tags: tags,
                    audience: audience,
                    inviteDids: Audience.hasMode("invited", in: audience) ? invitees : [],
                    coHostDids: coHosts
                )
                // replacingTop: the show replaces this form, so leaving it
                // returns to the screen the form was opened from.
                nav.goToShow(
                    id: show.id,
                    title: show.title,
                    autoJoin: true,
                    replacingTop: true,
                    hostingShow: env.hostingShow
                )
            } catch {
                self.error = error.localizedDescription
                self.submitting = false
            }
        }
    }

    private func confirmSchedule() {
        guard !submitting else { return }
        let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        submitting = true
        error = nil
        Task {
            do {
                _ = try await env.api.createShow(
                    title: trimmedTitle.isEmpty ? defaultTitle : trimmedTitle,
                    tags: tags,
                    coHostDids: coHosts,
                    scheduledAt: snapToQuarter(scheduledAt)
                )
                nav.pop()
            } catch {
                self.error = error.localizedDescription
                self.openSheet = nil
            }
            self.submitting = false
        }
    }

    // MARK: - Subviews

    private var audiencePillButton: some View {
        Button {
            draftAudience = audience
            draftInvitees = invitees
            openSheet = .audience
        } label: {
            HStack {
                Text(audiencePillLabel)
                    .font(RabbleFont.style(.body, .medium))
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.down")
                    .font(RabbleFont.sans(14, .medium))
            }
            .foregroundStyle(RabbleColors.text)
            .padding(.horizontal, 16)
            .frame(minHeight: 48)
            .background(RabbleColors.surface)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(RabbleColors.border, lineWidth: 1.5)
            )
        }
        .buttonStyle(.plain)
    }

    private func countedIconButton(systemName: String, label: LocalizedStringKey, count: Int, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: systemName)
                .font(RabbleFont.sans(20, .medium))
                .foregroundStyle(RabbleColors.text)
                .frame(width: 44, height: 44)
                .overlay(alignment: .topTrailing) {
                    if count > 0 {
                        Text("\(count)")
                            .font(RabbleFont.sans(11, .semibold))
                            .foregroundStyle(RabbleColors.textOnAccent)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 2)
                            .background(RabbleColors.accent, in: Capsule())
                            .offset(x: 8, y: -4)
                    }
                }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(label))
    }

    private func tagChip(_ tag: String) -> some View {
        let selected = draftTags.contains(tag)
        let disabled = !selected && draftTags.count >= MAX_TAGS
        return Button {
            if selected {
                draftTags.removeAll { $0 == tag }
            } else if draftTags.count < MAX_TAGS {
                draftTags.append(tag)
            }
        } label: {
            Text(verbatim: tag)
                .font(RabbleFont.style(.caption, .medium))
                .padding(.horizontal, 12)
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

/// Mirrors MAX_SHOW_COHOSTS in src/lib/cohosts.ts.
private let MAX_COHOSTS = 3

/// Mirrors the web's MAX_TAGS on the create form.
private let MAX_TAGS = 3
