import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

/// The room's Dynamic Island and Lock Screen presence while Rabble is
/// backgrounded (issue #285). Brand colours come from the shared
/// RabbleColors; type is system (a widget extension does not carry the
/// app's bundled Fraunces/Inter fonts, so it stays legible without them).
struct RabbleLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: RabbleActivityAttributes.self) { context in
            RabbleLiveActivityLockScreenView(attributes: context.attributes, state: context.state)
                .activityBackgroundTint(RabbleColors.surface)
                .activitySystemActionForegroundColor(RabbleColors.text)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    RabbleSpeakerAvatar(name: context.state.speakerName, avatarUrl: context.state.speakerAvatarURL, size: 36)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    RabbleOnAirBadge(onAir: context.state.onAir, listening: context.state.listening)
                }
                DynamicIslandExpandedRegion(.center) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(context.state.title).font(.headline).foregroundStyle(RabbleColors.text).lineLimit(1)
                        Text(context.state.speakerName).font(.caption).foregroundStyle(RabbleColors.textSecondary).lineLimit(1)
                    }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    RabbleLiveActivityControls(showId: context.attributes.showId, state: context.state)
                }
            } compactLeading: {
                RabbleSpeakerAvatar(name: context.state.speakerName, avatarUrl: context.state.speakerAvatarURL, size: 20)
            } compactTrailing: {
                RabbleMicGlyph(state: context.state)
            } minimal: {
                RabbleMicGlyph(state: context.state)
            }
            .keylineTint(RabbleColors.accent)
        }
    }
}

private struct RabbleMicGlyph: View {
    let state: RabbleActivityAttributes.ContentState
    var body: some View {
        Image(systemName: state.onStage ? (state.micOn ? "mic.fill" : "mic.slash.fill") : "dot.radiowaves.left.and.right")
            .foregroundStyle(RabbleColors.accent)
    }
}

private struct RabbleOnAirBadge: View {
    let onAir: Bool
    let listening: Int
    var body: some View {
        VStack(alignment: .trailing, spacing: 2) {
            if onAir {
                Text("ON AIR", tableName: "RabbleShared").font(.caption2).bold().foregroundStyle(RabbleColors.live)
            }
            Text("\(listening) listening", tableName: "RabbleShared").font(.caption2).foregroundStyle(RabbleColors.textSecondary)
        }
    }
}

/// Mirrors Theme.swift's Avatar view (ink circle, two-letter initials) with
/// system type, since a widget extension does not carry the bundled fonts.
private struct RabbleSpeakerAvatar: View {
    let name: String
    let avatarUrl: String?
    var size: CGFloat = 36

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
                        Text(initials).font(.system(size: size * 0.4, weight: .semibold)).foregroundStyle(RabbleColors.textOnInk)
                    }
                }
            } else {
                Text(initials).font(.system(size: size * 0.4, weight: .semibold)).foregroundStyle(RabbleColors.textOnInk)
            }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
    }
}

/// Mic mute/unmute (only meaningful while on stage) and Leave, via the App
/// Intents in RabbleActivityIntents.swift.
private struct RabbleLiveActivityControls: View {
    let showId: String
    let state: RabbleActivityAttributes.ContentState

    var body: some View {
        HStack(spacing: 8) {
            if state.onStage {
                Button(intent: ToggleMicIntent(showId: showId)) {
                    Label {
                        Text(state.micOn ? "Mute" : "Unmute", tableName: "RabbleShared")
                    } icon: {
                        Image(systemName: state.micOn ? "mic.fill" : "mic.slash.fill")
                    }
                }
                .tint(RabbleColors.ink)
            }
            Button(intent: LeaveShowIntent(showId: showId)) {
                Label {
                    Text("Leave", tableName: "RabbleShared")
                } icon: {
                    Image(systemName: "xmark")
                }
            }
            .tint(RabbleColors.accent)
        }
        .labelStyle(.titleAndIcon)
        .buttonStyle(.bordered)
        .font(.caption)
    }
}

private struct RabbleLiveActivityLockScreenView: View {
    let attributes: RabbleActivityAttributes
    let state: RabbleActivityAttributes.ContentState

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            RabbleSpeakerAvatar(name: state.speakerName, avatarUrl: state.speakerAvatarURL, size: 44)
            VStack(alignment: .leading, spacing: 4) {
                Text(state.title).font(.headline).foregroundStyle(RabbleColors.text).lineLimit(1)
                Text(state.speakerName).font(.subheadline).foregroundStyle(RabbleColors.textSecondary).lineLimit(1)
                RabbleOnAirBadge(onAir: state.onAir, listening: state.listening)
            }
            Spacer(minLength: 0)
            RabbleLiveActivityControls(showId: attributes.showId, state: state)
        }
        .padding(16)
    }
}
