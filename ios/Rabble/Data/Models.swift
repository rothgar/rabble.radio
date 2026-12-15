import Foundation

// Mirrors of the JSON the rabble.radio API returns. Decoding is lenient on
// purpose: a missing or null field falls back to its default so an older
// client keeps working when the server grows a field.

extension KeyedDecodingContainer {
    func opt<T: Decodable>(_ key: Key, _ fallback: T) -> T {
        (try? decodeIfPresent(T.self, forKey: key)) ?? fallback
    }

    func optional<T: Decodable>(_ key: Key) -> T? {
        try? decodeIfPresent(T.self, forKey: key)
    }
}

/// A paid plan's mark on a person's avatar: `dj` for Plus,
/// `producer` for Pro and for a platform admin. `optional(_:)`'s `try?`
/// already narrows anything else off the wire — an unknown tier, a number,
/// an object — to nil rather than failing the decode, same as the web's
/// `asPlanBadge` guard.
enum PlanBadge: String, Codable, Hashable {
    case dj
    case producer
}

struct PublicHost: Codable, Hashable, Identifiable {
    let did: String
    let handle: String
    var displayName: String?
    var avatarUrl: String?
    /// True for the reserved system account that owns an unclaimed hostless
    /// placeholder show; any signed-in viewer can claim it.
    var isSystem: Bool = false
    /// This person's avatar-ring mark, or nil for Pirate
    /// and for an older server build that doesn't send it yet.
    var planBadge: PlanBadge?
    var id: String { did }

    /// Display name when set, otherwise the handle with an @.
    var label: String {
        if let displayName, !displayName.trimmingCharacters(in: .whitespaces).isEmpty { return displayName }
        return "@\(handle)"
    }

    init(did: String, handle: String, displayName: String? = nil, avatarUrl: String? = nil, isSystem: Bool = false, planBadge: PlanBadge? = nil) {
        self.did = did
        self.handle = handle
        self.displayName = displayName
        self.avatarUrl = avatarUrl
        self.isSystem = isSystem
        self.planBadge = planBadge
    }

    enum CodingKeys: String, CodingKey { case did, handle, displayName, avatarUrl, isSystem, planBadge }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        did = try c.decode(String.self, forKey: .did)
        handle = c.opt(.handle, "")
        displayName = c.optional(.displayName)
        avatarUrl = c.optional(.avatarUrl)
        isSystem = c.opt(.isSystem, false)
        planBadge = c.optional(.planBadge)
    }
}

/// A finished show's recording, playable without joining.
struct Replay: Codable, Hashable {
    let recordingId: String
    /// Server-relative; prefix with the API base URL.
    let audioUrl: String
    var contentType: String = "audio/mp4"
    var startedAt: String = ""
    var endedAt: String?
    var durationSeconds: Int?
    var sizeBytes: Int64?

    enum CodingKeys: String, CodingKey { case recordingId, audioUrl, contentType, startedAt, endedAt, durationSeconds, sizeBytes }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        recordingId = try c.decode(String.self, forKey: .recordingId)
        audioUrl = try c.decode(String.self, forKey: .audioUrl)
        contentType = c.opt(.contentType, "audio/mp4")
        startedAt = c.opt(.startedAt, "")
        endedAt = c.optional(.endedAt)
        durationSeconds = c.optional(.durationSeconds)
        sizeBytes = c.optional(.sizeBytes)
    }
}

/// One row of an ended show's recording list (mirrors the web's
/// PublicRecordingEntry): a replay plus whether it is a published
/// podcast episode.
struct RecordingEntry: Codable, Hashable, Identifiable {
    let recordingId: String
    /// Server-relative; prefix with the API base URL.
    let audioUrl: String
    var contentType: String = "audio/mp4"
    var startedAt: String = ""
    var endedAt: String?
    var durationSeconds: Int?
    var sizeBytes: Int64?
    /// True when this recording is a published podcast episode.
    var published: Bool = false
    var id: String { recordingId }

    enum CodingKeys: String, CodingKey { case recordingId, audioUrl, contentType, startedAt, endedAt, durationSeconds, sizeBytes, published }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        recordingId = try c.decode(String.self, forKey: .recordingId)
        audioUrl = try c.decode(String.self, forKey: .audioUrl)
        contentType = c.opt(.contentType, "audio/mp4")
        startedAt = c.opt(.startedAt, "")
        endedAt = c.optional(.endedAt)
        durationSeconds = c.optional(.durationSeconds)
        sizeBytes = c.optional(.sizeBytes)
        published = c.opt(.published, false)
    }
}

