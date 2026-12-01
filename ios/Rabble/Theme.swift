import SwiftUI
import UIKit

/// Mirrors the brand tokens in src/app/globals.css (docs/brand.md): cream
/// paper, Retro Teal ink, Rebel Red accent, Vintage Orange secondary, Mustard
/// highlight. Light theme only.
enum RabbleColors {
    static let bg = dynamic(0xF1FAEE, 0x062B38)            // Cream White / deep teal
    static let surface = dynamic(0xF8FCF5, 0x0B3A4A)
    static let surfaceRaised = dynamic(0xFFFEF9, 0x114757)
    static let ink = dynamic(0x073B4C, 0xF1FAEE)           // Solid fill: teal on cream, cream on teal
    static let inkMuted = dynamic(0x073B4C, 0xF1FAEE, lightAlpha: 0.08, darkAlpha: 0.10)
    static let text = dynamic(0x073B4C, 0xF1FAEE)
    static let textSecondary = dynamic(0x3D6472, 0xB9D1D8)
    static let textTertiary = dynamic(0x537079, 0x98B5BE)
    static let textOnInk = dynamic(0xF1FAEE, 0x073B4C)
    static let accent = dynamic(0xE32231, 0xE32231)        // Rebel Red
    static let accentHover = dynamic(0xBA2935, 0xF0515D)
    static let accentMuted = dynamic(0xE63946, 0xE63946, lightAlpha: 0.12, darkAlpha: 0.18)
    static let accent2 = dynamic(0xFF7F00, 0xFF7F00)       // Vintage Orange
    static let accent2Dark = dynamic(0x9E4E00, 0xFFC185)
    static let highlight = dynamic(0xF9C74F, 0xF9C74F)     // Mustard Yellow
    static let highlightMuted = dynamic(0xF9C74F, 0xF9C74F, lightAlpha: 0.35, darkAlpha: 0.22)
    static let border = dynamic(0x073B4C, 0xE9F4EC)
    static let divider = dynamic(0x073B4C, 0xF1FAEE, lightAlpha: 0.18, darkAlpha: 0.18)
    static let live = dynamic(0xE32231, 0xF0515D)
    static let liveText = dynamic(0xA32731, 0xF5A6AD)      // On-air badge label; `live` itself is for the dot/border only
    static let success = dynamic(0x2A9D8F, 0x3DB9A9)
    static let warning = dynamic(0xF9C74F, 0xF9C74F)
    static let error = dynamic(0xE32231, 0xF0515D)

    /// A colour that follows the light/dark appearance (the user's choice in Appearance, or the system).
    static func dynamic(_ light: UInt32, _ dark: UInt32, lightAlpha: Double = 1, darkAlpha: Double = 1) -> Color {
        Color(UIColor { trait in
            trait.userInterfaceStyle == .dark ? UIColor(hex: dark, alpha: darkAlpha) : UIColor(hex: light, alpha: lightAlpha)
        })
    }
}

extension UIColor {
    convenience init(hex: UInt32, alpha: Double = 1) {
        self.init(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: alpha)
    }
}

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

