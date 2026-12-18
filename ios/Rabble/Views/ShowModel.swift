import AVFoundation
import Foundation
import LiveKit
import SwiftUI

/// One person in the room as the UI shows them. Anonymous listeners are counted, not listed.
struct RoomMember: Identifiable, Hashable {
    let identity: String
    let name: String
    let avatarUrl: String?
    let isHost: Bool
    let onStage: Bool
    let speaking: Bool
    let micOn: Bool
    let isLocal: Bool
    /// Listener asking to speak (LiveKit participant attribute `hand`).
    let handRaised: Bool
    /// This person's avatar-ring mark, or nil for Pirate.
    var planBadge: PlanBadge? = nil
    var id: String { identity }
}

/// The ON STAGE grid: every on-stage member except the host, who already has their own row in the header.
func stageMembers(_ members: [RoomMember]) -> [RoomMember] {
    members.filter { $0.onStage && !$0.isHost }
}

/// The host's plan stage cap is reached: disables every
/// Invite button (accepting a raised hand is the same action) and explains
/// why, with an upgrade hint only when the host is on Free — Plus and Pro
/// share the same cap. Mirrors `SpaceRoom.tsx`'s own `stageCap`: occupancy
/// is on-stage members (which already includes the host) plus this
/// session's pending invites — only ever a soft, client-side gate, since
/// the server enforces the real cap regardless of what this adds up to.
struct StageCap: Equatable {
    let limit: Int
    let isFreeHost: Bool
}

/// A reaction in flight. `origin` is the top centre of the sender's avatar
/// in the show's coordinate space; nil when their tile is not on screen, in
/// which case it rises from the bottom centre.
struct FloatingEmoji: Identifiable {
    let id: UInt64
    let emoji: String
    let origin: CGPoint?
    let jitter: CGFloat
}

/// How long a reaction stays on screen.
let reactionFloatSeconds: Double = 3.2
let reactions = ["👍", "❤️", "😂", "🎉", "👏"]
private let stagePollSeconds: Double = 4

/// Mirrors SpaceRoom.tsx's FALLBACK_MAX_SHOW_MINUTES: the duration cap a
/// client that never learned the host's actual limit assumes
/// for the "reached its N-minute limit" message, duplicated rather than
/// fetched from the server since this fires from a locally-reasoned state
/// change.
private let fallbackMaxShowMinutes = 75

/// What `limitReachedMinutes` becomes after an on-air transition: going
/// back on air clears it; ending with `reason ==
/// "duration_limit"` sets it, falling back to the default cap if this
/// client never learned the host's own; anything else leaves it alone.
func nextLimitReachedMinutes(current: Int?, maxShowMinutes: Int?, nextOnAir: Bool, reason: String?) -> Int? {
    if nextOnAir { return nil }
    if reason == "duration_limit" { return maxShowMinutes ?? fallbackMaxShowMinutes }
    return current
}

struct ConnectedRoom {
    var join: JoinResponse
    var members: [RoomMember] = []
    var anonymousListeners: Int = 0
    var micOn: Bool = false
    var onAir: Bool = false
    /// Before its scheduled start time; flips false for good once the show goes live, since nothing reschedules one back.
    var scheduled: Bool = false
    var stageBusy: Bool = false
    var notice: String?
    /// Someone other than us is publishing audio (so pre-show music should yield).
    var remoteAudio: Bool = false
    /// The local listener's hand is up.
    var handRaised: Bool = false
    /// Listeners the host has invited this session.
    var invited: Set<String> = []
    /// A pending invite from the host awaiting our accept/decline.
    var invitePending: Bool = false
    /// Listener only: local playback muted via the lock screen.
    var listenerMuted: Bool = false
    /// When the duration cap will end this show, or nil off air or unlimited. Drives the room's countdown.
    var endsAt: Date?
    /// The cap behind `endsAt`, for the "reached its N-minute limit" message.
    var maxShowMinutes: Int?
    /// Set once this show just ended for hitting its duration cap, cleared the moment it's back on air.
    var limitReachedMinutes: Int?
    /// Weekly listen limit deadline for this client:
    /// `now + join.listenSecondsLeft`, fixed on the first connect and carried
    /// unchanged across every reconnect in the same room visit — a stage
    /// transition's `connect` reuses the original join's stale
    /// `listenSecondsLeft`, so recomputing from it on every call would also
    /// erase whatever audience time was already spent before going on stage,
    /// not just the stage time. Nil when unlimited,
    /// host, or on stage.
    var listenLimitAt: Date?
    /// ISO string of when some of this window's usage ages out, for the
    /// disconnect message; nil along with `listenLimitAt`.
    var listenLimitResetsAt: String?
    /// Deadline of the anonymous listening budget (issue #865). The server
    /// meters the budget from go-live (its `recordJoin` no-ops until a
    /// `ShowSession` opens), so this is anchored to the first moment the room
    /// is on air — `go-live + anonymousSecondsLeft` — not to when we
    /// connected. Carried across reconnects like `listenLimitAt`. Nil for a
    /// signed-in listener (no anonymous budget) and while the show is off air.
    var anonBudgetAt: Date?
    /// Set once the server told us we were removed as a co-host.
    /// Overrides the (possibly stale) show's co-host list so the "you are a
    /// host" UI clears without a refetch.
    var removedAsCoHost: Bool = false

    var isHost: Bool { join.role == "host" }
    var onStage: Bool { join.onStage }
    var listening: Int { members.filter { !$0.onStage }.count + anonymousListeners }
    var raisedHands: [RoomMember] { members.filter { !$0.onStage && $0.handRaised } }
    var stageCap: StageCap? {
        guard let limit = join.maxStageSize else { return nil }
        let occupancy = members.filter(\.onStage).count + invited.count
        guard occupancy >= limit else { return nil }
        return StageCap(limit: limit, isFreeHost: join.hostPlan == "free")
    }
    /// No one else is left on stage in a show the LiveKit webhook would act
    /// on if we left — live, or off air (whether or not it ever aired): only
    /// a still-`scheduled` show is excluded, since the webhook never ends or
    /// deletes one before its start time. Mirrors the
    /// web's own `lastOnStage` (`SpaceRoom.tsx`), which likewise drops the
    /// on-air gate and keeps only the `scheduled` one.
    var lastOnStage: Bool { !scheduled && onStage && members.filter { $0.onStage }.count <= 1 }