/// One hosted show's recording, from GET /api/me/shows: enough
/// to list and delete it from the Me screen.
struct HostedRecording: Codable, Identifiable, Hashable {
    let id: String
    var status: String = "available"
    var startedAt: String = ""
    var endedAt: String?
    var sizeBytes: Int64?
    /// All-time downloads of this episode; the Me screen sums these per show.
    var downloadCount: Int = 0

    enum CodingKeys: String, CodingKey { case id, status, startedAt, endedAt, sizeBytes, downloadCount }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        status = c.opt(.status, "available")
        startedAt = c.opt(.startedAt, "")
        endedAt = c.optional(.endedAt)
        sizeBytes = c.optional(.sizeBytes)
        downloadCount = c.opt(.downloadCount, 0)
    }
}

/// One episode of the listener's "shows I follow" following feed (GET /api/me).
struct FollowingFeedEpisode: Codable, Hashable, Identifiable {
    let replay: Replay
    var showId: String = ""
    var showTitle: String = ""
    var id: String { replay.recordingId }

    enum CodingKeys: String, CodingKey { case replay, showId, showTitle }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        replay = try c.decode(Replay.self, forKey: .replay)
        showId = c.opt(.showId, "")
        showTitle = c.opt(.showTitle, "")
    }
}

/// One due reminder from GET /api/me/reminders?due=1.
struct DueReminder: Decodable {
    let spaceId: String
    let title: String
    let hostName: String

    enum CodingKeys: String, CodingKey { case spaceId, title, host }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        spaceId = try c.decode(String.self, forKey: .spaceId)
        title = c.opt(.title, "A show")
        let host: PublicHost? = c.optional(.host)
        hostName = host?.label ?? "The host"
    }
}

struct DueRemindersResponse: Decodable { var due: [DueReminder] = [] }

/// One entry of an "invited"-audience show's allowlist (mirrors the web's
/// ShowInviteEntry in src/types/index.ts).
struct Invitee: Codable, Hashable, Identifiable {
    let did: String
    var handle: String?
    var id: String { did }

    init(did: String, handle: String? = nil) {
        self.did = did
        self.handle = handle
    }

    enum CodingKeys: String, CodingKey { case did, handle }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        did = try c.decode(String.self, forKey: .did)
        handle = c.optional(.handle)
    }
}

/// One Bluesky account from the public typeahead endpoint (no auth needed).
struct ActorSuggestion: Identifiable, Hashable {
    let did: String
    let handle: String
    var displayName: String?
    var avatar: String?
    var id: String { did }
}

/// The paid-plan display names the server sends so a host who can't record
/// can be told which plan to upgrade to (GET /api/spaces/[id], host only).
/// The names are the owner's to rename, so they're sent, not hard-coded.
struct HostUpgradePlanNames: Codable, Hashable {
    let plus: String
    let pro: String
}