extension Color {
    init(hex: UInt32) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255)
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

    private static let letterPoints: [CGPoint] = [
        CGPoint(x: 268, y: 246), CGPoint(x: 436, y: 246), CGPoint(x: 436, y: 505), CGPoint(x: 522, y: 505),
        CGPoint(x: 693, y: 697), CGPoint(x: 756, y: 716), CGPoint(x: 756, y: 779), CGPoint(x: 612, y: 779),
        CGPoint(x: 452, y: 582), CGPoint(x: 436, y: 582), CGPoint(x: 436, y: 705), CGPoint(x: 478, y: 717),
        CGPoint(x: 478, y: 779), CGPoint(x: 268, y: 779), CGPoint(x: 268, y: 717), CGPoint(x: 313, y: 705),
        CGPoint(x: 313, y: 318), CGPoint(x: 268, y: 306),
    ]
    private static let dotCenter = CGPoint(x: 462.5, y: 450.5)

    var body: some View {
        Canvas { ctx, bounds in
            let s = bounds.width / 1024
            ctx.scaleBy(x: s, y: s)
            var letterPath = Path()
            letterPath.addLines(Self.letterPoints)
            letterPath.closeSubpath()
            ctx.fill(letterPath, with: .color(letter))
            let dot = Path(ellipseIn: CGRect(x: Self.dotCenter.x - 79.5, y: Self.dotCenter.y - 79.5, width: 159, height: 159))
            ctx.fill(dot, with: .color(wave))
            var waves = Path()
            waves.addArc(center: Self.dotCenter, radius: 167.2, startAngle: .degrees(-85), endAngle: .degrees(22), clockwise: false)
            waves.move(to: CGPoint(x: 472.09, y: 175.77))
            waves.addArc(center: Self.dotCenter, radius: 274.9, startAngle: .degrees(-88), endAngle: .degrees(36), clockwise: false)
            ctx.stroke(waves, with: .color(wave), style: StrokeStyle(lineWidth: 58.5, lineCap: .round))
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
    func body(content: Content) -> some View {
        content
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RabbleColors.surface)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(RabbleColors.border, lineWidth: 1.5))
    }
}

extension View {
    func card() -> some View { modifier(CardStyle()) }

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

/// Round avatar: the Bluesky picture when there is one, initials otherwise.
struct Avatar: View {
    let name: String
    let avatarUrl: String?
    var size: CGFloat = 36
    var ring: Color?

    private var initials: String {
        var n = name.trimmingCharacters(in: .whitespaces)
        if n.hasPrefix("@") { n.removeFirst() }
        return String(n.prefix(2)).uppercased()
    }

    var body: some View {
        ZStack {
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
            if let ring { Circle().strokeBorder(ring, lineWidth: 2) }
        }
    }
}

struct HostAvatar: View {
    let host: PublicHost
    var size: CGFloat = 36

    var body: some View {
        Avatar(name: host.label, avatarUrl: host.avatarUrl, size: size)
    }
}

/// [Avatar] doubling as a "follow this host" quick toggle (issue #246,
/// mirroring the web avatar from #240): ring-highlighted while followed, tap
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
            Avatar(name: host.label, avatarUrl: host.avatarUrl, size: max(size, 44), ring: following ? RabbleColors.accent : nil)
                .opacity(busy ? 0.6 : 1)
                .contentShape(Circle())
                .highPriorityGesture(TapGesture().onEnded { if !busy { onToggle() } })
                .accessibilityAddTraits(.isButton)
                .accessibilityLabel(following ? "Following \(host.label). Tap to unfollow." : "Follow \(host.label)")
        } else {
            Avatar(name: host.label, avatarUrl: host.avatarUrl, size: size)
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

/// One show in a list: host avatar, title, on-air badge, counts and tags.
struct ShowCard: View {
    let show: Show
    var viewerDid: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                HostFollowAvatar(host: show.host, following: show.hostSubscribed, isHost: viewerDid == show.host.did)
                VStack(alignment: .leading, spacing: 2) {
                    Text(show.title).font(RabbleFont.style(.headline)).lineLimit(1).foregroundStyle(RabbleColors.text)
                    Text("@\(show.host.handle)").font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textTertiary).lineLimit(1)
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
                Text("\(show.listenerCount) listening")
                Text("\(show.speakerCount) on stage")
                Text("\(show.reactionCount) reactions")
            }
            .font(RabbleFont.style(.caption))
            .foregroundStyle(RabbleColors.textSecondary)
            if !show.tags.isEmpty {
                FlowLayout(spacing: 6) { ForEach(show.tags, id: \.self) { Pill(text: Text(verbatim: $0)) } }
            }
        }
        .card()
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

func formatClock(_ seconds: Double) -> String {
    let total = max(0, Int(seconds.rounded(.down)))
    let h = total / 3600
    let m = (total % 3600) / 60
    let s = total % 60
    return h > 0 ? String(format: "%d:%02d:%02d", h, m, s) : String(format: "%d:%02d", m, s)
}