    /// Whether leaving now deletes `show` instead of leaving it open to come
    /// back to: it has never gone on air (no session yet, and not
    /// `scheduled`, mirroring the LiveKit webhook's own delete condition) and
    /// no one else is left on stage — the webhook's own `stageIsEmpty`, not an
    /// empty room: a listener or
    /// anonymous listener still present doesn't keep a never-aired show
    /// alive. Takes precedence over `lastOnStage`, which only applies to a
    /// show that is currently live.
    func deletesShowOnLeave(for show: Show?) -> Bool {
        guard isHost, !onAir, let show else { return false }
        return show.sessionCount == 0
            && show.status != "scheduled"
            && members.filter(\.onStage).count <= 1
    }
}

enum RoomState {
    case idle
    case joining
    case connected(ConnectedRoom)
    case failed(String)
    /// Access to this show was revoked mid-session: a 404 from an
    /// access-gated endpoint (reactions, stage, remind, follow). Unlike
    /// `.failed` there is nothing to retry — the user is blocked or no longer
    /// invited, so the screen surfaces a terminal no-access state.
    case noAccess(String)

    var connected: ConnectedRoom? {
        if case .connected(let c) = self { return c }
        return nil
    }

    var isJoining: Bool {
        if case .joining = self { return true }
        return false
    }
}

/// The two faces of the show screen (issue #967): the room, or an ended
/// show's recording list.
enum ShowScreen: Equatable {
    case room
    case ended
}

/// Everything the show screen knows: the show itself, the LiveKit room,
/// who is in it, reactions in flight, and the host's controls.
@MainActor
final class ShowModel: ObservableObject {
    let showId: String
    private let env: AppEnvironment

    @Published var show: Show?
    @Published var loadError: String?
    @Published var signedIn = false
    @Published var me: Me?
    @Published var room: RoomState = .idle
    @Published var profiles: [String: UserSummary] = [:]
    @Published var floating: [FloatingEmoji] = []
    @Published var reminded = false
    @Published var remindBusy = false
    @Published var hostFollowing = false
    @Published var hostFollowBusy = false
    @Published var showFollowing = false
    @Published var showFollowBusy = false
    @Published var moodBusy = false
    @Published var musicStageBusy = false
    @Published var claiming = false
    @Published var confirmLeave = false
    /// Top centre of each member's avatar in the show coordinate space, kept fresh by the tiles.
    var avatarCentres: [String: CGPoint] = [:]

    private var lkRoom: Room!
    private var delegate: RoomEvents!
    /// The last speaker set reported to the server (issue #1060), so an
    /// unchanged set is not re-reported on every member refresh.
    private var lastReportedSpeakers: [String]?
    private var autoJoined = false
    /// Set when the anonymous listening budget (issue #865) runs out and the
    /// listener is cut off: the next sign-in re-joins this show so they land
    /// back in the audience instead of a dead end. Cleared once that re-join
    /// fires; a fresh visit to the show starts with a fresh model, so a stale
    /// flag never leaks across visits.
    private var pendingRejoinAfterSignIn = false
    private var reconnecting = false
    private var pollTask: Task<Void, Never>?
    private var interruptionObserver: NSObjectProtocol?
    private var routeChangeObserver: NSObjectProtocol?

    init(env: AppEnvironment, showId: String) {
        self.env = env
        self.showId = showId
        delegate = RoomEvents(model: self)
        lkRoom = Room(delegate: delegate)
        observeAudioSession()
    }

    deinit {
        if let interruptionObserver { NotificationCenter.default.removeObserver(interruptionObserver) }
        if let routeChangeObserver { NotificationCenter.default.removeObserver(routeChangeObserver) }
    }

    var isHost: Bool { room.connected?.isHost ?? false }
    var isHostOfShow: Bool {
        // Once the server tells us we were removed as a co-host we are no
        // longer a host, even though a stale fetch may still list us.
        if room.connected?.removedAsCoHost == true { return false }
        return ShowModel.isHostOfShow(
            hosting: isHost,
            showHostDid: show?.host.did,
            myDid: me?.did,
            coHostDids: show?.coHosts.map { $0.did } ?? []
        )
    }

    /// Whether a person hosts this show: hosting in the room right
    /// now, the show's owner, or an accepted co-host. Mirrors the web's
    /// isShowHost (owner OR an accepted ShowHost row) plus the live-room check.
    /// Pure, so it is `nonisolated` and can be unit-tested without a room, a
    /// network, or hopping to the main actor.
    nonisolated static func isHostOfShow(
        hosting: Bool,
        showHostDid: String?,
        myDid: String?,
        coHostDids: [String]
    ) -> Bool {
        if hosting { return true }
        guard let myDid else { return false }
        if let showHostDid, showHostDid == myDid { return true }
        return coHostDids.contains(myDid)
    }

    /// Which face of the show screen a status maps to. An ended or expired
    /// show is a page about what already aired — its past recordings, with no
    /// join, listen or studio control for anyone (issue #967) — rather than a
    /// room to enter. Every other status (scheduled, active, live) is the room.
    /// Pure, so it is `nonisolated` and can be unit-tested without a room or a
    /// network.
    nonisolated static func screen(forStatus status: String) -> ShowScreen {
        status == "ended" || status == "expired" ? .ended : .room
    }

    /// Whether a `cohost_removed` data message is worth acting on at all.
    /// It must come from the server (a nil sender), name us, and we must
    /// currently be a host — the show's owner, an accepted co-host in the
    /// roster, or hosting in the room. A stage speaker or a plain listener was
    /// never a co-host, so a forged packet naming them (a departed
    /// participant's in-flight message also resolves to a nil sender) must not
    /// knock them out of their seat. Pure, so it is `nonisolated` and
    /// unit-testable.
    nonisolated static func shouldVerifyCohostRemoval(
        senderIsServer: Bool,
        signalIdentity: String?,
        joinIdentity: String,
        isHost: Bool
    ) -> Bool {
        guard senderIsServer, isHost else { return false }
        return signalIdentity == joinIdentity
    }