/// Mirror of PublicSpace in src/types.ts.
struct Show: Codable, Identifiable, Hashable {
    let id: String
    var slug: String = ""
    var title: String
    var description: String?
    var isLive: Bool = false
    var status: String = "active"
    var scheduledAt: String?
    var expiresAt: String?
    var listenerCount: Int = 0
    var speakerCount: Int = 0
    var reactionCount: Int = 0
    /// Lifetime totals rolled up from finished shows.
    var likeCount: Int = 0
    var sessionCount: Int = 0
    var totalListeners: Int = 0
    /// Distinct identities who ever reached speaker/host, cumulative for the life of the show, including the host.
    var hostsCount: Int = 0
    /// Distinct identities other than the host who were ever in the room, cumulative for the life of the show.
    var audienceCount: Int = 0
    /// Running count of share taps (Share on Bluesky or Copy link), cumulative for the life of the show.
    var shareCount: Int = 0
    var tags: [String] = []
    var createdAt: String = ""
    var updatedAt: String = ""
    /// When this show was last live, or nil if it never has been (the host page's "Past shows" sort key, same as the web's PublicSpace).
    var lastLiveAt: String?
    // Not `let`: host_changed replaces it in place when someone
    // claims a hostless placeholder show while we're already in the room.
    var host: PublicHost
    var shareableUrl: String = ""
    var replay: Replay?
    var reminded: Bool = false
    /// Signed-in viewers: the host is someone they follow on Bluesky.
    var hostFollowed: Bool = false
    /// Signed-in viewers: whether they get notified whenever this host goes live, on any show.
    var hostSubscribed: Bool = false
    /// Whether this show has its own title, rather than the host's default.
    var isNamedShow: Bool = false
    /// Signed-in viewers: whether they get notified whenever this exact show goes live.
    var showFollowed: Bool = false
    /// Signed-in viewers: people they follow who are in the room right now.
    var followedInRoom: [PublicHost] = []
    /// Accepted co-hosts; the owner is `host`, not listed here.
    var coHosts: [PublicHost] = []
    /// Pre-show music mood id (see Music), nil for silence.
    var musicMood: String?
    /// Host only: whether music sits on stage or has been moved to "Listening" while live. Ignored off air.
    var musicOnStage: Bool = true
    /// Whether the host opted this show into also saving its recordings to
    /// their own PDS (a public copy). Drives the in-room PDS notice.
    var saveToPds: Bool = false
    /// Who may join: "public" (default) or a
    /// comma-joined, OR'd set of "followers", "following" and "invited"
    /// (see Audience.swift).
    var audience: String = "public"
    /// Host only: the named allowlist for an "invited" show.
    var inviteDids: [Invitee] = []
    /// Host only: the host has a paid plan, so scheduling and restricted
    /// audiences are unlocked (src/lib/paid-features.ts). Only GET
    /// /api/spaces/[id] carries it; other responses decode it as false.
    var hostPaidFeatures: Bool = false
    /// Host only (GET /api/spaces/[id]): whether the host's current plan lets
    /// them record. Nil when the viewer isn't the host (the field is only
    /// sent to the host). Drives the ended-show "upgrade to record" hint.
    var hostCanRecord: Bool?
    /// Host only (GET /api/spaces/[id]): the plan names to upgrade to in
    /// order to record, for the ended-show hint. Nil for non-hosts.
    var hostUpgradePlanNames: HostUpgradePlanNames?
    /// Host only, from GET /api/me/shows: this show's recordings.
    var recordings: [HostedRecording] = []
    /// The show view's recording list (GET /api/spaces/[id]): every
    /// playable recording, newest first, with the published-episode flag.
    /// Decoded from the same `recordings` wire key as `recordings` above,
    /// in the show view's shape; empty on endpoints that don't send it.
    var recordingEntries: [RecordingEntry] = []

    /// Worth surfacing in "For you": a followed host, or a follow in the room.
    var forYou: Bool { hostFollowed || !followedInRoom.isEmpty }

    enum CodingKeys: String, CodingKey {
        case id, slug, title, description, isLive, status, scheduledAt, expiresAt
        case listenerCount, speakerCount, reactionCount, likeCount, sessionCount, totalListeners
        case hostsCount, audienceCount, shareCount
        case tags, createdAt, updatedAt, lastLiveAt, host, shareableUrl, replay, reminded, hostFollowed, hostSubscribed
        case isNamedShow, showFollowed, followedInRoom, coHosts, musicMood, musicOnStage
        case audience, inviteDids, hostPaidFeatures, recordings, saveToPds
        case hostCanRecord, hostUpgradePlanNames
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        slug = c.opt(.slug, "")
        title = c.opt(.title, "Untitled show")
        description = c.optional(.description)
        isLive = c.opt(.isLive, false)
        status = c.opt(.status, "active")
        scheduledAt = c.optional(.scheduledAt)
        expiresAt = c.optional(.expiresAt)
        listenerCount = c.opt(.listenerCount, 0)
        speakerCount = c.opt(.speakerCount, 0)
        reactionCount = c.opt(.reactionCount, 0)
        likeCount = c.opt(.likeCount, 0)
        sessionCount = c.opt(.sessionCount, 0)
        totalListeners = c.opt(.totalListeners, 0)
        hostsCount = c.opt(.hostsCount, 0)
        audienceCount = c.opt(.audienceCount, 0)
        shareCount = c.opt(.shareCount, 0)
        tags = c.opt(.tags, [])
        createdAt = c.opt(.createdAt, "")
        lastLiveAt = c.optional(.lastLiveAt)
        updatedAt = c.opt(.updatedAt, "")
        host = try c.decode(PublicHost.self, forKey: .host)
        shareableUrl = c.opt(.shareableUrl, "")
        replay = c.optional(.replay)
        reminded = c.opt(.reminded, false)
        hostFollowed = c.opt(.hostFollowed, false)
        hostSubscribed = c.opt(.hostSubscribed, false)
        isNamedShow = c.opt(.isNamedShow, false)
        showFollowed = c.opt(.showFollowed, false)
        followedInRoom = c.opt(.followedInRoom, [])
        coHosts = c.opt(.coHosts, [])
        musicMood = c.optional(.musicMood)
        musicOnStage = c.opt(.musicOnStage, true)
        saveToPds = c.opt(.saveToPds, false)
        audience = c.opt(.audience, "public")
        inviteDids = c.opt(.inviteDids, [])
        hostPaidFeatures = c.opt(.hostPaidFeatures, false)
        hostCanRecord = c.optional(.hostCanRecord)
        hostUpgradePlanNames = c.optional(.hostUpgradePlanNames)
        recordings = c.opt(.recordings, [])
        // Same wire key, different shape: the show view sends the playable
        // entries, /me/shows sends the host's management list. Each decode
        // fails (and falls back to empty) on the other endpoint's shape.
        recordingEntries = (try? c.decode([RecordingEntry].self, forKey: .recordings)) ?? []
    }
}

