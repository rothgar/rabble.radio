import SwiftUI

/// Top centre of each member's avatar, reported by the tiles so reactions
/// can rise from the right place.
struct AvatarCentreKey: PreferenceKey {
    static let defaultValue: [String: CGPoint] = [:]
    static func reduce(value: inout [String: CGPoint], nextValue: () -> [String: CGPoint]) {
        value.merge(nextValue()) { $1 }
    }
}

private let showSpace = "show"

struct ShowView: View {
    @EnvironmentObject private var env: AppEnvironment
    @EnvironmentObject private var nav: Navigator
    @StateObject private var model: ShowModel
    @Environment(\.isWideScreen) private var isWideScreen
    let autoJoin: Bool
    @State private var showLogin = false
    /// The listener the host is choosing a block scope for, or
    /// nil. Non-nil presents the block-scope dialog.
    @State private var blockTarget: RoomMember?

    init(env: AppEnvironment, showId: String, autoJoin: Bool) {
        _model = StateObject(wrappedValue: ShowModel(env: env, showId: showId))
        self.autoJoin = autoJoin
    }

    private var onAir: Bool {
        model.room.connected?.onAir ?? model.show?.isLive ?? false
    }

    /// Host name for the stage-invite prompt; only the host can invite, so
    /// this is always who sent it.
    private var stageInviteHostName: String {
        guard let host = model.show?.host else { return String(localized: "The host") }
        let display = host.displayName?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let display, !display.isEmpty { return display }
        return "@\(host.handle)"
    }

    /// Copy for the leave-confirmation alert: audience leaves quietly, stage
    /// members are warned when they are the last one and leaving ends the show.
    private var leaveMessage: String {
        guard let connected = model.room.connected, connected.onStage else {
            return String(localized: "You'll stop listening and leave the room.")
        }
        if connected.deletesShowOnLeave(for: model.show) {
            return String(localized: "This show never went on air and you're the last one here. Leaving will delete it.")
        }
        return connected.lastOnStage
            ? String(localized: "You're the last one on stage. Leaving will end the show.")
            : String(localized: "You'll leave the studio. The show stays open and you can come back from your shows list.")
    }

    var body: some View {
        Group {
            if let show = model.show {
                content(show)
            } else if let error = model.loadError {
                ErrorPanel(message: error) { await model.load(autoJoin: autoJoin) }
            } else {
                Loading()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(RabbleColors.bg.ignoresSafeArea())
        .safeAreaInset(edge: .bottom) {
            // Pinned: reactions are always one tap away, and leaving asks first.
            if let connected = model.room.connected {
                ReactionBar(
                    onReact: { model.react($0) },
                    onLeave: { model.confirmLeave = true },
                    handRaised: connected.join.anonymous || connected.onStage ? nil : connected.handRaised,
                    onToggleHand: { model.toggleHand() }
                )
            }
        }
        .navigationTitle(model.show?.title ?? String(localized: "Show"))
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(true)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button {
                    if model.room.connected != nil { model.confirmLeave = true } else { nav.pop() }
                } label: {
                    Image(systemName: "chevron.left")
                }
                .accessibilityLabel("Back")
            }
            ToolbarItemGroup(placement: .topBarTrailing) {
                FeedbackButton(showId: model.showId)
            }
            // The header echoes the show going on/off air once, alongside the on-air button's own
            // mark, and repeats signal-in while this listener's own join is connecting. Mounted
            // only once the show has actually loaded, so its first composition's `active` is the
            // real isLive value — mounting it earlier, while the show is still loading, would seed
            // it from a placeholder `false` and play a spurious signal-out the moment the real
            // (already-live) value arrived.
            ToolbarItem(placement: .principal) {
                HStack(spacing: 8) {
                    if model.show != nil {
                        ActiveAnimatedMonogram(active: onAir, connecting: model.room.isJoining, size: 24)
                    } else {
                        Monogram(size: 24)
                    }
                    Text(model.show?.title ?? String(localized: "Show")).lineLimit(1)
                }
            }
        }
        .alert("Leave the show?", isPresented: $model.confirmLeave) {
            Button("Stay", role: .cancel) {}
            Button("Leave", role: .destructive) {
                model.leave()
                nav.pop()
            }
        } message: {
            Text(leaveMessage)
        }
        .alert(
            "\(stageInviteHostName) invited you to the stage",
            isPresented: Binding(get: { model.room.connected?.invitePending ?? false }, set: { _ in })
        ) {
            Button("Join stage") { model.stage("accept") }
            Button("Not now", role: .cancel) { model.stage("decline") }
        } message: {
            VStack(alignment: .leading, spacing: 8) {
                Text("Join as a speaker, muted until you choose to unmute.")
                if model.show?.saveToPds == true {
                    Text("Note: this show's recording is also saved to the host's account, where it's public.")
                }
            }
        }
        // Host's block-scope choice, mirroring the web block dialog:
        // "this show only" vs. "all AT apps".
        .alert(
            "Block \((blockTarget?.name) ?? "")?",
            isPresented: Binding(
                get: { blockTarget != nil },
                set: { if !$0 { blockTarget = nil } }
            )
        ) {
            Button("Block from this show only") {
                if let target = blockTarget { model.block(target.identity, scope: "show") }
                blockTarget = nil
            }
            Button("Block on all AT apps", role: .destructive) {
                if let target = blockTarget { model.block(target.identity, scope: "network") }
                blockTarget = nil
            }
            Button("Cancel", role: .cancel) {
                blockTarget = nil
            }
        } message: {
            Text("Choose where to block them.")
        }
        .sheet(isPresented: $showLogin) {
            LoginView { showLogin = false; env.sessionVersion += 1 }
        }
        .task(id: env.sessionVersion) { await model.load(autoJoin: autoJoin) }
        .onAppear { Diagnostics.screen = "show/\(model.showId)" }
        .onDisappear { model.leave() }
    }

    @ViewBuilder
    private func content(_ show: Show) -> some View {
        if ShowModel.screen(forStatus: show.status) == .ended {
            // An ended or expired show is a page about what already aired,
            // not a room to enter (issue #967): its recordings, with no
            // join, listen or studio control for anyone, host included.
            EndedShowView(show: show, api: env.api)
        } else {
            roomContent(show: show)
        }
    }