    /// The role a person drops to once a confirmed `cohost_removed` clears
    /// their host state. They keep the stage (and its mute/step-down
    /// controls) as a `speaker` while they still hold a seat, and are
    /// demoted to `audience` only once the seat is gone too. Pure, so it is
    /// `nonisolated` and unit-testable.
    nonisolated static func roleAfterCohostRemoval(stillHoldsSeat: Bool) -> String {
        stillHoldsSeat ? "speaker" : "audience"
    }

    func load(autoJoin: Bool) async {
        signedIn = env.session.hasSession
        async let profile: Me? = env.session.hasSession ? (try? await env.api.me()) : nil
        do {
            let loaded = try await env.api.show(id: showId)
            show = loaded
            reminded = loaded.reminded
            hostFollowing = loaded.hostSubscribed
            showFollowing = loaded.showFollowed
            loadError = nil
        } catch {
            if show == nil { loadError = error.localizedDescription }
        }
        me = await profile
        // An ended or expired show has no room to join (issue #967): its
        // screen is the recording list, for everyone.
        if autoJoin, !autoJoined, let show, case .idle = room,
           ShowModel.screen(forStatus: show.status) == .room {
            autoJoined = true
            joinShow()
        }
        // The anonymous budget ran out and cut us off (issue #865): the first
        // sign-in after that drops the listener straight back into the
        // audience, mirroring the web's sign-in-and-return-to-the-show.
        if pendingRejoinAfterSignIn, env.session.hasSession {
            pendingRejoinAfterSignIn = false
            joinShow()
        }
    }

    // MARK: Room lifecycle

    private func connectOptions(for join: JoinResponse) -> ConnectOptions {
        // Relay credentials from the join response replace the SFU's own ICE
        // list so devices off the homelab LAN can reach the room through
        // Cloudflare TURN.
        let servers = join.iceServers.map { IceServer(urls: $0.urls, username: $0.username, credential: $0.credential) }
        return ConnectOptions(iceServers: servers)
    }

    private func micPermission() async -> Bool {
        switch AVAudioApplication.shared.recordPermission {
        case .granted: return true
        case .denied: return false
        default: return await AVAudioApplication.requestRecordPermission()
        }
    }

    private func connect(with join: JoinResponse, enableMic: Bool) async throws {
        try await lkRoom.connect(url: join.wsUrl, token: join.token, connectOptions: connectOptions(for: join))
        // Hold the session open for the duration of the show:
        // the LiveKit SDK configures the shared AVAudioSession on connect,
        // this just keeps it active rather than creating one.
        try? AVAudioSession.sharedInstance().setActive(true)
        var micOn = false
        // A host who last left their mic off (saved preference)
        // stays muted here too: no permission prompt either, since nothing is
        // about to auto-enable.
        if enableMic, MicPreference.enabled, await micPermission() {
            do {
                try await lkRoom.localParticipant.setMicrophone(enabled: true)
                micOn = true
            } catch {
                Diagnostics.event("mic_failed", error.localizedDescription)
            }
        }
        let previous = room.connected
        // The show is on air if it was when we last looked, or (first connect)
        // the show says it is live now. The anon-budget anchor below keys off
        // this: the budget is metered from go-live, not from when we connect.
        let onAirNow = previous?.onAir ?? (show?.isLive ?? false)
        room = .connected(ConnectedRoom(
            join: join,
            micOn: micOn,
            onAir: onAirNow,
            scheduled: previous?.scheduled ?? (show?.status == "scheduled"),
            endsAt: parseISODate(join.endsAt) ?? previous?.endsAt,
            maxShowMinutes: join.maxShowMinutes ?? previous?.maxShowMinutes,
            limitReachedMinutes: previous?.limitReachedMinutes,
            listenLimitAt: previous?.listenLimitAt ?? join.listenSecondsLeft.map { Date().addingTimeInterval(TimeInterval($0)) },
            listenLimitResetsAt: join.listenLimitResetsAt,
            anonBudgetAt: previous?.anonBudgetAt
                ?? (onAirNow ? join.anonymousSecondsLeft.map { Date().addingTimeInterval(TimeInterval($0)) } : nil)
        ))
        syncHostingShow()
        refreshMembers()
        startPolling()
        registerLiveActivityBridge()
        if let current = room.connected {
            LiveActivityController.shared.start(showId: showId, content: liveActivityContent(current))
            NowPlayingController.shared.start(info: nowPlayingInfo(current)) { [weak self] in self?.toggleNowPlaying() }
        }
    }

    func joinShow() {
        room = .joining
        Task {
            do {
                let join = try await env.api.join(showId: showId)
                try await connect(with: join, enableMic: join.onStage)
            } catch {
                room = .failed(error.localizedDescription)
                Diagnostics.event("room_failed", error.localizedDescription)
            }
        }
    }