struct SpacesResponse: Decodable { var spaces: [Show] = [] }
struct ShowEnvelope: Decodable { let space: Show }

/// Mirror of the POST /api/spaces/[id]/live response. `endsAt`/`maxShowMinutes`
/// describe the duration cap when `action: "start"`; both
/// nil for `action: "end"` or an unlimited host.
struct OnAirResponse: Decodable {
    let space: Show
    var endsAt: String?
    var maxShowMinutes: Int?
}

/// A show the user took part in, from GET /api/me/shows.
struct JoinedShow: Decodable, Identifiable, Hashable {
    let sessionId: String
    var role: String = "audience"
    var joinedAt: String = ""
    var stageSeconds: Int = 0
    let showId: String
    let title: String
    var status: String = "active"
    var isLive: Bool = false
    var tags: [String] = []
    let host: PublicHost
    /// Signed-in viewers: whether they get notified whenever this host goes live, on any show.
    var hostSubscribed: Bool = false
    var id: String { sessionId }

    enum CodingKeys: String, CodingKey { case sessionId, role, joinedAt, stageSeconds, space }
    enum SpaceKeys: String, CodingKey { case id, title, status, isLive, tags, host, hostSubscribed }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = try c.decode(String.self, forKey: .sessionId)
        role = c.opt(.role, "audience")
        joinedAt = c.opt(.joinedAt, "")
        stageSeconds = c.opt(.stageSeconds, 0)
        let sp = try c.nestedContainer(keyedBy: SpaceKeys.self, forKey: .space)
        showId = try sp.decode(String.self, forKey: .id)
        title = sp.opt(.title, "Untitled show")
        status = sp.opt(.status, "active")
        isLive = sp.opt(.isLive, false)
        tags = sp.opt(.tags, [])
        host = try sp.decode(PublicHost.self, forKey: .host)
        hostSubscribed = sp.opt(.hostSubscribed, false)
    }
}

/// The signed-in user's own shows and the ones they joined.
struct MyShows: Decodable {
    var hosted: [Show] = []
    var joined: [JoinedShow] = []

    enum CodingKeys: String, CodingKey { case hosted, joined }

    init(hosted: [Show] = [], joined: [JoinedShow] = []) {
        self.hosted = hosted
        self.joined = joined
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        hosted = c.opt(.hosted, [])
        joined = c.opt(.joined, [])
    }
}

/// A host's public profile, from GET /api/hosts/[did].
struct HostProfile: Decodable, Hashable {
    let did: String
    let handle: String
    var displayName: String?
    var avatarUrl: String?
    var isSupporter: Bool = false
    var planBadge: PlanBadge?

    /// Display name when set, otherwise the handle with an @.
    var label: String {
        if let displayName, !displayName.trimmingCharacters(in: .whitespaces).isEmpty { return displayName }
        return "@\(handle)"
    }

    enum CodingKeys: String, CodingKey { case did, handle, displayName, avatarUrl, isSupporter, planBadge }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        did = try c.decode(String.self, forKey: .did)
        handle = c.opt(.handle, "")
        displayName = c.optional(.displayName)
        avatarUrl = c.optional(.avatarUrl)
        isSupporter = c.opt(.isSupporter, false)
        planBadge = c.optional(.planBadge)
    }
}

/// One of a host's shows rendered as a podcast card on their public page
/// (mirroring the web host page's per-show cards): the show's resolved feed
/// title, description and cover art, how many episodes it has, and when its
/// newest one aired. `pageUrl` is nil when the show has no feed of its own.
struct HostShowPodcast: Decodable, Identifiable, Hashable {
    let spaceId: String
    var title: String = ""
    var description: String = ""
    var artUrl: String = ""
    var pageUrl: String?
    var episodeCount: Int = 0
    var latestAt: String = ""

    var id: String { spaceId }

    enum CodingKeys: String, CodingKey { case spaceId, title, description, artUrl, pageUrl, episodeCount, latestAt }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        spaceId = try c.decode(String.self, forKey: .spaceId)
        title = c.opt(.title, "")
        description = c.opt(.description, "")
        artUrl = c.opt(.artUrl, "")
        pageUrl = c.optional(.pageUrl)
        episodeCount = c.opt(.episodeCount, 0)
        latestAt = c.opt(.latestAt, "")
    }
}

