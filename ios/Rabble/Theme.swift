import SwiftUI
import UIKit

// RabbleColors lives in RabbleShared/RabbleColors.swift so the Live Activity
// widget extension (RabbleWidgets) can use the same palette.

/// The appearance preference: follow the system, or force light or dark.
enum Appearance: String, CaseIterable, Identifiable {
    case system, light, dark
    var id: String { rawValue }
    static let storageKey = "appearance"
    var label: String {
        switch self {
        case .system: return String(localized: "System")
        case .light: return String(localized: "Light")
        case .dark: return String(localized: "Dark")
        }
    }
    var colorScheme: ColorScheme? {
        switch self {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }
    var symbol: String {
        switch self {
        case .system: return "circle.lefthalf.filled"
        case .light: return "sun.max"
        case .dark: return "moon"
        }
    }
    var next: Appearance {
        switch self {
        case .system: return .light
        case .light: return .dark
        case .dark: return .system
        }
    }
}

/// Fraunces Black (soft optical axis) stands in for Cooper Black on the
/// wordmark and large titles; Inter is the body face. Both are bundled in
/// Rabble/Fonts and listed under UIAppFonts.
enum RabbleFont {
    static func display(_ size: CGFloat, relativeTo style: Font.TextStyle = .title) -> Font {
        .custom("Fraunces72ptSoft-Black", size: size, relativeTo: style)
    }

    static func sans(_ size: CGFloat, _ weight: Font.Weight = .regular, relativeTo style: Font.TextStyle = .body) -> Font {
        .custom(interName(weight), size: size, relativeTo: style)
    }

    /// Brand equivalent of the system text styles: large titles in the display
    /// face, everything else in Inter at the system sizes.
    static func style(_ style: Font.TextStyle, _ weight: Font.Weight = .regular) -> Font {
        switch style {
        case .largeTitle: return display(34, relativeTo: .largeTitle)
        case .title: return display(28, relativeTo: .title)
        case .title2: return display(22, relativeTo: .title2)
        case .title3: return sans(20, weight == .regular ? .semibold : weight, relativeTo: .title3)
        case .headline: return sans(17, .semibold, relativeTo: .headline)
        case .body: return sans(17, weight, relativeTo: .body)
        case .callout: return sans(16, weight, relativeTo: .callout)
        case .subheadline: return sans(15, weight, relativeTo: .subheadline)
        case .footnote: return sans(13, weight, relativeTo: .footnote)
        case .caption: return sans(12, weight, relativeTo: .caption)
        case .caption2: return sans(11, weight, relativeTo: .caption2)
        @unknown default: return sans(17, weight)
        }
    }

    private static func interName(_ weight: Font.Weight) -> String {
        switch weight {
        case .bold, .heavy, .black: return "Inter-Bold"
        case .semibold: return "Inter-SemiBold"
        case .medium: return "Inter-Medium"
        default: return "Inter-Regular"
        }
    }
}

/// The "R" monogram: a heavy slab-serif R whose bowl becomes a dot and whose
/// right side becomes two radio waves. Same geometry as assets/brand/monogram.svg,
/// src/lib/brand-mark.ts (web) and the Android `Monogram` (ui/Common.kt), on a
/// 1024-unit artboard. The two waves are arcs concentric with the dot.
struct Monogram: View {
    var size: CGFloat = 36
    var letter: Color = RabbleColors.ink
    var wave: Color = RabbleColors.accent

    static let letterPoints: [CGPoint] = [
        CGPoint(x: 268, y: 246), CGPoint(x: 436, y: 246), CGPoint(x: 436, y: 505), CGPoint(x: 522, y: 505),
        CGPoint(x: 693, y: 697), CGPoint(x: 756, y: 716), CGPoint(x: 756, y: 779), CGPoint(x: 612, y: 779),
        CGPoint(x: 452, y: 582), CGPoint(x: 436, y: 582), CGPoint(x: 436, y: 705), CGPoint(x: 478, y: 717),
        CGPoint(x: 478, y: 779), CGPoint(x: 268, y: 779), CGPoint(x: 268, y: 717), CGPoint(x: 313, y: 705),
        CGPoint(x: 313, y: 318), CGPoint(x: 268, y: 306),
    ]
    static let dotCenter = CGPoint(x: 462.5, y: 450.5)
    static let dotRadius: CGFloat = 79.5
    static let waveStrokeWidth: CGFloat = 58.5