    @ViewBuilder
    private func roomContent(show: Show) -> some View {
        let connected = model.room.connected
        let onAir = connected?.onAir ?? show.isLive
        let showReplay = show.replay != nil && connected == nil && !onAir
        ZStack(alignment: .top) {
            ScrollView {
                // Unfolded / iPad: the stage and controls on the left, who's
                // listening on the right, each scrolling on its own. A phone
                // (or a folded or Slide Over window) stacks them in one column.
                Group {
                    if isWideScreen {
                        HStack(alignment: .top, spacing: 24) {
                            VStack(spacing: 16) { topBox(show: show, connected: connected, onAir: onAir, showReplay: showReplay) }
                                .frame(maxWidth: .infinity)
                            VStack(spacing: 16) { bottomBox(show: show, connected: connected, showReplay: showReplay) }
                                .frame(maxWidth: .infinity)
                        }
                    } else {
                        VStack(spacing: 16) {
                            topBox(show: show, connected: connected, onAir: onAir, showReplay: showReplay)
                            bottomBox(show: show, connected: connected, showReplay: showReplay)
                        }
                    }
                }
                .frame(maxWidth: contentMaxWidth)
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 24)
                .frame(maxWidth: .infinity)
            }
            .onPreferenceChange(AvatarCentreKey.self) { centres in
                model.avatarCentres = centres
            }
            // Reactions float above everything, including the scrolled content.
            GeometryReader { geo in
                ZStack {
                    ForEach(model.floating) { item in
                        FloatingReactionView(item: item, bounds: geo.size)
                    }
                }
                .frame(width: geo.size.width, height: geo.size.height)
            }
            .allowsHitTesting(false)
        }
        .coordinateSpace(name: showSpace)
    }

    /// Mirrors MeView's own `shareURL`: the show's public link, falling back
    /// to the API's own show page when the server hasn't computed one yet.
    private func shareURL(_ show: Show) -> URL {
        if let url = URL(string: show.shareableUrl), !show.shareableUrl.isEmpty { return url }
        return env.api.absolute("/show/\(show.id)")
    }

    /// Title, host, on-air state and the stage.
    @ViewBuilder
    private func topBox(show: Show, connected: ConnectedRoom?, onAir: Bool, showReplay: Bool) -> some View {
        StudioBox(
            show: show,
            onAir: onAir,
            room: connected,
            baseURL: env.baseURL,
            isHost: model.isHostOfShow,
            moodBusy: model.moodBusy || model.musicStageBusy,
            onMusicPick: { model.pickMusicMood($0) },
            signedIn: model.signedIn,
            hostFollowing: model.hostFollowing,
            hostFollowBusy: model.hostFollowBusy,
            onToggleHostFollow: { model.toggleHostFollow() },
            onToggleOnAir: { model.setOnAir(!(connected?.onAir ?? false)) },
            onToggleMic: { model.toggleMic() },
            onStepDown: { model.stage("leave") },
            shareURL: shareURL(show),
            onInvite: model.isHostOfShow ? { model.invite($0) } : nil,
            onOpenHost: { nav.push(.host(did: $0)) },
            onTapMember: model.isHostOfShow ? { member in
                if !member.isLocal { blockTarget = member }
            } : nil
        )
        if showReplay, let replay = show.replay {
            // Off air with a recording: play it instead of opening an empty stage.
            ReplayPanel(
                title: show.title,
                subtitle: "This show is off air.",
                replay: replay,
                audioUrl: env.api.absolute(replay.audioUrl)
            )
            if case .failed(let message) = model.room {
                Text(message).foregroundStyle(RabbleColors.liveText)
            }
            if model.isHostOfShow {
                Button(model.room.isJoining ? "Opening…" : "Open the studio") { model.joinShow() }
                    .buttonStyle(.bordered)
                    .disabled(model.room.isJoining)
                    .wideButton()
            }
        }
        if !showReplay {
            RoomPanel(model: model, show: show, onLogin: { showLogin = true })
        }
    }

    /// Who's listening: raised hands and the audience, once connected. On a
    /// wide screen the right-hand column otherwise sits empty, so it carries
    /// a placeholder instead — except replaying a recording, where the left
    /// column has no join action for this placeholder to point at.
    @ViewBuilder
    private func bottomBox(show: Show, connected: ConnectedRoom?, showReplay: Bool) -> some View {
        if let connected {
            AudiencePanel(
                room: connected,
                onInvite: connected.isHost ? { model.invite($0) } : nil,
                musicGuest: show.musicMood != nil && connected.onAir && !show.musicOnStage,
                onInviteMusic: connected.isHost ? { model.setMusicOnStage(true) } : nil,
                onTapMember: connected.isHost ? { member in
                    if !member.isLocal { blockTarget = member }
                } : nil
            )
        } else if isWideScreen, !showReplay {
            VStack(alignment: .leading, spacing: 6) {
                SectionLabel(text: Text("THE ROOM"))
                Text(model.room.isJoining ? "Connecting…" : "Join to see who's on stage and in the audience, and to send reactions.")
                    .foregroundStyle(RabbleColors.textSecondary)
            }
            .card()
        }
    }
}

// MARK: - Top box

/// The stage box — called the studio in the app's own copy ("Open the
/// studio", "wait in the studio"); it holds the on-air control and the
/// mute/step-down row that used to sit in a
/// separate "You're hosting" panel below, and an outline that itself
/// carries the show's on-air state: `live` at 2pt on air, the ordinary
/// `border` at 1.5pt off air, crossfading over 150ms (`state-change`).
private struct StudioBox: View {
    let show: Show
    let onAir: Bool
    let room: ConnectedRoom?
    let baseURL: URL
    let isHost: Bool
    let moodBusy: Bool
    let onMusicPick: (String?) -> Void
    let signedIn: Bool
    let hostFollowing: Bool
    let hostFollowBusy: Bool
    let onToggleHostFollow: () -> Void
    let onToggleOnAir: () -> Void
    let onToggleMic: () -> Void
    let onStepDown: () -> Void
    let shareURL: URL
    var onInvite: ((String) -> Void)?
    var onOpenHost: (String) -> Void = { _ in }
    /// Host only: tapping an on-stage member opens the block-scope dialog.
    /// Nil for non-hosts, so their tiles stay inert.
    var onTapMember: ((RoomMember) -> Void)? = nil