/// A host's own public page (mirroring the web's
/// `/hosts/<handle>`): their profile, follow state, shows (bucketed
/// on-device into live/upcoming/past the same way the web page does),
/// their shows as podcast cards and the stations they've hosted in.
struct HostPage: Decodable {
    let host: HostProfile
    var isSelf: Bool = false
    var following: Bool = false
    var shows: [Show] = []
    var podcastShows: [HostShowPodcast] = []
    var stationTags: [String] = []
    var feedUrl: String?

    enum CodingKeys: String, CodingKey { case host, isSelf, following, shows, podcastShows, stationTags, feedUrl }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        host = try c.decode(HostProfile.self, forKey: .host)
        isSelf = c.opt(.isSelf, false)
        following = c.opt(.following, false)
        shows = c.opt(.shows, [])
        podcastShows = c.opt(.podcastShows, [])
        stationTags = c.opt(.stationTags, [])
        feedUrl = c.optional(.feedUrl)
    }
}

/// Whether the signed-in user may host (at least 100 followers
/// and 20 follows on Bluesky, admins exempt). Optional on `Me`: an older
/// server build, or a decode of a stale cached response, won't carry it.
struct HostEligibility: Decodable, Hashable {
    var eligible: Bool = true
    var followers: Int = 0
    var follows: Int = 0
    var minFollowers: Int = 100
    var minFollows: Int = 20

    enum CodingKeys: String, CodingKey { case eligible, followers, follows, minFollowers, minFollows }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        eligible = c.opt(.eligible, true)
        followers = c.opt(.followers, 0)
        follows = c.opt(.follows, 0)
        minFollowers = c.opt(.minFollowers, 100)
        minFollows = c.opt(.minFollows, 20)
    }

    /// Same copy as web's `hostIneligibleMessage` (`src/lib/host-eligibility.ts`).
    var ineligibleMessage: String {
        "Hosting needs \(minFollowers) followers and \(minFollows) follows on Bluesky; you have \(followers) and \(follows)."
    }
}

struct Me: Decodable, Hashable {
    var id: String = ""
    let did: String
    let handle: String
    var displayName: String?
    var avatarUrl: String?
    /// Whether this DID is in the platform's ADMIN_DIDS allowlist.
    var isAdmin: Bool = false
    /// Whether this DID is in the platform's MODERATOR_DIDS allowlist.
    var isModerator: Bool = false
    /// The listener's "shows I follow" podcast feed URL, for import into a podcatcher.
    var followingFeedUrl: String = ""
    /// Published episodes from hosts this listener follows, newest first.
    var episodes: [FollowingFeedEpisode] = []
    var hostEligibility: HostEligibility?
    /// Scheduling a show and restricting who can join need a paid plan, any
    /// tier (src/lib/paid-features.ts). The create screen reads this before a
    /// show exists, where GET /api/spaces/[id]'s hostPaidFeatures is unavailable.
    var paidFeatures: Bool = false
    /// The viewer's weekly show allowance, read before a
    /// show exists since there's no mobile equivalent of /stations/new to
    /// read it from otherwise.
    var weeklyShowUsage: WeeklyShowUsage = WeeklyShowUsage()
    /// This person's own avatar-ring mark, or nil for Pirate.
    var planBadge: PlanBadge?

    var label: String {
        if let displayName, !displayName.trimmingCharacters(in: .whitespaces).isEmpty { return displayName }
        return "@\(handle)"
    }

    enum CodingKeys: String, CodingKey { case id, did, handle, displayName, avatarUrl, isAdmin, isModerator, followingFeedUrl, episodes, hostEligibility, paidFeatures, weeklyShowUsage, planBadge }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = c.opt(.id, "")
        did = try c.decode(String.self, forKey: .did)
        handle = try c.decode(String.self, forKey: .handle)
        displayName = c.optional(.displayName)
        avatarUrl = c.optional(.avatarUrl)
        isAdmin = c.opt(.isAdmin, false)
        isModerator = c.opt(.isModerator, false)
        followingFeedUrl = c.opt(.followingFeedUrl, "")
        episodes = c.opt(.episodes, [])
        hostEligibility = c.optional(.hostEligibility)
        paidFeatures = c.opt(.paidFeatures, false)
        weeklyShowUsage = c.opt(.weeklyShowUsage, WeeklyShowUsage())
        planBadge = c.optional(.planBadge)
    }
}