    func leave() {
        pollTask?.cancel()
        pollTask = nil
        lastReportedSpeakers = nil
        let r = lkRoom!
        Task {
            await r.disconnect()
            // Only after LiveKit's own teardown has actually run, matching
            // handleDisconnect()'s ordering.
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
        room = .idle
        clearHostingShowIfMine()
        Diagnostics.clearRoom()
        LiveActivityController.shared.end()
        NowPlayingController.shared.end()
    }

    /// Our access to this show was revoked (a 404 from an access-gated
    /// endpoint). Tear the session down and surface the no-access
    /// state instead of treating it as a transient, retryable error. Idempotent.
    ///
    /// Only a *connected* session can be revoked mid-session, so a 404 while
    /// idle (e.g. a blocked viewer tapping Notify/Follow before ever joining)
    /// is ignored rather than flipping the idle panel to a terminal no-access
    /// state with no way back — mirroring Android's `currentShowId ?: return`.
    func accessRevoked() {
        guard room.connected != nil else { return }
        if case .noAccess = room { return }
        pollTask?.cancel()
        pollTask = nil
        lastReportedSpeakers = nil
        let r = lkRoom!
        Task { await r.disconnect() }
        room = .noAccess(String(localized: "You no longer have access to this show."))
        clearHostingShowIfMine()
        Diagnostics.clearRoom()
        LiveActivityController.shared.end()
        NowPlayingController.shared.end()
        Diagnostics.event("access_revoked", "404 from an access-gated endpoint")
    }

    /// Whether the server now refuses us access to this show (a 404 from an
    /// access-gated endpoint). A network failure or any other
    /// error is not treated as a revocation — that is a normal disconnect.
    private func accessRevokedOnServer(_ showId: String) async -> Bool {
        do {
            _ = try await env.api.stageStatus(showId: showId)
            return false
        } catch let error as APIError {
            return error.status == 404
        } catch {
            return false
        }
    }

    func toggleMic() {
        guard let current = room.connected else { return }
        Task {
            if !current.micOn, !(await micPermission()) {
                update { $0.notice = String(localized: "Microphone access is off for Rabble in Settings.") }
                return
            }
            let next = !current.micOn
            do {
                try await lkRoom.localParticipant.setMicrophone(enabled: next)
                update { $0.micOn = next }
                MicPreference.enabled = next
            } catch {
                update { $0.notice = error.localizedDescription }
            }
        }
    }

    /// Listener only: mute or unmute what we hear from the room locally, for
    /// the lock screen's play/pause pair. Remote audio stays
    /// subscribed, just disabled, so toggling back is instant.
    func toggleListenerAudio() {
        guard let current = room.connected, !current.onStage else { return }
        let next = !current.listenerMuted
        update { $0.listenerMuted = next }
        applyListenerAudioState(next)
    }

    private func applyListenerAudioState(_ muted: Bool) {
        let publications = lkRoom.remoteParticipants.values.flatMap { $0.audioTracks.compactMap { $0 as? RemoteTrackPublication } }
        // One Task applying every publication in order, rather than one per
        // publication: keeps two calls (a toggle racing a new subscription)
        // from landing out of order.
        Task {
            for publication in publications {
                try? await publication.set(enabled: !muted)
            }
        }
    }

    /// A remote audio track that subscribes after the listener already muted
    /// the room locally starts enabled; bring just that one in line, rather
    /// than re-touching every track on every member-list refresh.
    fileprivate func applyListenerMuteState(to publication: RemoteTrackPublication) {
        guard publication.kind == .audio, let current = room.connected, !current.onStage, current.listenerMuted else { return }
        Task { try? await publication.set(enabled: false) }
    }

    /// Lock screen / Control Center play-pause pair: there is no
    /// "pause" for a live room, so this maps to the mic while on stage, local
    /// playback otherwise.
    private func toggleNowPlaying() {
        guard let current = room.connected else { return }
        if current.onStage { toggleMic() } else { toggleListenerAudio() }
    }

    /// Listener only: raise or lower a hand. Carried as a LiveKit participant
    /// attribute so the host (and late joiners) see it without a server round trip.
    func toggleHand() {
        guard let current = room.connected, !current.join.anonymous, !current.onStage else { return }
        let next = !current.handRaised
        Task {
            do {
                try await lkRoom.localParticipant.set(attributes: ["hand": next ? "1" : ""])
                update { $0.handRaised = next }
                refreshMembers()
            } catch {
                update { $0.notice = error.localizedDescription }
            }
        }
    }

    /// Host only: ask a listener onto the stage.
    func invite(_ identity: String) {
        guard let current = room.connected, current.isHost, !current.invited.contains(identity) else { return }
        update { $0.invited.insert(identity) }
        Task {
            do {
                try await env.api.invite(showId: showId, identity: identity)
            } catch {
                update { $0.invited.remove(identity); $0.notice = error.localizedDescription }
            }
        }
    }

    /// Host only: block a listener. `scope` is `"show"` (this
    /// show only) or `"network"` (also block them on Bluesky / all AT apps).
    /// The server kicks the listener from the room, so they fall out of the
    /// member list on their own once the block lands — no local bookkeeping.
    func block(_ identity: String, scope: String) {
        guard let current = room.connected, current.isHost else { return }
        Task {
            do {
                try await env.api.block(showId: showId, identity: identity, scope: scope)
            } catch {
                update { $0.notice = error.localizedDescription }
            }
        }
    }

    /// `leave`: step down from the stage, reconnecting with an audience
    /// token. `accept`/`decline`: answer a pending stage invite; accept
    /// reconnects on stage, muted, the same as `leave` reconnects off it.
    func stage(_ action: String) {
        guard let current = room.connected else { return }
        update { $0.stageBusy = true; $0.notice = nil }
        Task {
            do {
                let result = try await env.api.stageAction(showId: showId, action: action)
                if let token = result.token, let wsUrl = result.wsUrl {
                    let role = result.role ?? "audience"
                    let goingOnStage = role != "audience"
                    // Accepting an invite joins muted; mic permission is asked for
                    // only at the moment the speaker chooses to unmute.
                    let autoEnableMic = goingOnStage && action != "accept"
                    var join = current.join
                    join.token = token
                    join.wsUrl = wsUrl
                    join.role = role
                    reconnecting = true
                    await lkRoom.disconnect()
                    try await connect(with: join, enableMic: autoEnableMic)
                    reconnecting = false
                    update {
                        $0.stageBusy = false
                        $0.notice = goingOnStage ? String(localized: "You're on stage.") : nil
                    }
                } else {
                    // decline: no token comes back; the invite is resolved either way.
                    update { $0.stageBusy = false; $0.invitePending = false }
                }
            } catch let error as APIError where error.status == 404 {
                // Our access was revoked; other errors are transient.
                accessRevoked()
            } catch {
                reconnecting = false
                update { $0.stageBusy = false; $0.invitePending = false; $0.notice = error.localizedDescription }
            }
        }
    }

    /// Host only. Flips the show on or off air; the server opens or closes
    /// the audience's audio. `reason` is `"duration_limit"` when this end is
    /// the room's own countdown (`endShowForDurationLimit`)
    /// reaching zero, never a normal manual end.
    func setOnAir(_ onAir: Bool, reason: String? = nil) {
        guard room.connected != nil else { return }
        update { $0.stageBusy = true; $0.notice = nil }
        Task {
            do {
                let result = try await env.api.setOnAir(showId: showId, onAir: onAir, reason: reason)
                show = result.space
                let nowLive = result.space.isLive
                update {
                    $0.onAir = nowLive
                    $0.scheduled = $0.scheduled && !nowLive
                    $0.stageBusy = false
                    $0.notice = nowLive
                        ? String(localized: "You're on air. Listeners can hear the stage now.")
                        : String(localized: "Off air. The recording has stopped.")
                    $0.endsAt = nowLive ? parseISODate(result.endsAt) : $0.endsAt
                    $0.maxShowMinutes = nowLive ? result.maxShowMinutes : $0.maxShowMinutes
                    $0.limitReachedMinutes = nextLimitReachedMinutes(current: $0.limitReachedMinutes, maxShowMinutes: $0.maxShowMinutes, nextOnAir: nowLive, reason: reason)
                }
            } catch {
                update { $0.stageBusy = false; $0.notice = error.localizedDescription }
            }
        }
    }

    /// Host only, while on air: the room's own countdown
    /// just reached zero — end the show the same way the end-show control
    /// does, but tagged so everyone sees why.
    func endShowForDurationLimit() {
        setOnAir(false, reason: "duration_limit")
    }

    /// Audience only: the room's own countdown just
    /// reached zero — disconnect and show the same refusal a join would,
    /// with the reset time appended. Mirrors the web's
    /// handleListenLimitReached (SpaceRoom.tsx) leaving the room, then
    /// SpacePageClient.tsx's post-disconnect notice.
    func disconnectForListenLimit() {
        guard room.connected != nil else { return }
        let resetsAt = room.connected?.listenLimitResetsAt
        leave()
        room = .failed(resetsAt.map { String(localized: "You've used your listening time this week. Resets \(formatWhen($0)).") }
            ?? String(localized: "You've used your listening time this week."))
    }

    /// Audience only: the anonymous listening budget (issue #865) just ran
    /// out. Disconnect — the server refuses the join and drops the token the
    /// same way — then hold the listener at a sign-in prompt. The next
    /// sign-in re-joins them into this same show's audience (see `load`).
    func disconnectForAnonBudget() {
        guard room.connected != nil else { return }
        leave()
        pendingRejoinAfterSignIn = true
        room = .failed(String(localized: "Your five minutes of anonymous listening is up. Sign in to keep listening."))
    }

    func setMusicMood(_ mood: String?) {
        if moodBusy { return }
        moodBusy = true
        Task {
            do {
                show = try await env.api.setMusicMood(showId: showId, mood: mood)
            } catch {
                Diagnostics.event("music_mood_failed", error.localizedDescription)
            }
            moodBusy = false
        }
    }

    /// Host only: move music on/off the stage while live, without changing the mood.
    func setMusicOnStage(_ onStage: Bool) {
        if musicStageBusy { return }
        musicStageBusy = true
        Task {
            do {
                show = try await env.api.setMusicOnStage(showId: showId, onStage: onStage)
            } catch {
                Diagnostics.event("music_stage_failed", error.localizedDescription)
            }
            musicStageBusy = false
        }
    }

    /// The stage tile's "Remove from stage" action always asks for mood =
    /// nil; while live that must not erase the mood (so inviting it back can
    /// restore the exact mood automatically), only move it to the audience.
    /// Mirrors SpaceRoom.tsx's handleMusicMoodChange.
    func pickMusicMood(_ mood: String?) {
        if mood == nil, room.connected?.onAir == true, show?.musicOnStage == true {
            setMusicOnStage(false)
        } else {
            setMusicMood(mood)
        }
    }

    func toggleRemind() {
        if remindBusy { return }
        remindBusy = true
        let next = !reminded
        Task {
            do {
                reminded = try await env.api.remind(showId: showId, on: next)
                if reminded {
                    if !(await Reminders.canPost()) { _ = await Reminders.requestPermission() }
                    Reminders.schedule()
                }
            } catch let error as APIError where error.status == 404 {
                // Our access was revoked; other errors are transient.
                accessRevoked()
            } catch {
                Diagnostics.event("remind_failed", error.localizedDescription)
            }
            remindBusy = false
        }
    }

    /// "Follow this host" for every show they go live on, not just this one.
    func toggleHostFollow() {
        if hostFollowBusy { return }
        guard let hostDid = show?.host.did else { return }
        hostFollowBusy = true
        let next = !hostFollowing
        Task {
            do {
                hostFollowing = try await env.api.followHost(hostDid: hostDid, on: next)
                if hostFollowing {
                    if !(await Reminders.canPost()) { _ = await Reminders.requestPermission() }
                    Reminders.schedule()
                }
            } catch {
                Diagnostics.event("host_follow_failed", error.localizedDescription)
            }
            hostFollowBusy = false
        }
    }

    /// "Follow this show": notified only when this exact named show goes live.
    func toggleShowFollow() {
        if showFollowBusy { return }
        showFollowBusy = true
        let next = !showFollowing
        Task {
            do {
                showFollowing = try await env.api.followShow(showId: showId, on: next)
                if showFollowing {
                    if !(await Reminders.canPost()) { _ = await Reminders.requestPermission() }
                    Reminders.schedule()
                }
            } catch let error as APIError where error.status == 404 {
                // Our access was revoked; other errors are transient.
                accessRevoked()
            } catch {
                Diagnostics.event("show_follow_failed", error.localizedDescription)
            }
            showFollowBusy = false
        }
    }

    /// Become the host of a hostless placeholder show: posts
    /// the `claim` stage action, then re-runs the normal join flow, which
    /// now resolves the caller as the host (mirrors SpacePageClient.tsx's
    /// handleClaim).
    func claimHost() {
        if claiming { return }
        claiming = true
        Task {
            do {
                _ = try await env.api.stageAction(showId: showId, action: "claim")
                // We are the new host: refresh before joining, so our own
                // room doesn't open still showing the stale hostless
                // placeholder until a reload.
                if let refreshed = try? await env.api.show(id: showId) { show = refreshed }
                joinShow()
            } catch {
                Diagnostics.event("claim_host_failed", error.localizedDescription)
            }
            claiming = false
        }
    }

    func react(_ emoji: String) {
        guard let current = room.connected else { return }
        spawnReaction(emoji, from: current.join.identity)
        Task {
            do {
                try await env.api.react(showId: showId, emoji: emoji)
            } catch let error as APIError where error.status == 404 {
                // Our access was revoked; other errors are transient.
                accessRevoked()
            } catch {
                // A transient error: ignore, as before.
            }
        }
    }

    // MARK: Internals

    private func update(_ change: (inout ConnectedRoom) -> Void) {
        guard var current = room.connected else { return }
        change(&current)
        room = .connected(current)
        syncHostingShow()
        Diagnostics.setRoom(
            showId: showId, role: current.join.role, connected: true, onAir: current.onAir, micOn: current.micOn,
            members: current.members.count, anonymousListeners: current.anonymousListeners,
            invitePending: current.invitePending
        )
        LiveActivityController.shared.update(content: liveActivityContent(current))
        NowPlayingController.shared.update(nowPlayingInfo(current))
    }

    /// Keeps `env.hostingShow` current with whether this model is connected
    /// as host, so another show's `Navigator.goToShow` can ask before
    /// swapping this one out from under it. The `leave` closure
    /// is what `confirmShowSwitch` actually disconnects: a pushed show
    /// doesn't fire this model's own `onDisappear` (it stays in the
    /// NavigationStack, just no longer on top), so without it confirming
    /// "Join" would leave both rooms connected instead of swapping.
    private func syncHostingShow() {
        // Track the active room (host or listener) so a server switch can
        // tear it down. Overwritten by the next room; a stale
        // pointer is harmless because `leave()` is a no-op on an idle room.
        env.activeRoom = (showId, { [weak self] in self?.leave() })
        guard let connected = room.connected, connected.isHost else {
            clearHostingShowIfMine()
            return
        }
        env.hostingShow = (showId, show?.title ?? "", connected.lastOnStage, { [weak self] in self?.leave() })
    }

    private func clearHostingShowIfMine() {
        if env.hostingShow?.id == showId { env.hostingShow = nil }
    }

    /// The Lock Screen / Dynamic Island's view of the room: the
    /// speaker is whoever is on stage and talking, falling back to the host,
    /// then to whoever else is on stage.
    private func liveActivityContent(_ current: ConnectedRoom) -> RabbleActivityAttributes.ContentState {
        let onStageMembers = current.members.filter { $0.onStage }
        let speaker = onStageMembers.first { $0.speaking } ?? onStageMembers.first { $0.isHost } ?? onStageMembers.first
        return RabbleActivityAttributes.ContentState(
            title: show?.title ?? "",
            speakerName: speaker?.name ?? show?.host.label ?? String(localized: "Rabble"),
            speakerAvatarURL: speaker?.avatarUrl ?? show?.host.avatarUrl,
            onAir: current.onAir,
            listening: current.listening,
            onStage: current.onStage,
            micOn: current.micOn
        )
    }

    /// The lock screen / Control Center Now Playing info: same
    /// speaker resolution as the Live Activity, with the mute state the
    /// play/pause pair reflects and toggles.
    private func nowPlayingInfo(_ current: ConnectedRoom) -> NowPlayingController.Info {
        let onStageMembers = current.members.filter { $0.onStage }
        let speaker = onStageMembers.first { $0.speaking } ?? onStageMembers.first { $0.isHost } ?? onStageMembers.first
        return NowPlayingController.Info(
            title: show?.title ?? "",
            speakerName: speaker?.name ?? show?.host.label ?? String(localized: "Rabble"),
            muted: current.onStage ? !current.micOn : current.listenerMuted
        )
    }

    /// Lets the Live Activity's App Intents (running in this process) reach
    /// this room's controls once it is the one connected.
    private func registerLiveActivityBridge() {
        LiveActivityBridge.shared.toggleMic = { [weak self] sid in
            guard let self, self.showId == sid else { return }
            self.toggleMic()
        }
        LiveActivityBridge.shared.leave = { [weak self] sid in
            guard let self, self.showId == sid else { return }
            self.leave()
        }
    }

    /// Float a reaction chip up from the sender's avatar (or the bottom bar) for a few seconds.
    func spawnReaction(_ emoji: String, from identity: String) {
        let id = DispatchTime.now().uptimeNanoseconds
        floating.append(FloatingEmoji(
            id: id, emoji: emoji, origin: avatarCentres[identity],
            jitter: CGFloat(Int((id / 7) % 61)) - 30
        ))
        Task {
            try? await Task.sleep(for: .seconds(reactionFloatSeconds + 0.1))
            floating.removeAll { $0.id == id }
        }
    }

    /// Rebuild the member list from the LiveKit room plus the profile cache.
    func refreshMembers() {
        guard let current = room.connected else { return }
        let hostDid = show?.host.did
        let local = lkRoom.localParticipant
        let everyone: [Participant] = [local] + Array(lkRoom.remoteParticipants.values)
        var anonymous = 0
        var members: [RoomMember] = []
        var speakingDids: [String] = []
        for p in everyone {
            guard let id = p.identity?.stringValue else { continue }
            if id.hasPrefix("anon:") {
                anonymous += 1
                continue
            }
            let isLocal = p === local
            if isLocal, current.join.anonymous { continue }
            if p.isSpeaking, id.hasPrefix("did:") { speakingDids.append(id) }
            let profile = profiles[id]
            let name = profile?.label
                ?? (isLocal ? current.join.label : (p.name?.isEmpty == false ? p.name : nil))
                ?? String(localized: "Listener")
            let canPublish = isLocal ? (p.permissions.canPublish || current.join.onStage) : p.permissions.canPublish
            members.append(RoomMember(
                identity: id,
                name: name,
                avatarUrl: profile?.avatarUrl ?? (isLocal ? current.join.avatarUrl : nil),
                isHost: id == hostDid,
                onStage: canPublish,
                speaking: p.isSpeaking,
                micOn: p.isMicrophoneEnabled(),
                isLocal: isLocal,
                handRaised: !canPublish && p.attributes["hand"] == "1",
                planBadge: profile?.planBadge ?? (isLocal ? current.join.planBadge : nil)
            ))
        }
        reportActiveSpeakers(speakingDids)
        members.sort { a, b in
            if a.isHost != b.isHost { return a.isHost }
            if a.onStage != b.onStage { return a.onStage }
            return a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending
        }
        let remoteAudio = lkRoom.remoteParticipants.values.contains { !$0.audioTracks.isEmpty }
        let localHand = !current.onStage && local.attributes["hand"] == "1"
        update {
            $0.members = members
            $0.anonymousListeners = anonymous
            $0.remoteAudio = remoteAudio
            $0.handRaised = localHand
        }
        // Resolve any identities we have not seen yet.
        let missing = members.map(\.identity).filter { profiles[$0] == nil }
        if !missing.isEmpty {
            Task {
                guard let found = try? await env.api.users(identities: missing) else { return }
                for u in found { profiles[u.did] = u }
                // Mark the rest so we do not refetch them every event.
                for id in missing where profiles[id] == nil { profiles[id] = UserSummary(did: id) }
                refreshMembers()
            }
        }
    }

    /// Report the set of signed-in participants currently speaking whenever
    /// it changes (issue #1060), so the server's speaker timeline can align
    /// the transcript. Best-effort: a failed report (offline, show just
    /// ended, ...) is swallowed, mirroring the web reporter.
    private func reportActiveSpeakers(_ speakers: [String]) {
        let sorted = speakers.sorted()
        guard lastReportedSpeakers != sorted else { return }
        lastReportedSpeakers = sorted
        Task { [showId] in
            try? await env.api.reportActiveSpeakers(showId: showId, speakers: sorted)
        }
    }

    /// Poll the stage status while connected: on-air changes and a pending
    /// stage invite missed on the data channel (a reload right after the
    /// host invites, a dropped connection) reach listeners this way too.
    private func startPolling() {
        pollTask?.cancel()
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, let current = self.room.connected else { return }
                if !current.join.anonymous {
                    do {
                        let status = try await self.env.api.stageStatus(showId: self.showId)
                        self.update { $0.onAir = status.onAir; $0.scheduled = $0.scheduled && !status.onAir; $0.invitePending = status.pendingInviteFrom != nil }
                    } catch let error as APIError where error.status == 404 {
                        // Our access was revoked: stop polling and
                        // surface the no-access state.
                        self.accessRevoked()
                        return
                    } catch {
                        // A transient error: ignore, as before.
                    }
                }
                try? await Task.sleep(for: .seconds(stagePollSeconds))
            }
        }
    }

    fileprivate func handleData(_ data: Data, from sender: RemoteParticipant?) {
        guard let current = room.connected,
              let msg = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = msg["type"] as? String else { return }
        switch type {
        case "on_air_changed":
            let nextOnAir = msg["onAir"] as? Bool ?? current.onAir
            let reason = msg["reason"] as? String
            update {
                $0.onAir = nextOnAir
                $0.scheduled = $0.scheduled && !nextOnAir
                $0.limitReachedMinutes = nextLimitReachedMinutes(current: $0.limitReachedMinutes, maxShowMinutes: $0.maxShowMinutes, nextOnAir: nextOnAir, reason: reason)
                // The server starts metering the anonymous budget when the show
                // goes on air, so anchor its deadline the first time that
                // happens (a pre-show joiner's clock must not run during the hold).
                if nextOnAir, $0.anonBudgetAt == nil, let secs = $0.join.anonymousSecondsLeft {
                    $0.anonBudgetAt = Date().addingTimeInterval(TimeInterval(secs))
                }
            }
        case "space_updated":
            guard var s = show else { return }
            if let title = msg["title"] as? String { s.title = title }
            if msg.keys.contains("description") { s.description = msg["description"] as? String }
            if let tags = msg["tags"] as? [String] { s.tags = tags }
            if msg.keys.contains("musicMood") { s.musicMood = msg["musicMood"] as? String }
            if let musicOnStage = msg["musicOnStage"] as? Bool { s.musicOnStage = musicOnStage }
            if let saveToPds = msg["saveToPds"] as? Bool { s.saveToPds = saveToPds }
            show = s
        case "stage_removed":
            if msg["identity"] as? String == current.join.identity {
                update { $0.notice = String(localized: "The host moved you back to the audience.") }
            }
        case "stage_invite":
            if msg["identity"] as? String == current.join.identity {
                update { $0.invitePending = true }
            }
        case "stage_role_changed", "stage_invite_declined":
            if let identity = msg["identity"] as? String {
                update {
                    $0.invited.remove(identity)
                    if identity == current.join.identity { $0.invitePending = false }
                }
            }
        case "host_changed":
            // Someone else claimed a hostless show while we were
            // already in the room: redraw the host card and note it, instead
            // of requiring a reload. Unlike every other message
            // here (cosmetic: a renamed title, a floated reaction), this one
            // feeds a DID a Follow button acts on — require it came from the
            // server's own broadcastRoomData, not a participant: both host
            // and speaker hold canPublishData, so a speaker could otherwise
            // forge this message to repaint the host card as themselves.
            guard sender == nil,
                  var s = show, let hostDict = msg["host"] as? [String: Any],
                  let did = hostDict["did"] as? String, let handle = hostDict["handle"] as? String else { return }
            let newHost = PublicHost(
                did: did,
                handle: handle,
                displayName: hostDict["displayName"] as? String,
                avatarUrl: hostDict["avatarUrl"] as? String,
                isSystem: hostDict["isSystem"] as? Bool ?? false
            )
            s.host = newHost
            show = s
            update { $0.notice = String(localized: "\(newHost.label) is now hosting this show.") }
        case "cohost_removed":
            // We were removed as a co-host (or left). A nil sender is not proof
            // this came from the server: a departed participant's in-flight
            // message also resolves to a nil sender, so a stage speaker could
            // otherwise forge it to knock a real host out of the host UI. Only
            // act if we currently hold the host role — the owner, an accepted
            // co-host in the roster, or hosting in the room — and even then
            // only if the server confirms we are no longer a host or co-host.
            guard ShowModel.shouldVerifyCohostRemoval(
                senderIsServer: sender == nil,
                signalIdentity: msg["identity"] as? String,
                joinIdentity: current.join.identity,
                isHost: isHostOfShow
            ) else { return }
            let myIdentity = current.join.identity
            Task { [weak self] in
                guard let self else { return }
                guard let fresh = try? await self.env.api.show(id: self.showId) else { return }
                let stillHost = fresh.host.did == myIdentity
                    || fresh.coHosts.contains { $0.did == myIdentity }
                guard !stillHost else { return }
                // A kept seat (owner-granted, still on the server's stage) means
                // we stay a speaker, not a demoted audience member. Ask the
                // server authoritatively rather than trusting the capped
                // on-stage list in the show payload.
                let stillHoldsSeat = (try? await self.env.api.stageStatus(showId: self.showId))?.onStage ?? false
                self.update {
                    $0.join.role = ShowModel.roleAfterCohostRemoval(stillHoldsSeat: stillHoldsSeat)
                    $0.removedAsCoHost = true
                }
            }
        case "reaction":
            // Our own reaction already floated when we tapped it.
            if let did = msg["did"] as? String, !did.isEmpty, did != current.join.identity {
                spawnReaction(msg["emoji"] as? String ?? "❤️", from: did)
            }
        default:
            break
        }
    }

    fileprivate func handleDisconnect() {
        if reconnecting { return }
        guard room.connected != nil else { return }
        lastReportedSpeakers = nil
        // Tear the session down, then work out whether our access was revoked
        // (a block or an audience change evicted us) or this was a
        // plain disconnect. A 404 on an access-gated endpoint tells us which.
        clearHostingShowIfMine()
        Diagnostics.clearRoom()
        LiveActivityController.shared.end()
        NowPlayingController.shared.end()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        room = .idle
        let sid = showId
        Task { [weak self] in
            guard let self else { return }
            guard await self.accessRevokedOnServer(sid) else { return }
            // Only surface the no-access state if we're still idle: if the
            // user has since re-joined (a fresh .connected), don't stomp it.
            guard case .idle = self.room else { return }
            self.room = .noAccess(String(localized: "You no longer have access to this show."))
            Diagnostics.event("access_revoked", "detected on disconnect")
        }
    }

    // MARK: Audio session

    /// Registered once for the model's lifetime; the handlers below no-op
    /// while no room is connected.
    private func observeAudioSession() {
        let center = NotificationCenter.default
        interruptionObserver = center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            Task { @MainActor in self?.handleAudioInterruption(note) }
        }
        routeChangeObserver = center.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] note in
            Task { @MainActor in self?.handleAudioRouteChange(note) }
        }
    }

    /// A call (or another app) can take the audio session from under the
    /// room; reactivate it once that interruption ends so playback resumes
    /// instead of staying silent.
    private func handleAudioInterruption(_ note: Notification) {
        guard room.connected != nil,
              let info = note.userInfo,
              let typeValue = info[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: typeValue) else { return }
        switch type {
        case .began:
            update { $0.notice = String(localized: "Audio paused — a call or another app took over.") }
        case .ended:
            let optionsValue = info[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
            if AVAudioSession.InterruptionOptions(rawValue: optionsValue).contains(.shouldResume) {
                try? AVAudioSession.sharedInstance().setActive(true)
                update { $0.notice = nil }
            }
        @unknown default:
            break
        }
    }

    /// Unplugging headphones can also leave the session needing a nudge; do
    /// it quietly, there being no real interruption to tell the user about.
    private func handleAudioRouteChange(_ note: Notification) {
        guard room.connected != nil,
              let info = note.userInfo,
              let reasonValue = info[AVAudioSessionRouteChangeReasonKey] as? UInt,
              let reason = AVAudioSession.RouteChangeReason(rawValue: reasonValue),
              reason == .oldDeviceUnavailable else { return }
        try? AVAudioSession.sharedInstance().setActive(true)
    }
}