    // Only the outline's colour crossfades; the width snaps (mirrors
    // Android, where only the colour goes through `animateColorAsState`).
    // Tracked in its own unwatched `@State` so the `.animation(value:)`
    // below — which is keyed on `onAir`, the colour's own input — never
    // picks up the width's change: `onChange` assigns it in a separate,
    // un-animated transaction.
    @State private var outlineWidth: CGFloat = 1.5

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                if onAir {
                    LiveBadge().accessibilityIdentifier("show-on-air-badge")
                } else {
                    Pill(text: statusPill(show.status))
                }
                Spacer()
                Text("\(room?.listening ?? show.listenerCount) listening").font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary)
                    .accessibilityIdentifier("show-listening-count")
            }
            Text(show.title).font(RabbleFont.style(.title2, .semibold))
            HStack(spacing: 8) {
                Group {
                    if isHost {
                        HostSelfMicAvatarButton(
                            host: show.host,
                            onStage: room?.onStage ?? false,
                            micOn: room?.micOn ?? false,
                            onToggleMic: onToggleMic,
                            size: 28
                        )
                    } else {
                        HostAvatarButton(
                            host: show.host,
                            signedIn: signedIn,
                            following: hostFollowing,
                            busy: hostFollowBusy,
                            onToggle: onToggleHostFollow,
                            size: 28
                        )
                    }
                }
                .background(
                    GeometryReader { geo in
                        let frame = geo.frame(in: .named(showSpace))
                        Color.clear.preference(key: AvatarCentreKey.self, value: [show.host.did: CGPoint(x: frame.midX, y: frame.minY)])
                    }
                )
                // The host's own Rabble page (mirroring web's
                // internalProfileHref on SpeakerCard): its own tap
                // target, separate from the avatar's follow/mic toggle above.
                Text(show.host.label)
                    .foregroundStyle(RabbleColors.textSecondary)
                    .contentShape(Rectangle())
                    .highPriorityGesture(TapGesture().onEnded { onOpenHost(show.host.did) })
            }
            if !show.tags.isEmpty {
                FlowLayout(spacing: 6) { ForEach(show.tags, id: \.self) { Pill(text: Text(verbatim: $0)) } }
            }

            // The stage lives in the top box. Empty seats are drawn as placeholders.
            // Music shows up on stage like any other guest: visible to everyone once
            // a mood is set, and to the host beforehand too so there's a tile to tap
            // to pick one. The host is excluded here: the row above already shows
            // their avatar and name.
            SectionLabel(text: Text("ON STAGE")).padding(.top, 4)
            if show.saveToPds {
                Text("This show's recording is also saved to the host's account, where it's public.")
                    .font(RabbleFont.style(.caption))
                    .foregroundStyle(RabbleColors.textSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(RabbleColors.surface)
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(RabbleColors.border, lineWidth: 1))
            }
            let stage = room.map { stageMembers($0.members) } ?? []
            // musicOnStage only matters while live: off air, music is always on
            // stage once a mood is set (there is no audience placement to fall
            // back to). Mirrors SpaceRoom.tsx's Inner.
            let musicStaysOnStage = room.map { !$0.onAir || show.musicOnStage } ?? true
            let showMusicTile = room != nil && ((show.musicMood != nil && musicStaysOnStage) || (isHost && !(room?.onAir ?? false)))
            if stage.isEmpty, !showMusicTile {
                HStack(spacing: 12) {
                    ForEach(0..<3, id: \.self) { _ in PlaceholderSeat() }
                }
                Text(room == nil ? "Join to see who's on stage." : "No one on stage yet.")
                    .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textTertiary)
            } else {
                // Pseudo-host tiles (mirroring SpaceRoom.tsx's ShareEntry/
                // StageInviteEntry): a share tile for everyone, and a host-only invite
                // tile that disappears once the stage reaches the plan's cap.
                FlowLayout(spacing: 12) {
                    if showMusicTile, let room {
                        MusicTile(
                            baseURL: baseURL,
                            spaceId: show.id,
                            moodId: show.musicMood,
                            active: show.musicMood != nil && musicStaysOnStage && (!room.onAir || !room.remoteAudio),
                            canPick: isHost,
                            busy: moodBusy,
                            onPick: onMusicPick,
                            isLive: room.onAir
                        )
                    }
                    ForEach(stage) { member in
                        MemberTile(member: member, large: true, onTap: tapAction(for: member))
                    }
                    ShareStageTile(url: shareURL, title: show.title)
                    if isHost, let onInvite, let room, room.stageCap == nil {
                        InviteStageTile(
                            audience: room.members.filter { !$0.onStage },
                            invited: room.invited,
                            onInvite: onInvite
                        )
                    }
                }
            }

            // The studio's own controls: only once connected.
            // The divider is what keeps the on-air toggle from reading as a
            // caption on the last stage tile.
            if let room {
                Rectangle().fill(RabbleColors.divider).frame(height: 1)
                if room.isHost {
                    Button {
                        onToggleOnAir()
                    } label: {
                        HStack(spacing: 8) {
                            SignalActiveMark(active: room.onAir, size: 20, tint: room.onAir ? RabbleColors.ink : RabbleColors.textOnAccent)
                            Text(room.stageBusy ? "Working…" : (room.onAir ? "Go off air" : "Go on air"))
                        }
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(room.onAir ? RabbleColors.surfaceRaised : RabbleColors.live)
                    .disabled(room.stageBusy)
                    .wideButton(height: 52)
                }
                if room.onStage {
                    HStack(spacing: 8) {
                        Button(room.micOn ? "Mute mic" : "Unmute mic") { onToggleMic() }
                            .buttonStyle(.bordered).wideButton()
                        if room.join.role == "speaker" {
                            Button("Step down") { onStepDown() }
                                .buttonStyle(.bordered).disabled(room.stageBusy).wideButton()
                        }
                    }
                }
            }
        }
        .card(
            outlineColor: onAir ? RabbleColors.live : RabbleColors.border,
            outlineWidth: outlineWidth
        )
        .animation(.easeInOut(duration: 0.15), value: onAir)
        .onAppear { outlineWidth = onAir ? 2 : 1.5 }
        .onChange(of: onAir) { _, isOn in outlineWidth = isOn ? 2 : 1.5 }
    }

    /// The tap a host gives a stage member: open the block-scope
    /// dialog. Nil for non-hosts and for the host's own tile, which stay inert.
    private func tapAction(for member: RoomMember) -> (() -> Void)? {
        guard let onTapMember, !member.isLocal else { return nil }
        return { onTapMember(member) }
    }
}

/// The off-air status badge: the known values map to their own catalog
/// entry so they translate; `.capitalized` only covers a status the server
/// adds later and the catalog hasn't caught up to yet. Ended and expired
/// both read "Ended" (issue #967).
private func statusPill(_ status: String) -> Text {
    switch status {
    case "active", "live": return Text("Off air")
    case "scheduled": return Text("Scheduled")
    case "ended", "expired": return Text("Ended")
    default: return Text(verbatim: status.capitalized)
    }
}

/// An empty seat on the stage: a faint avatar-sized circle.
private struct PlaceholderSeat: View {
    var body: some View {
        VStack(spacing: 4) {
            ZStack {
                Circle().fill(RabbleColors.surfaceRaised.opacity(0.6))
                Circle().strokeBorder(RabbleColors.textTertiary.opacity(0.6), lineWidth: 1)
                Text("👤").font(RabbleFont.sans(22)).opacity(0.35).accessibilityHidden(true)
            }
            .frame(width: 64, height: 64)
            Text("Call in").font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textTertiary)
        }
        .frame(width: 80)
    }
}

/// Pseudo-host tile in the on-stage grid: a share action
/// next to the speakers, discoverable without opening the Me screen.
private struct ShareStageTile: View {
    let url: URL
    let title: String

    var body: some View {
        VStack(spacing: 4) {
            ShareLink(item: url, subject: Text(title), message: Text("\(title) on Rabble Radio")) {
                ZStack {
                    Circle().fill(RabbleColors.accent)
                    Image(systemName: "square.and.arrow.up").foregroundStyle(RabbleColors.textOnAccent)
                }
                .frame(width: 64, height: 64)
                .planRingWell()
            }
            .accessibilityLabel("Share this show")
            Text("Share").font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.text)
        }
        .frame(width: 80)
    }
}

/// Host-only pseudo-host tile in the on-stage grid: search
/// the current audience and invite one to the stage, without scrolling down
/// to the raised-hands panel. The caller hides it once the stage reaches the
/// plan's cap (the raised-hands panel's own Invite buttons stay, disabled).
private struct InviteStageTile: View {
    let audience: [RoomMember]
    let invited: Set<String>
    let onInvite: (String) -> Void
    @State private var open = false

    var body: some View {
        VStack(spacing: 4) {
            Button { open = true } label: {
                ZStack {
                    Circle().fill(RabbleColors.surface)
                    Circle().strokeBorder(RabbleColors.border, lineWidth: 1)
                    Image(systemName: "person.badge.plus").foregroundStyle(RabbleColors.text)
                }
                .frame(width: 64, height: 64)
                .planRingWell()
            }
            .accessibilityLabel("Invite to stage")
            Text("Invite").font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.text)
        }
        .frame(width: 80)
        .sheet(isPresented: $open) {
            StageInviteSheet(audience: audience, invited: invited) { identity in
                onInvite(identity)
                open = false
            }
        }
    }
}

/// The invite tile's search dialog: filters the current audience by name,
/// mirroring StageInviteEntry.tsx's own candidates/matches split.
private struct StageInviteSheet: View {
    @Environment(\.dismiss) private var dismiss
    let audience: [RoomMember]
    let invited: Set<String>
    let onInvite: (String) -> Void
    @State private var query = ""