/// Mirror of PlatformOverview from GET /api/admin/overview.
struct AdminOverview: Decodable {
    var totalUsers: Int = 0
    var bannedUsers: Int = 0
    var totalShows: Int = 0
    var liveNow: Int = 0
    var totalSessions: Int = 0
    var buildId: String?

    enum CodingKeys: String, CodingKey { case totalUsers, bannedUsers, totalShows, liveNow, totalSessions, buildId }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        totalUsers = c.opt(.totalUsers, 0)
        bannedUsers = c.opt(.bannedUsers, 0)
        totalShows = c.opt(.totalShows, 0)
        liveNow = c.opt(.liveNow, 0)
        totalSessions = c.opt(.totalSessions, 0)
        buildId = c.optional(.buildId)
    }
}

/// One row of the user list in GET /api/admin/overview.
struct AdminUserRow: Decodable, Identifiable {
    let did: String
    var handle: String = ""
    var displayName: String?
    var createdAt: String = ""
    var bannedAt: String?
    var banReason: String?
    /// False when the viewer is a moderator and this row is an admin or
    /// another moderator — hides the kick/ban/unban buttons;
    /// the route enforces the same rule independently.
    var canAct: Bool = true
    var id: String { did }

    enum CodingKeys: String, CodingKey { case did, handle, displayName, createdAt, bannedAt, banReason, canAct }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        did = try c.decode(String.self, forKey: .did)
        handle = c.opt(.handle, "")
        displayName = c.optional(.displayName)
        createdAt = c.opt(.createdAt, "")
        bannedAt = c.optional(.bannedAt)
        banReason = c.optional(.banReason)
        canAct = c.opt(.canAct, true)
    }
}

/// Mirror of the GET /api/admin/overview response. `overview` is null for a
/// moderator — the platform counts stay admin-only, same as
/// the web page withholding them from a moderator's render.
struct AdminOverviewResponse: Decodable {
    let overview: AdminOverview?
    var users: [AdminUserRow] = []

    enum CodingKeys: String, CodingKey { case overview, users }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        overview = c.optional(.overview)
        users = c.opt(.users, [])
    }
}

/// One STUN/TURN entry from the join response (Cloudflare TURN credentials).
struct IceServerInfo: Decodable {
    let urls: [String]
    var username: String?
    var credential: String?

    enum CodingKeys: String, CodingKey { case urls, username, credential }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if let many: [String] = c.optional(.urls) {
            urls = many
        } else if let one: String = c.optional(.urls) {
            urls = [one]
        } else {
            urls = []
        }
        username = c.optional(.username)
        credential = c.optional(.credential)
    }
}

/// Mirror of the POST /api/spaces/[id]/join response.
struct JoinResponse: Decodable {
    var token: String
    var wsUrl: String
    var role: String = "audience"
    var roomName: String = ""
    var identity: String = ""
    var handle: String = ""
    var displayName: String?
    var avatarUrl: String?
    /// True when joined without a session (listen-only, never shown in the room).
    var anonymous: Bool = false
    /// Per-join STUN/TURN servers. Empty when the server offers no relay, in
    /// which case the LiveKit SDK uses the SFU's own list (LAN only).
    var iceServers: [IceServerInfo] = []
    /// ISO string of when the duration cap will end this show,
    /// or nil off air or unlimited. Drives the room's countdown.
    var endsAt: String?
    /// The cap behind `endsAt`, for the "reached its N-minute limit" message.
    var maxShowMinutes: Int?
    /// Host only: how many people the host's plan allows on stage at once,
    /// or nil if uncapped (a platform admin). Drives the Invite button's
    /// own disable at the cap.
    var maxStageSize: Int?
    /// Host only: the plan behind `maxStageSize`, for the Free-only upgrade hint.
    var hostPlan: String?
    /// Seconds left before the caller's weekly listen limit, or
    /// nil when their plan is unlimited or they are not audience (host or
    /// stage speaker, never checked). Drives the room's countdown and disconnect.
    var listenSecondsLeft: Int?
    /// ISO string of when some of this window's usage ages out, for the
    /// disconnect message; nil along with `listenSecondsLeft`.
    var listenLimitResetsAt: String?
    /// Seconds left on the anonymous listening budget (issue #865): set only
    /// for an anonymous listener, nil for a signed-in one. Drives the room's
    /// anonymous-budget countdown and the sign-in-to-continue prompt.
    var anonymousSecondsLeft: Int?
    /// The local joiner's own avatar-ring mark, or nil for
    /// Pirate and for an anonymous listener (always nil).
    var planBadge: PlanBadge?