    /// The two wave arcs, inner first: concentric with [dotCenter], same order `SignalMark`
    /// (`SignalMark.swift`) animates them in for the signal-arc motion vocabulary.
    static func innerWave() -> Path {
        var p = Path()
        p.addArc(center: dotCenter, radius: 167.2, startAngle: .degrees(-85), endAngle: .degrees(22), clockwise: false)
        return p
    }

    static func outerWave() -> Path {
        var p = Path()
        p.addArc(center: dotCenter, radius: 274.9, startAngle: .degrees(-88), endAngle: .degrees(36), clockwise: false)
        return p
    }

    var body: some View {
        Canvas { ctx, bounds in
            let s = bounds.width / 1024
            ctx.scaleBy(x: s, y: s)
            var letterPath = Path()
            letterPath.addLines(Self.letterPoints)
            letterPath.closeSubpath()
            ctx.fill(letterPath, with: .color(letter))
            let dot = Path(ellipseIn: CGRect(x: Self.dotCenter.x - Self.dotRadius, y: Self.dotCenter.y - Self.dotRadius, width: Self.dotRadius * 2, height: Self.dotRadius * 2))
            ctx.fill(dot, with: .color(wave))
            var waves = Self.innerWave()
            waves.addPath(Self.outerWave())
            ctx.stroke(waves, with: .color(wave), style: StrokeStyle(lineWidth: Self.waveStrokeWidth, lineCap: .round))
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// Monogram plus the lower-case wordmark in the display face.
struct Wordmark: View {
    /// Hide the text on narrow (phone-width) windows, keep the monogram.
    /// Mirrors `Wordmark({ compact })` in src/components/ui/Logo.tsx.
    var compact: Bool = false
    @Environment(\.isWideScreen) private var isWideScreen

    var body: some View {
        HStack(spacing: 8) {
            Monogram(size: 36)
            if !compact || isWideScreen {
                Text("rabble radio").font(RabbleFont.display(20, relativeTo: .headline)).foregroundStyle(RabbleColors.text)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Rabble Radio")
    }
}

/// Mirror of src/lib/tags.ts: canonical categories and the primary-tag rule.
enum Tags {
    static let categories: [String] = [
        "Autos & Vehicles", "Comedy", "Education", "Entertainment",
        "Film & Animation", "Gaming", "Howto & Style", "Music",
        "News & Politics", "Nonprofits & Activism", "People & Blogs",
        "Pets & Animals", "Science & Technology", "Sports", "Travel & Events",
    ]

    static func primaryTag(of tags: [String]) -> String? {
        tags.filter { categories.contains($0) }
            .min { categories.firstIndex(of: $0)! < categories.firstIndex(of: $1)! }
    }
}

/// Widest a column of cards should grow before it reads as stretched.
let contentMaxWidth: CGFloat = 1040

/// Show card columns: one on a phone, more as the window grows, mirroring
/// Android's `GridCells.Adaptive(minSize = 320.dp)`.
let showCardGridColumns: [GridItem] = [GridItem(.adaptive(minimum: 320), spacing: 16, alignment: .top)]

/// Widest the show room's reaction bar should grow: full width reads as a
/// toolbar on a phone, but spread across an iPad's width the five circles
/// sit far apart from the content column they act on.
let reactionBarMaxWidth: CGFloat = 480

extension EnvironmentValues {
    /// True on iPad, in Split View or Stage Manager windows at least as wide
    /// as the Fold's inner display, and on any future large or unfolded
    /// window — read from the window's actual width, not the device idiom,
    /// so a folding phone's cover and inner screens each get the right
    /// layout. Mirrors Android's `isWideScreen()` (screenWidthDp >= 600).
    var isWideScreen: Bool { horizontalSizeClass == .regular }
}

struct CardStyle: ViewModifier {
    var outlineColor: Color = RabbleColors.border
    var outlineWidth: CGFloat = 1.5
    func body(content: Content) -> some View {
        content
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RabbleColors.surface)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(outlineColor, lineWidth: outlineWidth))
    }
}

extension View {
    func card(outlineColor: Color = RabbleColors.border, outlineWidth: CGFloat = 1.5) -> some View {
        modifier(CardStyle(outlineColor: outlineColor, outlineWidth: outlineWidth))
    }

    /// A full-width button that meets the 44pt touch target.
    func wideButton(height: CGFloat = 48) -> some View {
        frame(maxWidth: .infinity)
            .frame(minHeight: height)
    }
}

struct Pill: View {
    /// A `Text`, not a `String`: callers pass a literal for catalog-backed UI
    /// copy and `verbatim:` for data (a tag name) that should never be looked
    /// up as a translation key.
    let text: Text
    var color: Color = RabbleColors.textSecondary
    var background: Color = RabbleColors.inkMuted

    var body: some View {
        text
            .font(RabbleFont.style(.caption, .semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .background(background)
            .clipShape(Capsule())
            .lineLimit(1)
    }
}

struct LiveBadge: View {
    var body: some View {
        Pill(text: Text("ON AIR"), color: RabbleColors.liveText, background: RabbleColors.accentMuted)
            .overlay(Capsule().strokeBorder(RabbleColors.live, lineWidth: 1))
    }
}

struct SectionLabel: View {
    /// See [Pill.text] on why this is `Text`, not `String`.
    let text: Text
    var body: some View {
        text
            .font(RabbleFont.style(.caption, .semibold))
            .foregroundStyle(RabbleColors.textSecondary)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The little "Paid" badge next to a paywalled option (mirrors the web's
/// PaidTag in CreateSpaceForm): mustard fill, a fixed teal text/glyph, a lock.
struct PaidTag: View {
    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: "lock.fill")
            Text("Paid")
        }
        .font(RabbleFont.style(.caption2, .semibold))
        .foregroundStyle(RabbleColors.highlightText)
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(RabbleColors.highlight, in: Capsule())
    }
}

/// "N shows left this week" near the start-show action, or the web's
/// at-the-limit message once there, shared by Home's "Go
/// live" card and the Show screen's on-air control. Renders nothing for an
/// unlimited plan (`WeeklyShowUsage.limit` nil). At the limit, `onUpgrade`
/// (when given) adds a link to the Plans screen (a Plans
/// screen reachable from the app's limit messages).
struct WeeklyShowUsageNotice: View {
    let usage: WeeklyShowUsage
    var onUpgrade: (() -> Void)?

    var body: some View {
        if let limit = usage.limit {
            VStack(alignment: .leading, spacing: 4) {
                Text(message(limit: limit))
                    .font(RabbleFont.style(.caption))
                    .foregroundStyle(RabbleColors.textSecondary)
                if usage.atLimit, let onUpgrade {
                    Button("See plans", action: onUpgrade)
                        .font(RabbleFont.style(.caption, .semibold))
                }
            }
        }
    }

    private func message(limit: Int) -> String {
        if usage.atLimit {
            let limitMessage = String(localized: "You've aired \(limit) shows this week, the most your plan allows.")
            guard let resetsAt = usage.resetsAt else { return limitMessage }
            let nextSlot = String(localized: "Your next slot opens \(formatWhen(resetsAt)).")
            return String(localized: "\(limitMessage) \(nextSlot)")
        }
        let left = usage.showsLeft ?? 0
        return left == 1
            ? String(localized: "\(left) show left this week.")
            : String(localized: "\(left) shows left this week.")
    }
}

/// How far the deepest band (Producer's) reaches past the avatar's own
/// edge (DESIGN.md, "The plan ring"). Every avatar at or above
/// `planRingMinSize` reserves this much padding whether it draws a ring or
/// not, so a row of Pirates, DJs and Producers never reflows with who is in
/// it. Mirrors web's `PlanRing.RING_REACH_PX`.
private let planRingReach: CGFloat = 4

/// Below this the plan-ring band is mush and collides with overlapping
/// facepiles (`ShowCard`'s `followedInRoom` pile), so those carry no plan
/// ring (they still draw the pile state-ring separator).
/// Mirrors web's `MIN_RING_AVATAR_PX`.
let planRingMinSize: CGFloat = 32

extension View {
    /// Reserves the paid-plan ring's well around a fixed-size circle that
    /// shares a row with ringed [Avatar]s — the share, music and invite
    /// tiles in the stage grid and the music listener tile in the audience
    /// grid (DESIGN.md, "The plan ring": "every tile in one of those lists
    /// that is not a person ... reserves the same space, or it falls off
    /// the line the list is aligned on"). [Avatar] reserves this itself;
    /// apply this directly to any other avatar-sized circle in the same
    /// `FlowLayout`.
    func planRingWell() -> some View {
        padding(planRingReach)
    }
}

/// The paid-plan mark on a person's avatar: the `border`
/// outline, then the tier's band, drawn immediately outside the avatar
/// circle. Mirrors web's `PlanRing`/`--plan-ring-inset` (DESIGN.md, "The
/// plan ring"), simplified for this platform: unlike the web ring,
/// [Avatar]'s own state ring (`ring:`) is drawn inward with `strokeBorder`
/// and never grows past the avatar's own frame, so there is no live inset
/// to track here — the plan ring always starts flush against the avatar.
@ViewBuilder
private func planRingOverlay(_ badge: PlanBadge?) -> some View {
    switch badge {
    case .dj:
        ZStack {
            Circle().strokeBorder(RabbleColors.border, lineWidth: 1.5).padding(2.5)
            Circle().strokeBorder(RabbleColors.highlight, lineWidth: 1.5).padding(1)
        }
    case .producer:
        ZStack {
            Circle().strokeBorder(RabbleColors.border, lineWidth: 1.5).padding(2.5)
            Circle().strokeBorder(RabbleColors.accent2, lineWidth: 2.5)
        }
    case nil:
        EmptyView()
    }
}

/// Round avatar: the Bluesky picture when there is one, initials otherwise.
///
/// Every avatar draws a state ring at rest: a quiet 1.5 px hairline in the
/// border colour (mirrors the web's `quiet` ring, DESIGN.md "Avatars").
/// A caller-supplied `ring` overrides the quiet hairline; avatars smaller
/// than `planRingMinSize` (facepiles) draw the pile separator instead.
struct Avatar: View {
    let name: String
    let avatarUrl: String?
    var size: CGFloat = 36
    var ring: Color?
    /// This person's paid-plan mark, or nil for Pirate —
    /// drawn from the model, never recomputed from a plan.
    var planBadge: PlanBadge? = nil

    private var initials: String {
        var n = name.trimmingCharacters(in: .whitespaces)
        if n.hasPrefix("@") { n.removeFirst() }
        return String(n.prefix(2)).uppercased()
    }

    /// The ring drawn around the circle: the caller's ring when given,
    /// otherwise the quiet hairline every avatar wears at rest.
    private var activeRing: (color: Color, width: CGFloat) {
        if size < planRingMinSize {
            // Facepile separator: a page-background band between overlapping
            // avatars, matching the web's `pile` ring.
            return (RabbleColors.bg, 2)
        }
        if let ring { return (ring, 2) }
        return (RabbleColors.border, 1.5)
    }

    var body: some View {
        let (ringColor, ringWidth) = activeRing
        let circle = ZStack {
            Circle().fill(RabbleColors.ink)
            if let avatarUrl, let url = URL(string: avatarUrl) {
                AsyncImage(url: url) { phase in
                    if let image = phase.image {
                        image.resizable().scaledToFill()
                    } else {
                        Text(initials).font(RabbleFont.sans(size * 0.33, .semibold)).foregroundStyle(RabbleColors.textOnInk)
                    }
                }
            } else {
                Text(initials).font(RabbleFont.sans(size * 0.33, .semibold)).foregroundStyle(RabbleColors.textOnInk)
            }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .overlay {
            Circle().strokeBorder(ringColor, lineWidth: ringWidth)
        }
        if size >= planRingMinSize {
            circle
                .planRingWell()
                .overlay { planRingOverlay(planBadge) }
        } else {
            circle
        }
    }
}

struct HostAvatar: View {
    let host: PublicHost
    var size: CGFloat = 36

    var body: some View {
        Avatar(name: host.label, avatarUrl: host.avatarUrl, size: size, planBadge: host.planBadge)
    }
}

/// [Avatar] doubling as a "follow this host" quick toggle
/// (mirroring the web avatar): ring-highlighted while followed, tap
/// posts through `RabbleAPI.followHost`. Falls back to a plain [Avatar]
/// signed out, and grows to the 44pt touch target while interactive.
struct HostAvatarButton: View {
    let host: PublicHost
    let signedIn: Bool
    let following: Bool
    let busy: Bool
    let onToggle: () -> Void
    var size: CGFloat = 36

    var body: some View {
        if signedIn {
            // A plain Button's tap can be swallowed by an ancestor
            // NavigationLink/Button (ShowCard sits inside one in every show
            // list); highPriorityGesture always wins the tap regardless of
            // nesting, with or without one.
            Avatar(name: host.label, avatarUrl: host.avatarUrl, size: max(size, 44), ring: following ? RabbleColors.accent : nil, planBadge: host.planBadge)
                .opacity(busy ? 0.6 : 1)
                .contentShape(Circle())
                .highPriorityGesture(TapGesture().onEnded { if !busy { onToggle() } })
                .accessibilityAddTraits(.isButton)
                .accessibilityLabel(following ? "Following \(host.label). Tap to unfollow." : "Follow \(host.label)")
        } else {
            Avatar(name: host.label, avatarUrl: host.avatarUrl, size: size, planBadge: host.planBadge)
        }
    }
}

/// The host's own avatar while they're on stage, standing in for the "Mute
/// mic"/"Unmute mic" button (mirroring Android's
/// `HostSelfMicAvatarButton`): tapping calls the same `onToggleMic`, and the
/// muted state shows as the same 🔇 badge [MemberTile] uses for other
/// on-stage members. Off stage there's nothing to toggle, so it falls back
/// to a plain [Avatar]. The accessibility label lives on the tap target
/// itself, not the badge, so VoiceOver doesn't announce it twice.
struct HostSelfMicAvatarButton: View {
    let host: PublicHost
    let onStage: Bool
    let micOn: Bool
    let onToggleMic: () -> Void
    var size: CGFloat = 36

    var body: some View {
        if onStage {
            ZStack(alignment: .bottomTrailing) {
                Avatar(name: host.label, avatarUrl: host.avatarUrl, size: max(size, 44), planBadge: host.planBadge)
                if !micOn {
                    Text("🔇")
                        .font(RabbleFont.sans(10))
                        .frame(width: 18, height: 18)
                        .background(RabbleColors.surface)
                        .clipShape(Circle())
                }
            }
            .contentShape(Circle())
            .highPriorityGesture(TapGesture().onEnded(onToggleMic))
            .accessibilityElement(children: .ignore)
            .accessibilityAddTraits(.isButton)
            .accessibilityLabel(micOn ? "Mute mic" : "Unmute mic")
        } else {
            Avatar(name: host.label, avatarUrl: host.avatarUrl, size: size, planBadge: host.planBadge)
        }
    }
}

/// A [HostAvatarButton] with its own local follow state, posting through
/// `env.api.followHost`: for a list row (`ShowCard`, the joined-show row)
/// that has no view model of its own to hang shared state on, unlike the
/// show screen's `model.hostFollowing`/`model.toggleHostFollow`.
struct HostFollowAvatar: View {
    @EnvironmentObject private var env: AppEnvironment
    let host: PublicHost
    var isHost: Bool = false
    var size: CGFloat = 36
    @State private var following: Bool
    @State private var busy = false

    init(host: PublicHost, following: Bool, isHost: Bool = false, size: CGFloat = 36) {
        self.host = host
        self.isHost = isHost
        self.size = size
        _following = State(initialValue: following)
    }

    var body: some View {
        HostAvatarButton(host: host, signedIn: env.session.hasSession && !isHost, following: following, busy: busy, onToggle: toggle, size: size)
    }

    private func toggle() {
        if busy { return }
        busy = true
        let next = !following
        Task {
            do {
                following = try await env.api.followHost(hostDid: host.did, on: next)
                if following {
                    if !(await Reminders.canPost()) { _ = await Reminders.requestPermission() }
                    Reminders.schedule()
                }
            } catch {
                Diagnostics.event("host_follow_failed", error.localizedDescription)
            }
            busy = false
        }
    }
}

struct Loading: View {
    var body: some View {
        ProgressView().tint(RabbleColors.accent).frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct ErrorPanel: View {
    let message: String
    let retry: () async -> Void

    var body: some View {
        VStack(spacing: 8) {
            Text("Something went wrong").font(RabbleFont.style(.title3, .semibold))
            Text(message)
                .foregroundStyle(RabbleColors.textSecondary)
                .multilineTextAlignment(.center)
            Button("Retry") { Task { await retry() } }
                .buttonStyle(.borderedProminent)
                .frame(minHeight: 44)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// Lays out children left to right, wrapping onto new rows.
struct FlowLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0
        var y: CGFloat = 0
        var rowHeight: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > 0, x + size.width > width {
                x = 0
                y += rowHeight + spacing
                rowHeight = 0
            }
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
        return CGSize(width: width == .infinity ? x : width, height: y + rowHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX
        var y = bounds.minY
        var rowHeight: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > bounds.minX, x + size.width > bounds.maxX {
                x = bounds.minX
                y += rowHeight + spacing
                rowHeight = 0
            }
            view.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
    }
}

/// One show-card stat: icon plus bare count. The full wording ("9 audience",
/// "2 hosts", …) is the accessible label; only the number is painted.
private struct ShowStat: View {
    let icon: String
    let count: Int
    let label: String

    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: icon)
            Text("\(count)")
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
    }
}

/// One show in a list: host avatar, title, on-air badge, counts and tags.
struct ShowCard: View {
    let show: Show
    var viewerDid: String? = nil
    /// The host's own Rabble page: set only where the card sits
    /// in a tappable list (station cards), so the handle gets its own tap
    /// target, `highPriorityGesture` winning the same way the avatar's
    /// follow toggle already does against the enclosing show-open button.
    var onOpenHost: ((String) -> Void)? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                HostFollowAvatar(host: show.host, following: show.hostSubscribed, isHost: viewerDid == show.host.did)
                VStack(alignment: .leading, spacing: 2) {
                    Text(show.title).font(RabbleFont.style(.headline)).lineLimit(1).foregroundStyle(RabbleColors.text)
                    handle
                }
                Spacer(minLength: 8)
                if show.isLive {
                    LiveBadge()
                } else if show.replay != nil {
                    Pill(text: Text("Replay"))
                } else if show.status == "scheduled" {
                    Pill(text: Text(show.reminded ? "Scheduled · 🔔" : "Scheduled"))
                } else {
                    Pill(text: Text(show.reminded ? "Off air · 🔔" : "Off air"))
                }
            }
            if show.forYou {
                HStack(spacing: 6) {
                    if !show.followedInRoom.isEmpty {
                        HStack(spacing: -6) {
                            ForEach(show.followedInRoom.prefix(3)) { HostAvatar(host: $0, size: 20) }
                        }
                    }
                    Text(forYouLine).font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.accent).lineLimit(1)
                }
            }
            HStack(spacing: 12) {
                ShowStat(
                    icon: "person.2",
                    count: show.audienceCount,
                    label: String(format: String(localized: "%lld audience"), show.audienceCount),
                )
                ShowStat(
                    icon: "mic",
                    count: show.hostsCount,
                    label: String(format: String(localized: show.hostsCount == 1 ? "%lld host" : "%lld hosts"), show.hostsCount),
                )
                ShowStat(
                    icon: "arrow.triangle.2.circlepath",
                    count: show.shareCount,
                    label: String(format: String(localized: show.shareCount == 1 ? "%lld share" : "%lld shares"), show.shareCount),
                )
            }
            .font(RabbleFont.style(.caption))
            .foregroundStyle(RabbleColors.textSecondary)
            if !show.tags.isEmpty {
                FlowLayout(spacing: 6) { ForEach(show.tags, id: \.self) { Pill(text: Text(verbatim: $0)) } }
            }
        }
        .card()
    }

    @ViewBuilder
    private var handle: some View {
        let text = Text("@\(show.host.handle)").font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textTertiary).lineLimit(1)
        if let onOpenHost {
            text
                .contentShape(Rectangle())
                .highPriorityGesture(TapGesture().onEnded { onOpenHost(show.host.did) })
        } else {
            text
        }
    }

    private var forYouLine: String {
        if let first = show.followedInRoom.first {
            if show.followedInRoom.count == 1 { return String(localized: "\(first.label) is in the room") }
            return String(localized: "\(first.label) and \(show.followedInRoom.count - 1) more you follow are here")
        }
        return String(localized: "You follow the host")
    }
}

func formatWhen(_ iso: String) -> String {
    let parser = ISO8601DateFormatter()
    parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let plain = ISO8601DateFormatter()
    guard let date = parser.date(from: iso) ?? plain.date(from: iso) else { return iso }
    let f = DateFormatter()
    f.locale = .autoupdatingCurrent
    f.dateStyle = .medium
    f.timeStyle = .short
    return f.string(from: date)
}

/// Parses an ISO-8601 instant (`endsAt`) to a `Date`, or nil for an absent, off-air or unlimited value.
func parseISODate(_ iso: String?) -> Date? {
    guard let iso else { return nil }
    let parser = ISO8601DateFormatter()
    parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let plain = ISO8601DateFormatter()
    return parser.date(from: iso) ?? plain.date(from: iso)
}

func formatClock(_ seconds: Double) -> String {
    let total = max(0, Int(seconds.rounded(.down)))
    let h = total / 3600
    let m = (total % 3600) / 60
    let s = total % 60
    return h > 0 ? String(format: "%d:%02d:%02d", h, m, s) : String(format: "%d:%02d", m, s)
}