    private var candidates: [RoomMember] { audience.filter { !invited.contains($0.identity) } }
    private var matches: [RoomMember] {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return candidates }
        return candidates.filter { $0.name.localizedCaseInsensitiveContains(q) }
    }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 12) {
                TextField("Search listeners", text: $query)
                    .textFieldStyle(.roundedBorder)
                    .padding(.horizontal)
                    .padding(.top, 8)
                if matches.isEmpty {
                    Text(
                        audience.isEmpty ? "No listeners yet."
                            : candidates.isEmpty ? "Everyone's already invited."
                            : "No listeners match that search."
                    )
                    .foregroundStyle(RabbleColors.textSecondary)
                    .padding(.horizontal)
                    Spacer()
                } else {
                    List(matches) { member in
                        Button { onInvite(member.identity) } label: {
                            HStack(spacing: 10) {
                                Avatar(name: member.name, avatarUrl: member.avatarUrl, size: 32, planBadge: member.planBadge)
                                Text(member.name).foregroundStyle(RabbleColors.text)
                            }
                        }
                    }
                    .listStyle(.plain)
                }
            }
            .background(RabbleColors.bg.ignoresSafeArea())
            .navigationTitle("Invite to stage")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Button("Cancel") { dismiss() } }
            }
        }
    }
}

// MARK: - Controls

/// Whether the room panel has anything left to show for a connected room:
/// mirrors Android's `roomPanelHasContent` (ShowScreen.kt) —
/// now that the on-air control and the mute/step-down row live in the
/// studio box, what's left is notices: the anonymous line, the duration and
/// listen-limit countdowns once they're inside their own 10-minute window
/// (matching `ShowDurationBanner`/`ListenLimitBanner`'s own `countdown`),
/// the off-air body (and, with it, the limit-reached line and the weekly
/// usage notice, both off-air only), and any server notice. `now` is the
/// caller's own clock rather than the system clock, so this stays pure.
func roomPanelHasContent(_ room: ConnectedRoom, now: Date) -> Bool {
    let countdown: TimeInterval = 10 * 60
    if room.join.anonymous { return true }
    if room.onAir, let endsAt = room.endsAt, endsAt.timeIntervalSince(now) <= countdown { return true }
    if !room.onStage, let listenLimitAt = room.listenLimitAt, listenLimitAt.timeIntervalSince(now) <= countdown { return true }
    if !room.onAir { return true }
    if room.notice != nil { return true }
    return false
}

private struct RoomPanel: View {
    @EnvironmentObject private var nav: Navigator
    @ObservedObject var model: ShowModel
    let show: Show
    let onLogin: () -> Void
    /// "you are tuned in": fires once, the moment the join/listen button is pressed.
    @State private var joinTapped = false
    // The panel is notices only now that the on-air control and the stage
    // row live in the studio box: ticked so a countdown banner entering its
    // last-10-minutes window still shows the card, not just a redraw
    // triggered by something else.
    @State private var now = Date()

    private var hasContent: Bool {
        guard case .connected(let room) = model.room else { return true }
        return roomPanelHasContent(room, now: now)
    }

    var body: some View {
        Group {
            if hasContent {
                VStack(alignment: .leading, spacing: 12) {
                    switch model.room {
                    case .idle, .failed:
                        idle
                    case .joining:
                        Text("Connecting…").foregroundStyle(RabbleColors.textSecondary)
                    case .noAccess(let message):
                        // Access was revoked mid-session: a
                        // terminal state, so no join/remind controls below it.
                        Text(message).foregroundStyle(RabbleColors.liveText)
                    case .connected(let room):
                        connected(room)
                    }
                }
                .card()
            }
        }
        .onReceive(Timer.publish(every: 1, on: .main, in: .common).autoconnect()) { date in
            if case .connected = model.room { now = date }
        }
    }

    @ViewBuilder
    private var idle: some View {
        if case .failed(let message) = model.room {
            Text(message).foregroundStyle(RabbleColors.liveText)
        }
        if model.signedIn, show.host.isSystem {
            // Hostless placeholder show: any signed-in viewer
            // can become its host, live or off air alike.
            Text("Nobody is hosting this show yet.")
                .foregroundStyle(RabbleColors.textSecondary)
            Button(model.claiming ? "Becoming the host…" : "Become the host") {
                model.claimHost()
            }
            .buttonStyle(.borderedProminent)
            .disabled(model.claiming)
            .wideButton()
        }
        if !show.isLive, !model.isHostOfShow {
            // Scheduled, just off air, or ended: three different prompts.
            let scheduled = show.status == "scheduled"
            let offAir = show.status == "active"
            // Built with String(localized:), not `+`: concatenating a literal loses
            // its catalog lookup (the combined value is a plain String by then).
            let notStartedMessage: String = {
                guard let at = show.scheduledAt else { return String(localized: "This show hasn't started yet.") }
                return String(localized: "This show hasn't started yet — planned for \(formatWhen(at)).")
            }()
            Text(scheduled
                 ? notStartedMessage
                 : offAir
                 ? String(localized: "The host is off air right now. Join to be in the audience the moment they go live.")
                 : String(localized: "The host is off air right now. Get notified the moment they go live."))
                .foregroundStyle(RabbleColors.textSecondary)
            if !offAir {
                if model.signedIn {
                    Button {
                        model.toggleRemind()
                    } label: {
                        Label(model.remindBusy ? "Saving…" : (model.reminded ? "You'll be notified" : "Notify me"),
                              systemImage: model.reminded ? "bell.fill" : "bell")
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(model.remindBusy)
                    .wideButton()
                    Text(model.reminded
                         ? "We'll notify you when the host goes on air. Tap again to cancel. Checks run when the app wakes up, about every 15 minutes."
                         : "Get a notification when the host goes on air.")
                        .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textTertiary)
                } else {
                    Button("Sign in to get notified", action: onLogin).buttonStyle(.bordered).wideButton()
                }
            }
            if model.signedIn, !show.host.isSystem {
                Button {
                    model.toggleHostFollow()
                } label: {
                    Label(model.hostFollowBusy ? "Saving…" : (model.hostFollowing ? "Following \(show.host.label)" : "Follow \(show.host.label)"),
                          systemImage: model.hostFollowing ? "bell.fill" : "bell")
                }
                .buttonStyle(.bordered)
                .disabled(model.hostFollowBusy)
                .wideButton()
                Text(model.hostFollowing
                     ? "We'll tell you whenever \(show.host.label) goes on air, on any show. Tap again to stop."
                     : "Get notified whenever \(show.host.label) goes on air, on any show, not just this one.")
                    .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textTertiary)
            }
            if model.signedIn, show.isNamedShow {
                Button {
                    model.toggleShowFollow()
                } label: {
                    Label(model.showFollowBusy ? "Saving…" : (model.showFollowing ? "Following \(show.title)" : "Follow \(show.title)"),
                          systemImage: model.showFollowing ? "bell.fill" : "bell")
                }
                .buttonStyle(.bordered)
                .disabled(model.showFollowBusy)
                .wideButton()
                Text(model.showFollowing
                     ? "We'll tell you whenever \(show.title) goes on air. Tap again to stop."
                     : "Get notified whenever \(show.title) goes on air.")
                    .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textTertiary)
            }
            if offAir {
                // Off air, not scheduled: every listener, signed in or anonymous, can
                // join early and sit in the audience ready for on air.
                Button(String(localized: "Join")) { model.joinShow() }
                    .buttonStyle(.borderedProminent)
                    .wideButton()
                Text("You'll be in the audience, ready the moment the host goes on air.")
                    .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textTertiary)
                if !model.signedIn {
                    // Join replaced the anonymous viewer's only reminder affordance here;
                    // keep a way to sign in so this screen isn't a dead end.
                    Button("Sign in", action: onLogin).buttonStyle(.bordered).wideButton()
                }
            }
        } else if !model.signedIn {
            Text("Listen without an account. You count toward the listener total but stay invisible; sign in to take the stage.")
                .foregroundStyle(RabbleColors.textSecondary)
            HStack(spacing: 8) {
                Button {
                    joinTapped = true
                    model.joinShow()
                } label: {
                    HStack(spacing: 8) {
                        SignalMark(moment: joinTapped ? .join : .quiet, size: 18, tint: RabbleColors.textOnAccent)
                        Text("Listen")
                    }
                }
                .buttonStyle(.borderedProminent).wideButton()
                .accessibilityIdentifier("room-join-button")
                Button("Sign in", action: onLogin).buttonStyle(.bordered).wideButton()
            }
        } else {
            Text(show.isLive
                 ? "The show is on air. Joining puts you in the audience."
                 : "The host is off air. You can join and wait in the studio; audio starts when they go on air.")
                .foregroundStyle(RabbleColors.textSecondary)
            Button {
                joinTapped = true
                model.joinShow()
            } label: {
                HStack(spacing: 8) {
                    SignalMark(moment: joinTapped ? .join : .quiet, size: 18, tint: RabbleColors.textOnAccent)
                    Text("Join")
                }
            }
            .buttonStyle(.borderedProminent).wideButton()
            .accessibilityIdentifier("room-join-button")
        }
    }

    @ViewBuilder
    private func connected(_ room: ConnectedRoom) -> some View {
        // The only one of the four status lines that carries information the
        // rest of the screen does not: everyone else's role now reads from
        // the studio's own controls and their tile on stage or in LISTENING.
        if room.join.anonymous {
            Text("Listening anonymously")
                .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary)
        }
        if room.onAir, let endsAt = room.endsAt {
            ShowDurationBanner(endsAt: endsAt, onLimitReached: room.isHost ? { model.endShowForDurationLimit() } : nil)
        }
        if !room.onStage, let listenLimitAt = room.listenLimitAt {
            ListenLimitBanner(limitAt: listenLimitAt, onLimitReached: { model.disconnectForListenLimit() })
        }
        // Gated on onAir like the web's anon banner: the server meters the
        // budget from go-live, so it must not count (or show) during a pre-show
        // hold or an off-air lull.
        if !room.onStage, room.onAir, let anonBudgetAt = room.anonBudgetAt {
            AnonBudgetBanner(limitAt: anonBudgetAt, onLimitReached: { model.disconnectForAnonBudget() })
        }
        if !room.onAir {
            if room.isHost, let limitReachedMinutes = room.limitReachedMinutes {
                Text("Your show reached its \(limitReachedMinutes)-minute limit.")
                    .font(RabbleFont.style(.body)).fontWeight(.semibold).foregroundStyle(RabbleColors.liveText)
            }
            Text(room.isHost
                 ? "Off air: only the stage can hear each other. Invite co-hosts from the web, name the show with Edit, then go on air to broadcast and record."
                 : room.onStage ? "Off air: only the stage can hear each other right now."
                 : "Off air: you'll hear audio as soon as the host goes on air.")
                .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary)
            if room.isHost {
                WeeklyShowUsageNotice(usage: model.me?.weeklyShowUsage ?? WeeklyShowUsage(), onUpgrade: { nav.push(.plans) })
            }
        }
        if let notice = room.notice {
            Text(notice).font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary)
        }
    }
}