    enum CodingKeys: String, CodingKey { case token, wsUrl, role, roomName, identity, handle, displayName, avatarUrl, anonymous, iceServers, endsAt, maxShowMinutes, maxStageSize, hostPlan, listenSecondsLeft, listenLimitResetsAt, anonymousSecondsLeft, planBadge }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        token = try c.decode(String.self, forKey: .token)
        wsUrl = try c.decode(String.self, forKey: .wsUrl)
        role = c.opt(.role, "audience")
        roomName = c.opt(.roomName, "")
        identity = c.opt(.identity, "")
        handle = c.opt(.handle, "")
        displayName = c.optional(.displayName)
        avatarUrl = c.optional(.avatarUrl)
        anonymous = c.opt(.anonymous, false)
        iceServers = c.opt(.iceServers, [])
        endsAt = c.optional(.endsAt)
        maxShowMinutes = c.optional(.maxShowMinutes)
        maxStageSize = c.optional(.maxStageSize)
        hostPlan = c.optional(.hostPlan)
        listenSecondsLeft = c.optional(.listenSecondsLeft)
        listenLimitResetsAt = c.optional(.listenLimitResetsAt)
        anonymousSecondsLeft = c.optional(.anonymousSecondsLeft)
        planBadge = c.optional(.planBadge)
    }

    /// Whether the person this token was minted for can publish audio.
    var onStage: Bool { role != "audience" }

    /// How the local person is named in the room: display name, then @handle.
    var label: String {
        if let displayName, !displayName.trimmingCharacters(in: .whitespaces).isEmpty { return displayName }
        return handle.isEmpty ? "You" : "@\(handle)"
    }
}

struct APIErrorBody: Decodable {
    var error: String = "unknown"
    var message: String?

    enum CodingKeys: String, CodingKey { case error, message }

    init(error: String, message: String? = nil) {
        self.error = error
        self.message = message
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        error = c.opt(.error, "unknown")
        message = c.optional(.message)
    }
}

/// A station is a category tag plus the shows whose primary tag it is.
struct Station: Identifiable, Hashable {
    let tag: String
    let shows: [Show]
    var id: String { tag }
    var hosts: [PublicHost] {
        var seen = Set<String>()
        return shows.map(\.host).filter { seen.insert($0.did).inserted }
    }
    var liveCount: Int { shows.filter(\.isLive).count }
    var listening: Int { shows.reduce(0) { $0 + $1.listenerCount } }

    /// Group shows into stations by primary tag, in category order.
    static func group(_ shows: [Show]) -> [Station] {
        Tags.categories.compactMap { tag in
            let inStation = shows.filter { Tags.primaryTag(of: $0.tags) == tag }
            return inStation.isEmpty ? nil : Station(tag: tag, shows: inStation)
        }
    }
}

/// Mirror of GET /api/spaces/[id]/stage.
struct StageStatus: Decodable {
    var onAir: Bool = false
    var onStage: Bool = false
    var pendingInviteFrom: String?

    enum CodingKeys: String, CodingKey { case onAir, onStage, pendingInvite }
    enum InviteKeys: String, CodingKey { case hostDid }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        onAir = c.opt(.onAir, false)
        onStage = c.opt(.onStage, false)
        if let invite = try? c.nestedContainer(keyedBy: InviteKeys.self, forKey: .pendingInvite) {
            pendingInviteFrom = invite.optional(.hostDid)
        }
    }
}

/// Mirror of the accept/leave/remove responses from POST /api/spaces/[id]/stage.
struct StageActionResponse: Decodable {
    var token: String?
    var wsUrl: String?
    var role: String?

    enum CodingKeys: String, CodingKey { case token, wsUrl, role }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        token = c.optional(.token)
        wsUrl = c.optional(.wsUrl)
        role = c.optional(.role)
    }
}

/// One row of GET /api/users.
struct UserSummary: Decodable, Hashable {
    let did: String
    var handle: String = ""
    var displayName: String?
    var avatarUrl: String?
    /// This is the one path that resolves the stage, the audience, the
    /// raised hands and the invite rows, so it is where
    /// the room gets its rings.
    var planBadge: PlanBadge?

    init(did: String, handle: String = "", displayName: String? = nil, avatarUrl: String? = nil, planBadge: PlanBadge? = nil) {
        self.did = did
        self.handle = handle
        self.displayName = displayName
        self.avatarUrl = avatarUrl
        self.planBadge = planBadge
    }

    enum CodingKeys: String, CodingKey { case did, handle, displayName, avatarUrl, planBadge }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        did = try c.decode(String.self, forKey: .did)
        handle = c.opt(.handle, "")
        displayName = c.optional(.displayName)
        avatarUrl = c.optional(.avatarUrl)
        planBadge = c.optional(.planBadge)
    }

    /// Display name, then @handle, then nil when the row is only a placeholder.
    var label: String? {
        if let displayName, !displayName.trimmingCharacters(in: .whitespaces).isEmpty { return displayName }
        return handle.isEmpty ? nil : "@\(handle)"
    }
}