/// LiveKit's delegate callbacks arrive off the main actor; this forwards
/// them to the model on it.
private final class RoomEvents: RoomDelegate {
    // Set once in init, read only via `[model]` capture below: safe despite
    // RoomDelegate's Sendable requirement flagging the mutable `weak var`.
    private nonisolated(unsafe) weak var model: ShowModel?
    init(model: ShowModel) { self.model = model }

    private func refresh() {
        Task { @MainActor [model] in model?.refreshMembers() }
    }

    func room(_ room: Room, participantDidConnect participant: RemoteParticipant) { refresh() }
    func room(_ room: Room, participantDidDisconnect participant: RemoteParticipant) { refresh() }
    func room(_ room: Room, didUpdateSpeakingParticipants participants: [Participant]) { refresh() }
    func room(_ room: Room, participant: RemoteParticipant, didPublishTrack publication: RemoteTrackPublication) {
        refresh()
        Task { @MainActor [model] in model?.applyListenerMuteState(to: publication) }
    }
    func room(_ room: Room, participant: RemoteParticipant, didUnpublishTrack publication: RemoteTrackPublication) { refresh() }
    func room(_ room: Room, participant: LocalParticipant, didPublishTrack publication: LocalTrackPublication) { refresh() }
    func room(_ room: Room, participant: LocalParticipant, didUnpublishTrack publication: LocalTrackPublication) { refresh() }
    func room(_ room: Room, participant: Participant, trackPublication: TrackPublication, didUpdateIsMuted isMuted: Bool) { refresh() }
    func room(_ room: Room, participant: Participant, didUpdatePermissions permissions: ParticipantPermissions) { refresh() }
    func room(_ room: Room, participant: Participant, didUpdateAttributes attributes: [String: String]) { refresh() }

    func room(_ room: Room, participant: RemoteParticipant?, didReceiveData data: Data, forTopic topic: String, encryptionType: EncryptionType) {
        Task { @MainActor [model] in model?.handleData(data, from: participant) }
    }

    func room(_ room: Room, didUpdateConnectionState connectionState: ConnectionState, from oldConnectionState: ConnectionState) {
        if case .disconnected = connectionState {
            Task { @MainActor [model] in model?.handleDisconnect() }
        }
    }
}