// MARK: - Audience

/// Duration cap countdown: renders nothing more than 10
/// minutes before `endsAt`, a plain status inside that window, a warning
/// inside the last 5 minutes — mirroring ShowDurationBanner.tsx.
/// `onLimitReached` fires once, the moment it reaches zero; only the host's
/// call site passes one, so only the host's own client ends the show.
private struct ShowDurationBanner: View {
    let endsAt: Date
    var onLimitReached: (() -> Void)?

    @State private var now = Date()
    @State private var fired = false

    private static let countdown: TimeInterval = 10 * 60
    private static let warning: TimeInterval = 5 * 60

    var body: some View {
        let remaining = endsAt.timeIntervalSince(now)
        Group {
            if remaining <= Self.countdown {
                let warning = remaining <= Self.warning
                Text(remaining > 0 ? "This show ends in \(formatCountdown(remaining))" : "This show has reached its time limit.")
                    .font(RabbleFont.style(.caption))
                    .fontWeight(warning ? .semibold : .regular)
                    .foregroundStyle(warning ? RabbleColors.liveText : RabbleColors.textSecondary)
            }
        }
        .onReceive(Timer.publish(every: 1, on: .main, in: .common).autoconnect()) { date in
            now = date
            if !fired, endsAt <= date {
                fired = true
                onLimitReached?()
            }
        }
    }
}

/// Weekly listen limit countdown: renders nothing more
/// than 10 minutes before `limitAt`, a plain status inside that window, a
/// warning inside the last 5 minutes — mirrors ListenLimitBanner.tsx and
/// ShowDurationBanner above. `onLimitReached` fires once, the moment it
/// reaches zero, disconnecting the listener (ShowModel.disconnectForListenLimit).
private struct ListenLimitBanner: View {
    let limitAt: Date
    let onLimitReached: () -> Void

    @State private var now = Date()
    @State private var fired = false

    private static let countdown: TimeInterval = 10 * 60
    private static let warning: TimeInterval = 5 * 60

    var body: some View {
        let remaining = limitAt.timeIntervalSince(now)
        Group {
            if remaining <= Self.countdown {
                let warning = remaining <= Self.warning
                Text(remaining > 0 ? "You have \(formatCountdown(remaining)) of listening time left this week" : "You've used your listening time this week.")
                    .font(RabbleFont.style(.caption))
                    .fontWeight(warning ? .semibold : .regular)
                    .foregroundStyle(warning ? RabbleColors.liveText : RabbleColors.textSecondary)
            }
        }
        .onReceive(Timer.publish(every: 1, on: .main, in: .common).autoconnect()) { date in
            now = date
            if !fired, limitAt <= date {
                fired = true
                onLimitReached()
            }
        }
    }
}

/// Anonymous listening budget countdown (issue #865). The 5-minute budget is
/// always inside the 10-minute window, so this is always in its warning style,
/// mirroring the web's `ListenLimitBanner` with `variant="anonymous"`.
/// `onLimitReached` fires once at zero, cutting the listener off and holding
/// them at the sign-in prompt (ShowModel.disconnectForAnonBudget).
private struct AnonBudgetBanner: View {
    let limitAt: Date
    let onLimitReached: () -> Void

    @State private var now = Date()
    @State private var fired = false

    private static let countdown: TimeInterval = 10 * 60
    private static let warning: TimeInterval = 5 * 60

    var body: some View {
        let remaining = limitAt.timeIntervalSince(now)
        Group {
            if remaining <= Self.countdown {
                let warning = remaining <= Self.warning
                Text(remaining > 0
                     ? "You have \(formatCountdown(remaining)) of anonymous listening left. Sign in to keep listening."
                     : "Your anonymous listening time is up. Sign in to keep listening.")
                    .font(RabbleFont.style(.caption))
                    .fontWeight(warning ? .semibold : .regular)
                    .foregroundStyle(warning ? RabbleColors.liveText : RabbleColors.textSecondary)
            }
        }
        .onReceive(Timer.publish(every: 1, on: .main, in: .common).autoconnect()) { date in
            now = date
            if !fired, limitAt <= date {
                fired = true
                onLimitReached()
            }
        }
    }
}

/// `m:ss` countdown, shared by `ShowDurationBanner` and `ListenLimitBanner`.
private func formatCountdown(_ seconds: TimeInterval) -> String {
    let total = max(0, Int(seconds.rounded(.up)))
    return String(format: "%d:%02d", total / 60, total % 60)
}