struct UsersResponse: Decodable { var users: [UserSummary] = [] }
struct RemindResponse: Decodable { var reminded: Bool? }
struct FollowResponse: Decodable { var following: Bool? }
struct DeviceRegistrationResponse: Decodable { var count: Int = 0 }

/// One plan's display name, price and limits — GET /api/subscriptions/status,
/// so the limits table lives only on the server the way
/// src/lib/plans.ts#PLAN_LIMITS does for the web's /plans page.
/// `appStoreProductId` is the App Store Connect product id this plan's
/// subscription is configured as; nil for Free, and for Plus/Pro until the
/// owner sets it — `PlansView` needs the real id to call
/// `Product.products(for:)`, so the server is its one source of truth
/// rather than a copy hardcoded here.
struct PlanInfo: Decodable {
    var displayName: String = ""
    var priceCents: Int = 0
    var maxListeners: Int?
    var maxStageSize: Int?
    var maxShowMinutes: Int?
    var maxShowsPerWeek: Int?
    var maxListenSecondsPerWeek: Int?
    var canRecord: Bool = false
    var hasPodcastFeed: Bool = false
    var appStoreProductId: String?

    enum CodingKeys: String, CodingKey {
        case displayName, priceCents, maxListeners, maxStageSize, maxShowMinutes
        case maxShowsPerWeek, maxListenSecondsPerWeek, canRecord, hasPodcastFeed, appStoreProductId
    }

    // Declaring init(from:) suppresses the synthesized memberwise init that
    // the property defaults above would otherwise provide, so PlansByTier's
    // `= PlanInfo()` defaults need this back explicitly.
    init() {}

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        displayName = c.opt(.displayName, "")
        priceCents = c.opt(.priceCents, 0)
        maxListeners = c.optional(.maxListeners)
        maxStageSize = c.optional(.maxStageSize)
        maxShowMinutes = c.optional(.maxShowMinutes)
        maxShowsPerWeek = c.optional(.maxShowsPerWeek)
        maxListenSecondsPerWeek = c.optional(.maxListenSecondsPerWeek)
        canRecord = c.opt(.canRecord, false)
        hasPodcastFeed = c.opt(.hasPodcastFeed, false)
        appStoreProductId = c.optional(.appStoreProductId)
    }
}

/// The three plans GET /api/subscriptions/status always returns, keyed by tier.
struct PlansByTier: Decodable {
    var free = PlanInfo()
    var plus = PlanInfo()
    var pro = PlanInfo()

    enum CodingKeys: String, CodingKey { case free, plus, pro }

    // Same reason as PlanInfo's: init(from:) below suppresses the
    // synthesized no-arg init that SubscriptionStatusResponse's
    // `= PlansByTier()` default needs.
    init() {}

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        free = c.opt(.free, PlanInfo())
        plus = c.opt(.plus, PlanInfo())
        pro = c.opt(.pro, PlanInfo())
    }
}

/// The signed-in viewer's resolved plan plus, for an active subscription,
/// which store granted it — so a subscriber from Stripe or Google Play
/// sees their plan and where to manage it, not a second purchase.
struct CurrentSubscriptionInfo: Decodable {
    var plan: String = "free"
    var source: String = "free"
    var provider: String?

    enum CodingKeys: String, CodingKey { case plan, source, provider }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        plan = c.opt(.plan, "free")
        source = c.opt(.source, "free")
        provider = c.optional(.provider)
    }

    var isAppStoreManaged: Bool { source == "subscription" && provider == "app_store" }
    var isManagedElsewhere: Bool { source == "subscription" && provider != nil && provider != "app_store" }
    var isGifted: Bool { source == "gift" }
}

/// Mirror of GET /api/subscriptions/status.
struct SubscriptionStatusResponse: Decodable {
    var plans = PlansByTier()
    var current: CurrentSubscriptionInfo?
    var appStoreEnabled: Bool = false

    enum CodingKeys: String, CodingKey { case plans, current, appStoreEnabled }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        plans = c.opt(.plans, PlansByTier())
        current = c.optional(.current)
        appStoreEnabled = c.opt(.appStoreEnabled, false)
    }
}

/// POST /api/subscriptions/app-store/token's body.
struct AppStoreAccountTokenResponse: Decodable {
    var token: String = ""

    enum CodingKeys: String, CodingKey { case token }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        token = c.opt(.token, "")
    }
}