private struct AudiencePanel: View {
    let room: ConnectedRoom
    /// Present for the host: invites a listener onto the stage.
    var onInvite: ((String) -> Void)?
    /// Music removed from stage while live; shown last, like a listener.
    var musicGuest: Bool = false
    /// Present for the host: invites the music back onto the stage with the same mood.
    var onInviteMusic: (() -> Void)?
    /// Host only: tapping a listener opens the block-scope dialog.
    var onTapMember: ((RoomMember) -> Void)? = nil

    var body: some View {
        let audience = room.members.filter { !$0.onStage }
        let hands = room.raisedHands
        VStack(alignment: .leading, spacing: 12) {
            if let onInvite, !hands.isEmpty {
                SectionLabel(text: Text("RAISED HANDS · \(hands.count)"))
                if let stageCap = room.stageCap {
                    (stageCap.isFreeHost
                        ? Text("Stage is full (up to \(stageCap.limit) on stage).") + Text(" ") + Text("Upgrade your plan to raise the cap.")
                        : Text("Stage is full (up to \(stageCap.limit) on stage)."))
                        .font(RabbleFont.style(.caption))
                        .foregroundStyle(RabbleColors.textSecondary)
                }
                ForEach(hands) { member in
                    HStack(spacing: 10) {
                        Avatar(name: member.name, avatarUrl: member.avatarUrl, size: 36, planBadge: member.planBadge)
                        Text("✋ \(member.name)")
                            .font(RabbleFont.style(.subheadline, .semibold))
                            .foregroundStyle(RabbleColors.text)
                            .lineLimit(1)
                        Spacer(minLength: 8)
                        if room.invited.contains(member.identity) {
                            Pill(text: Text("Invited"), color: RabbleColors.textOnInk, background: RabbleColors.ink)
                        } else {
                            Button("Invite") { onInvite(member.identity) }
                                .buttonStyle(.borderedProminent)
                                .controlSize(.small)
                                .disabled(room.stageCap != nil)
                        }
                    }
                    .padding(10)
                    .background(RabbleColors.highlightMuted)
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .accessibilityIdentifier("raised-hand-\(member.identity)")
                }
            }
            SectionLabel(text: Text("LISTENING · \(audience.count + room.anonymousListeners)"))
            if audience.isEmpty, !musicGuest {
                Text(room.anonymousListeners > 0 ? "\(room.anonymousListeners) listening without an account." : "Nobody in the audience yet.")
                    .foregroundStyle(RabbleColors.textSecondary)
            } else {
                FlowLayout(spacing: 10) {
                    ForEach(audience) { member in
                        MemberTile(member: member, large: false, onTap: tapAction(for: member))
                    }
                    if musicGuest { MusicListenerTile(onInvite: onInviteMusic) }
                }
                if room.anonymousListeners > 0 {
                    Text("+\(room.anonymousListeners) listening without an account")
                        .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary)
                }
            }
        }
        .card()
    }

    /// The tap a host gives a listener: open the block-scope
    /// dialog. Nil for non-hosts and for the host's own tile, which stay inert.
    private func tapAction(for member: RoomMember) -> (() -> Void)? {
        guard let onTapMember, !member.isLocal else { return nil }
        return { onTapMember(member) }
    }
}

/// Music parked in the audience/listening list after the host removes it
/// from the stage while live. Visible to everyone; only
/// the host gets the Invite control that puts it back on stage with the
/// same mood automatically.
private struct MusicListenerTile: View {
    var onInvite: (() -> Void)?

    var body: some View {
        VStack(spacing: 4) {
            ZStack {
                Circle().fill(RabbleColors.ink)
                Image(systemName: "music.note").font(RabbleFont.sans(18, .semibold)).foregroundStyle(RabbleColors.textOnInk)
            }
            .frame(width: 44, height: 44)
            .planRingWell()
            Text(onInvite != nil ? "Invite" : "Music")
                .font(RabbleFont.style(.caption, onInvite != nil ? .semibold : .regular))
                .foregroundStyle(onInvite != nil ? RabbleColors.accent : RabbleColors.text)
                .lineLimit(1)
        }
        .frame(width: 60)
            .frame(minHeight: 44)
        .contentShape(Rectangle())
        .onTapGesture { onInvite?() }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(onInvite != nil ? "Invite music back to the stage" : "Music")
        .accessibilityAddTraits(onInvite != nil ? .isButton : [])
    }
}

private struct MemberTile: View {
    let member: RoomMember
    let large: Bool
    /// Host only: tapping the tile opens the block-scope dialog.
    /// Nil for non-hosts and for the host's own tile, which stay inert.
    var onTap: (() -> Void)? = nil

    var body: some View {
        let size: CGFloat = large ? 64 : 44
        let tile = VStack(spacing: 4) {
            ZStack(alignment: .bottomTrailing) {
                Avatar(name: member.name, avatarUrl: member.avatarUrl, size: size, ring: member.speaking ? RabbleColors.success : nil, planBadge: member.planBadge)
                if member.onStage, !member.micOn {
                    Text("🔇")
                        .font(RabbleFont.sans(10))
                        .frame(width: 18, height: 18)
                        .background(RabbleColors.surface)
                        .clipShape(Circle())
                        .accessibilityLabel("Muted")
                } else if member.handRaised {
                    Text("✋")
                        .font(RabbleFont.sans(11))
                        .frame(width: 20, height: 20)
                        .background(RabbleColors.highlight)
                        .clipShape(Circle())
                        .accessibilityLabel("Hand raised")
                }
            }
            .background(
                GeometryReader { geo in
                    let frame = geo.frame(in: .named(showSpace))
                    Color.clear.preference(key: AvatarCentreKey.self, value: [member.identity: CGPoint(x: frame.midX, y: frame.minY)])
                }
            )
            (member.isLocal ? Text("You") : Text(verbatim: member.name))
                .font(RabbleFont.style(.caption))
                .foregroundStyle(RabbleColors.text)
                .lineLimit(1)
                .multilineTextAlignment(.center)
            if member.isHost {
                Text("Host").font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.accent)
            }
        }
        .frame(width: size + 16)

        if let onTap {
            tile
                .contentShape(Rectangle())
                .onTapGesture(perform: onTap)
                .accessibilityElement(children: .combine)
                .accessibilityLabel("Block \(member.name)")
                .accessibilityAddTraits(.isButton)
        } else {
            tile
        }
    }
}

// MARK: - Reactions

/// Pinned to the bottom of the show: one tap to react, and an exit that asks first.
private struct ReactionBar: View {
    let onReact: (String) -> Void
    let onLeave: () -> Void
    /// nil hides the control (anonymous listeners and people already on stage).
    var handRaised: Bool? = nil
    var onToggleHand: () -> Void = {}

    var body: some View {
        HStack {
            if let handRaised {
                Button(action: onToggleHand) {
                    Image(systemName: handRaised ? "hand.raised.fill" : "hand.raised")
                        .font(RabbleFont.sans(20, .semibold))
                        .foregroundStyle(handRaised ? RabbleColors.textOnInk : RabbleColors.text)
                        .frame(width: 52, height: 52)
                        .background(handRaised ? RabbleColors.ink : RabbleColors.highlightMuted)
                        .clipShape(Circle())
                        .overlay(Circle().strokeBorder(RabbleColors.border, lineWidth: 1.5))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(handRaised ? "Lower hand" : "Raise hand to speak")
                .accessibilityAddTraits(handRaised ? .isSelected : [])
            }
            ForEach(reactions, id: \.self) { emoji in
                Spacer(minLength: 0)
                Button {
                    onReact(emoji)
                } label: {
                    Text(emoji)
                        .font(RabbleFont.sans(26))
                        .frame(width: 52, height: 52)
                        .background(RabbleColors.surfaceRaised)
                        .clipShape(Circle())
                }
                .buttonStyle(.plain)
            }
            Spacer(minLength: 0)
            Button(action: onLeave) {
                Image(systemName: "rectangle.portrait.and.arrow.right")
                    .font(RabbleFont.sans(20, .semibold))
                    .foregroundStyle(RabbleColors.liveText)
                    .frame(width: 52, height: 52)
                    .background(RabbleColors.live.opacity(0.18))
                    .clipShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Leave the show")
            .accessibilityIdentifier("reaction-bar-leave-button")
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(maxWidth: reactionBarMaxWidth)
        .frame(maxWidth: .infinity)
        .background(RabbleColors.surface)
    }
}

private struct ReactionValues {
    var alpha: Double = 0
    var scale: Double = 1.35
    var progress: Double = 0
}

/// The chip's centre for a reaction at `progress` (0…1) through its flight,
/// for a sender whose avatar's top centre is at `origin` (nil when their
/// tile is not on screen) in a `bounds`-sized room. It rises from the
/// sender's avatar when there is room above it; an avatar at the top of the
/// screen has none, so those rise from the bottom centre instead and stay
/// visible. A tile that has just scrolled past the bottom edge keeps its
/// column: the chip starts just above the bottom edge, no higher than 38pt
/// above the tile, so it still reads as rising from the sender (mirrors the
/// web's bounded lift). With `allowLift` false (reduced motion, where the
/// chip never moves) that start position would sit behind the bottom bar
/// and stay invisible, so those tiles use the bottom-centre fallback.
func reactionChipPosition(origin: CGPoint?, bounds: CGSize, progress: Double, drift: CGFloat, allowLift: Bool = true) -> CGPoint {
    guard let origin else {
        return CGPoint(x: bounds.width / 2 + drift, y: bounds.height - 40 - 260 * progress)
    }
    if origin.y >= 140, origin.y <= bounds.height {
        let room = min(origin.y - 60, 220)
        return CGPoint(x: origin.x + drift, y: origin.y - 32 - room * progress)
    }
    if allowLift, origin.y > bounds.height, origin.y - bounds.height <= 40 {
        let room = min(origin.y - 60, 220)
        let start = max(bounds.height - 20, origin.y - 38)
        return CGPoint(x: origin.x + drift, y: start - room * progress)
    }
    return CGPoint(x: bounds.width / 2 + drift, y: bounds.height - 40 - 260 * progress)
}

/// A reaction chip rising from someone's avatar. It pops in at full
/// strength, holds solid for most of its life so the room can read who sent
/// what, then fades as it drifts off.
private struct FloatingReactionView: View {
    let item: FloatingEmoji
    let bounds: CGSize
    @State private var fired = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if reduceMotion {
            // Held at full strength and in its start position for the same
            // window `ShowModel` keeps the item alive, instead of rising and
            // fading. No lift: the chip never moves, so a start position
            // behind the bottom bar would stay invisible.
            chip
                .opacity(1)
                .scaleEffect(1)
                .position(position(progress: 0, drift: 0, allowLift: false))
        } else {
            KeyframeAnimator(initialValue: ReactionValues(), trigger: fired) { values in
                let drift = item.jitter * values.progress
                chip
                    .opacity(values.alpha)
                    .scaleEffect(values.scale)
                    .position(position(progress: values.progress, drift: drift, allowLift: true))
            } keyframes: { _ in
                KeyframeTrack(\.alpha) {
                    LinearKeyframe(1, duration: reactionFloatSeconds * 0.08)
                    LinearKeyframe(1, duration: reactionFloatSeconds * 0.52)
                    LinearKeyframe(0, duration: reactionFloatSeconds * 0.40)
                }
                KeyframeTrack(\.scale) {
                    LinearKeyframe(1.0, duration: reactionFloatSeconds * 0.15)
                    LinearKeyframe(0.95, duration: reactionFloatSeconds * 0.85)
                }
                KeyframeTrack(\.progress) {
                    LinearKeyframe(1, duration: reactionFloatSeconds)
                }
            }
            .onAppear { fired = true }
        }
    }

    private func position(progress: Double, drift: CGFloat, allowLift: Bool) -> CGPoint {
        reactionChipPosition(origin: item.origin, bounds: bounds, progress: progress, drift: drift, allowLift: allowLift)
    }

    private var chip: some View {
        Text(item.emoji)
        .font(RabbleFont.sans(28))
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(RabbleColors.surfaceRaised)
        .clipShape(Capsule())
        .overlay(Capsule().strokeBorder(RabbleColors.textTertiary, lineWidth: 1))
        .fixedSize()
    }
}

// MARK: - Music and replay

/// One glyph per mood so a guest's tile is recognizable at a glance; moods
/// without a listed icon (or no mood picked) fall back to "music.note".
/// Mirrors MOOD_ICONS in src/components/MusicCard.tsx.
private let moodIcons: [String: String] = [
    "lounge": "wineglass.fill",
    "upbeat": "sparkles",
    "focus": "brain.head.profile",
    "groove": "opticaldisc",
]

/// Pre-show music, rendered as a tile in the on-stage grid the same way a
/// MemberTile is — each phone plays the mood's tracks locally
/// while `active`; nothing enters the room or the recording. The host taps
/// the tile (off air only) for a menu to change the mood or remove music
/// from the stage.
private struct MusicTile: View {
    let baseURL: URL
    let spaceId: String
    let moodId: String?
    let active: Bool
    let canPick: Bool
    let busy: Bool
    let onPick: (String?) -> Void
    var isLive: Bool = false
    @StateObject private var player = MusicPlayer()

    private var mood: MusicMood? { Music.mood(moodId) }
    private var playlist: [MusicTrack] { mood.map { Music.playlist($0, spaceId: spaceId) } ?? [] }
    private var track: MusicTrack? { playlist.isEmpty ? nil : playlist[player.index % playlist.count] }
    private var url: URL? { track.map { Music.url(baseURL: baseURL, track: $0) } }
    private var playing: Bool { active && url != nil }

    var body: some View {
        VStack(spacing: 4) {
            ZStack(alignment: .bottomTrailing) {
                avatar
                if !playing {
                    Text("🔇")
                        .font(RabbleFont.sans(10))
                        .frame(width: 18, height: 18)
                        .background(RabbleColors.surface)
                        .clipShape(Circle())
                        .accessibilityLabel("Muted")
                }
            }
            (track.map { Text(verbatim: $0.guestName) } ?? Text("Music"))
                .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.text).lineLimit(1)
            (mood.map { Text($0.label) } ?? Text("No music"))
                .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary).lineLimit(1)
            if let track, let licenseUrl = URL(string: track.licenseUrl) {
                HStack(spacing: 0) {
                    Text(playing ? "Now playing — " : "Next up — ")
                        .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textTertiary)
                    Link(track.license, destination: licenseUrl)
                        .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textTertiary)
                }
                .lineLimit(1)
            }
            if let error = player.error {
                Text(error)
                    .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.liveText)
                    .multilineTextAlignment(.center)
            }
        }
        .frame(width: 80)
        .onChange(of: moodId) { _, _ in player.index = 0 }
        .onChange(of: playing) { _, _ in sync() }
        .onChange(of: url) { _, _ in sync() }
        .onAppear { sync() }
        .onDisappear { player.stop() }
    }

    @ViewBuilder
    private var avatar: some View {
        let symbol = mood.flatMap { moodIcons[$0.id] } ?? "music.note"
        let circle = ZStack {
            Circle().fill(RabbleColors.ink)
            Image(systemName: symbol).font(RabbleFont.sans(24, .semibold)).foregroundStyle(RabbleColors.textOnInk)
        }
        .frame(width: 64, height: 64)
        .planRingWell()

        if canPick {
            Menu {
                Text(isLive
                     ? "Plays for everyone in the room. It is not recorded."
                     : "Plays for everyone waiting in the room until you go on air. It is not recorded.")
                ForEach(Music.moods) { m in
                    Button {
                        onPick(m.id)
                    } label: {
                        if m.id == mood?.id {
                            Label(m.label, systemImage: "checkmark")
                        } else {
                            Text(m.label)
                        }
                    }
                    .disabled(busy)
                }
                if mood != nil {
                    Button("Remove from stage", role: .destructive) { onPick(nil) }
                        .disabled(busy)
                }
            } label: {
                circle
            }
            .accessibilityLabel("Music actions")
        } else {
            circle
        }
    }

    private func sync() {
        let count = playlist.count
        player.sync(url: url, playing: playing) {
            if count > 0 { player.index = (player.index + 1) % count }
        }
    }
}

/// Plays one finished recording. Shared by the show screen (off air, with a
/// `subtitle` saying so) and the Me screen's following-feed episode list
/// (no subtitle: these episodes aren't necessarily off air right
/// now, just published).
struct ReplayPanel: View {
    let title: String
    let subtitle: LocalizedStringKey?
    let replay: Replay
    @StateObject private var player: ReplayPlayer

    init(title: String, subtitle: LocalizedStringKey?, replay: Replay, audioUrl: URL) {
        self.title = title
        self.subtitle = subtitle
        self.replay = replay
        _player = StateObject(wrappedValue: ReplayPlayer(url: audioUrl, durationSeconds: replay.durationSeconds))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Pill(text: Text("Replay"))
                if let subtitle {
                    Text(subtitle).font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary)
                }
            }
            Text("Listen to the recording of \(title).")
            HStack(spacing: 12) {
                Button {
                    player.toggle()
                } label: {
                    Image(systemName: player.playing ? "pause.fill" : "play.fill")
                        .font(RabbleFont.sans(22))
                        .frame(width: 56, height: 56)
                }
                .buttonStyle(.borderedProminent)
                .accessibilityLabel(player.playing ? "Pause" : "Play")
                VStack(spacing: 4) {
                    Slider(
                        value: Binding(
                            get: { player.duration > 0 ? player.position / player.duration : 0 },
                            set: { player.seek(to: $0) }
                        ),
                        in: 0...1
                    )
                    .disabled(player.duration <= 0)
                    .accessibilityLabel("Playback position")
                    .accessibilityValue("\(formatClock(player.position)) of \(formatClock(player.duration))")
                    HStack {
                        Text(formatClock(player.position))
                        Spacer()
                        (player.loading ? Text("Loading…") : Text(verbatim: formatClock(player.duration)))
                    }
                    .font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textSecondary)
                }
            }
            let meta = [
                replay.startedAt.isEmpty ? nil : String(localized: "Recorded \(formatWhen(replay.startedAt))"),
                replay.sizeBytes.map { String(format: "%.1f MB", Double($0) / 1_048_576) },
            ].compactMap { $0 }.joined(separator: " · ")
            if !meta.isEmpty {
                Text(meta).font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.textTertiary)
            }
            if let error = player.error {
                Text(error).font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.liveText)
            }
        }
        .card()
    }
}

// MARK: - Ended shows

/// An ended or expired show: a page about what already aired, not a room to
/// enter (issue #967). Its past recordings, newest first, or an empty state
/// — and no join, listen or studio control for anyone, host included.
private struct EndedShowView: View {
    let show: Show
    let api: RabbleAPI

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                header
                if show.recordingEntries.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(String(localized: "No recordings from this show."))
                        // Host-only, mirrors the web's ended-page hint: a host
                        // whose plan can't record is told which plan to upgrade
                        // to. The fields are only sent to the host, so their
                        // presence implies the viewer is the host.
                        if let plans = show.hostUpgradePlanNames, show.hostCanRecord == false {
                            Text(String(localized: "This show has no replay available. Upgrade to \(plans.plus) or \(plans.pro) to record future shows."))
                                .font(RabbleFont.style(.caption))
                                .foregroundStyle(RabbleColors.textSecondary)
                        }
                    }
                    .foregroundStyle(RabbleColors.textSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .card()
                } else {
                    ForEach(show.recordingEntries) { entry in
                        EndedRecordingRow(entry: entry, audioUrl: api.absolute(entry.audioUrl))
                    }
                }
            }
            .frame(maxWidth: contentMaxWidth)
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 24)
            .frame(maxWidth: .infinity)
        }
    }

    /// The show's header card: the room's top box without the stage and its
    /// controls — the show is over, so there is nothing left to control.
    private var header: some View {
        VStack(alignment: .leading, spacing: 10) {
            Pill(text: Text("Ended"))
            Text(show.title).font(RabbleFont.style(.title2, .semibold))
            HStack(spacing: 8) {
                Avatar(name: show.host.label, avatarUrl: show.host.avatarUrl, size: 28)
                Text(show.host.label)
                    .foregroundStyle(RabbleColors.textSecondary)
            }
            if !show.tags.isEmpty {
                FlowLayout(spacing: 6) {
                    ForEach(show.tags, id: \.self) { Pill(text: Text(verbatim: $0)) }
                }
            }
        }
        .card()
    }
}

/// One row of an ended show's recording list (issue #967): a compact,
/// playable row. Recordings carry no title, so the row is labelled by its
/// recording date, and a published episode is badged.
private struct EndedRecordingRow: View {
    let entry: RecordingEntry
    let audioUrl: URL
    @StateObject private var player: ReplayPlayer

    init(entry: RecordingEntry, audioUrl: URL) {
        self.entry = entry
        self.audioUrl = audioUrl
        _player = StateObject(wrappedValue: ReplayPlayer(url: audioUrl, durationSeconds: entry.durationSeconds))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 12) {
                Button {
                    player.toggle()
                } label: {
                    Image(systemName: player.playing ? "pause.fill" : "play.fill")
                        .font(RabbleFont.sans(18))
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(.borderedProminent)
                .accessibilityLabel(player.playing ? "Pause" : "Play")
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 8) {
                        Text(title)
                            .font(RabbleFont.style(.body, .semibold))
                            .lineLimit(1)
                        if entry.published {
                            Pill(text: Text("Episode"))
                        }
                    }
                    Slider(
                        value: Binding(
                            get: { player.duration > 0 ? player.position / player.duration : 0 },
                            set: { player.seek(to: $0) }
                        ),
                        in: 0...1
                    )
                    .disabled(player.duration <= 0)
                    .accessibilityLabel("Playback position")
                    .accessibilityValue("\(formatClock(player.position)) of \(formatClock(player.duration))")
                    HStack {
                        Text(formatClock(player.position))
                        Spacer()
                        Text(formatClock(player.duration))
                    }
                    .font(RabbleFont.style(.caption))
                    .foregroundStyle(RabbleColors.textSecondary)
                }
            }
            if let size = entry.sizeBytes {
                Text(String(format: "%.1f MB", Double(size) / 1_048_576))
                    .font(RabbleFont.style(.caption))
                    .foregroundStyle(RabbleColors.textTertiary)
            }
            if let error = player.error {
                Text(error).font(RabbleFont.style(.caption)).foregroundStyle(RabbleColors.liveText)
            }
        }
        .card()
    }

    /// Recordings carry no title, so the row is labelled by its date.
    private var title: String {
        entry.startedAt.isEmpty ? String(localized: "Recording") : formatWhen(entry.startedAt)
    }
}
