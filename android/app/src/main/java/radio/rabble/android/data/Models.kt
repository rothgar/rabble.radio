package radio.rabble.android.data

import org.json.JSONArray
import org.json.JSONObject

private fun JSONObject.optNullableString(key: String): String? =
    if (isNull(key)) null else optString(key, null)

private fun JSONObject.optNullableInt(key: String): Int? =
    if (has(key) && !isNull(key)) optInt(key) else null

private fun JSONArray.toStringList(): List<String> =
    (0 until length()).map { getString(it) }

/**
 * A paid plan's avatar mark (mirroring src/lib/plan-badge.ts):
 * `DJ` for Plus, `PRODUCER` for Pro and for a platform admin. Pirate has none,
 * which is `null` rather than a third case — "no ring" is an absence, not a
 * tier, so it is always nullable on the models that carry it.
 */
enum class PlanBadge { DJ, PRODUCER }

/** Narrows the wire value to a badge: an unknown tier or a missing field is
 *  null, not a crash, the same as `asPlanBadge` on the web. */
private fun JSONObject.optPlanBadge(key: String): PlanBadge? = when (optNullableString(key)) {
    "dj" -> PlanBadge.DJ
    "producer" -> PlanBadge.PRODUCER
    else -> null
}

data class PublicHost(
    val did: String,
    val handle: String,
    val displayName: String? = null,
    val avatarUrl: String? = null,
    /** True for the reserved system account that owns an unclaimed hostless
     *  placeholder show; any signed-in viewer can claim it. */
    val isSystem: Boolean = false,
    /** The avatar-ring mark for a paid plan, or null for Pirate. */
    val planBadge: PlanBadge? = null,
) {
    companion object {
        fun fromJson(o: JSONObject) = PublicHost(
            did = o.getString("did"),
            handle = o.getString("handle"),
            displayName = o.optNullableString("displayName"),
            avatarUrl = o.optNullableString("avatarUrl"),
            isSystem = o.optBoolean("isSystem", false),
            planBadge = o.optPlanBadge("planBadge"),
        )
    }
}

/**
 * One entry of a show's "invited" audience allowlist, and the
 * shape of each element of the `inviteDids` field on create/update.
 */
data class Invitee(
    val did: String,
    val handle: String? = null,
) {
    companion object {
        fun fromJson(o: JSONObject) = Invitee(
            did = o.getString("did"),
            handle = o.optNullableString("handle"),
        )
    }
}

/**
 * One result of Bluesky's public actor typeahead
 * (`app.bsky.actor.searchActorsTypeahead`), used to find people to invite to
 * a restricted show. Mirrors src/lib/bluesky-typeahead.ts.
 */
data class ActorSuggestion(
    val did: String,
    val handle: String,
    val displayName: String? = null,
    val avatar: String? = null,
) {
    companion object {
        fun fromJson(o: JSONObject) = ActorSuggestion(
            did = o.getString("did"),
            handle = o.getString("handle"),
            displayName = o.optNullableString("displayName"),
            avatar = o.optNullableString("avatar"),
        )
    }
}

/** Mirror of PublicReplay: a finished show's recording, playable without joining. */
data class Replay(
    val recordingId: String,
    /** Server-relative; prefix with the API base URL. */
    val audioUrl: String,
    val contentType: String,
    val startedAt: String,
    val endedAt: String?,
    val durationSeconds: Int?,
    val sizeBytes: Long?,
) {
    companion object {
        fun fromJson(o: JSONObject) = Replay(
            recordingId = o.getString("recordingId"),
            audioUrl = o.getString("audioUrl"),
            contentType = o.optString("contentType", "audio/mp4"),
            startedAt = o.optString("startedAt", ""),
            endedAt = o.optNullableString("endedAt"),
            durationSeconds = if (o.isNull("durationSeconds")) null else o.optInt("durationSeconds"),
            sizeBytes = if (o.isNull("sizeBytes")) null else o.optLong("sizeBytes"),
        )
    }
}

/**
 * Mirror of PublicRecordingEntry (issue #965): one row of an ended show's
 * recording list — a [Replay] plus whether it is a published podcast episode.
 */
data class RecordingEntry(
    val replay: Replay,
    /** True when this recording is a published podcast episode. */
    val published: Boolean,
) {
    companion object {
        fun fromJson(o: JSONObject) = RecordingEntry(
            replay = Replay.fromJson(o),
            published = o.optBoolean("published", false),
        )

        fun listFromJson(arr: JSONArray): List<RecordingEntry> =
            (0 until arr.length()).map { fromJson(arr.getJSONObject(it)) }
    }
}

/** One hosted show's recording, from GET /api/me/shows: enough
 *  to list and delete it from the Me screen. */
data class HostedRecording(
    val id: String,
    val status: String,
    val startedAt: String,
    val endedAt: String?,
    val sizeBytes: Long?,
    /** All-time downloads of this episode; the Me screen sums these per show. */
    val downloadCount: Int = 0,
) {
    companion object {
        fun fromJson(o: JSONObject) = HostedRecording(
            id = o.getString("id"),
            status = o.optString("status", "available"),
            startedAt = o.optString("startedAt", ""),
            endedAt = o.optNullableString("endedAt"),
            sizeBytes = if (o.isNull("sizeBytes")) null else o.optLong("sizeBytes"),
            downloadCount = o.optInt("downloadCount", 0),
        )

        fun listFromJson(arr: JSONArray): List<HostedRecording> =
            (0 until arr.length()).map { fromJson(arr.getJSONObject(it)) }
    }
}

/** One episode of the listener's "shows I follow" following feed (GET /api/me). */
data class FollowingFeedEpisode(
    val replay: Replay,
    val showId: String,
    val showTitle: String,
) {
    companion object {
        fun fromJson(o: JSONObject) = FollowingFeedEpisode(
            replay = Replay.fromJson(o.getJSONObject("replay")),
            showId = o.optString("showId", ""),
            showTitle = o.optString("showTitle", ""),
        )

        fun listFromJson(arr: JSONArray): List<FollowingFeedEpisode> =
            (0 until arr.length()).map { fromJson(arr.getJSONObject(it)) }
    }
}

/**
 * One subscribe link for the viewer's following feed (GET /api/me's
 * `followingFeedLinks`, built server-side by src/lib/podcatchers.ts).
 * `kind` is "web" (plain https, works in a browser) or "app" (a custom
 * scheme that only does something when that app is installed); Android
 * renders the "web" ones only.
 */
data class PodcatcherLink(
    val id: String,
    val name: String,
    val href: String,
    val kind: String,
) {
    companion object {
        fun fromJson(o: JSONObject) = PodcatcherLink(
            id = o.getString("id"),
            name = o.getString("name"),
            href = o.getString("href"),
            kind = o.optString("kind", "web"),
        )

        fun listFromJson(arr: JSONArray): List<PodcatcherLink> =
            (0 until arr.length()).map { fromJson(arr.getJSONObject(it)) }
    }
}

/** One due reminder from GET /api/me/reminders?due=1. */
data class DueReminder(val spaceId: String, val title: String, val hostName: String) {
    companion object {
        fun fromJson(o: JSONObject): DueReminder {
            val host = o.optJSONObject("host")
            val name = host?.optNullableString("displayName") ?: host?.optString("handle")?.let { "@$it" } ?: "The host"
            return DueReminder(o.getString("spaceId"), o.optString("title", "A show"), name)
        }
    }
}

/** Mirror of PublicSpace in src/types.ts. */
data class Show(
    val id: String,
    val slug: String,
    val title: String,
    val description: String? = null,
    val isLive: Boolean = false,
    val status: String = "active",
    val scheduledAt: String? = null,
    val expiresAt: String? = null,
    val listenerCount: Int = 0,
    val speakerCount: Int = 0,
    val reactionCount: Int = 0,
    /** Lifetime totals rolled up from finished shows. */
    val likeCount: Int = 0,
    val sessionCount: Int = 0,
    val totalListeners: Int = 0,
    /** Distinct identities who ever reached speaker/host, cumulative for the life of the show, including the host. */
    val hostsCount: Int = 0,
    /** Distinct identities other than the host who were ever in the room, cumulative for the life of the show. */
    val audienceCount: Int = 0,
    /** Running count of share taps (Share on Bluesky or Copy link), cumulative for the life of the show. */
    val shareCount: Int = 0,
    val tags: List<String> = emptyList(),
    val createdAt: String = "",
    val updatedAt: String = "",
    /** When this show was last live, or null if it never has been (the host page's "Past shows" sort key, same as the web's PublicSpace). */
    val lastLiveAt: String? = null,
    val host: PublicHost,
    val shareableUrl: String = "",
    val replay: Replay? = null,
    val reminded: Boolean = false,
    /** Signed-in viewers: the host is someone they follow on Bluesky. */
    val hostFollowed: Boolean = false,
    /** Signed-in viewers: whether they get notified whenever this host goes live, on any show. */
    val hostSubscribed: Boolean = false,
    /** Whether this show has its own title, rather than the host's default. */
    val isNamedShow: Boolean = false,
    /** Signed-in viewers: whether they get notified whenever this exact show goes live. */
    val showFollowed: Boolean = false,
    /** Signed-in viewers: people they follow who are in the room right now. */
    val followedInRoom: List<PublicHost> = emptyList(),
    /** Accepted co-hosts; the owner is `host`, not listed here. */
    val coHosts: List<PublicHost> = emptyList(),
    /** Pre-show music mood id (see Music), null for silence. */
    val musicMood: String? = null,
    /** Host only: whether music sits on stage or has been moved to "Listening" while live. Ignored off air. */
    val musicOnStage: Boolean = true,
    /** Host opted this show into also saving its recordings to their own PDS. */
    val saveToPds: Boolean = false,
    /** Who may join (multi-select): "public" or a
     *  comma-joined, OR'd set of "followers", "following" and "invited"
     *  (see Audience.kt). */
    val audience: String = "public",
    /** Host-only allowlist for an "invited" show; empty otherwise. */
    val inviteDids: List<Invitee> = emptyList(),
    /** Host-only: the host has a paid plan, so restricting who can join is unlocked. */
    val hostPaidFeatures: Boolean = false,
    /** From GET /api/spaces/[id]: every playable recording, newest first
     *  (issue #965); the ended/expired screen lists it instead of a join. */
    val recordings: List<RecordingEntry> = emptyList(),
    /** Host-only, from GET /api/me/shows: this show's recordings. */
    val hostedRecordings: List<HostedRecording> = emptyList(),
) {
    /** Worth surfacing in "For you": a followed host, or a follow in the room. */
    val forYou: Boolean get() = hostFollowed || followedInRoom.isNotEmpty()

    companion object {
        fun fromJson(o: JSONObject): Show {
            // The `recordings` key carries two shapes: PublicRecordingEntry[]
            // from GET /api/spaces/[id] (issue #965) and HostedRecording[]
            // from GET /api/me/shows. The first element tells them apart:
            // the former has `recordingId`, the latter `id`.
            val recordingsArr = o.optJSONArray("recordings")
            val hostedShape = recordingsArr?.optJSONObject(0)?.has("id") == true
            return Show(
                id = o.getString("id"),
                slug = o.optString("slug", ""),
                title = o.getString("title"),
                description = o.optNullableString("description"),
                isLive = o.optBoolean("isLive", false),
                status = o.optString("status", "active"),
                scheduledAt = o.optNullableString("scheduledAt"),
                expiresAt = o.optNullableString("expiresAt"),
                listenerCount = o.optInt("listenerCount", 0),
                speakerCount = o.optInt("speakerCount", 0),
                reactionCount = o.optInt("reactionCount", 0),
                likeCount = o.optInt("likeCount", 0),
                sessionCount = o.optInt("sessionCount", 0),
                totalListeners = o.optInt("totalListeners", 0),
                hostsCount = o.optInt("hostsCount", 0),
                audienceCount = o.optInt("audienceCount", 0),
                shareCount = o.optInt("shareCount", 0),
                tags = o.optJSONArray("tags")?.toStringList() ?: emptyList(),
                createdAt = o.optString("createdAt", ""),
                updatedAt = o.optString("updatedAt", ""),
                lastLiveAt = o.optNullableString("lastLiveAt"),
                host = PublicHost.fromJson(o.getJSONObject("host")),
                shareableUrl = o.optString("shareableUrl", ""),
                replay = o.optJSONObject("replay")?.let { Replay.fromJson(it) },
                reminded = o.optBoolean("reminded", false),
                hostFollowed = o.optBoolean("hostFollowed", false),
                hostSubscribed = o.optBoolean("hostSubscribed", false),
                isNamedShow = o.optBoolean("isNamedShow", false),
                showFollowed = o.optBoolean("showFollowed", false),
                followedInRoom = o.optJSONArray("followedInRoom")?.let { arr ->
                    (0 until arr.length()).mapNotNull { i -> arr.optJSONObject(i)?.let { PublicHost.fromJson(it) } }
                } ?: emptyList(),
                coHosts = o.optJSONArray("coHosts")?.let { arr ->
                    (0 until arr.length()).mapNotNull { i -> arr.optJSONObject(i)?.let { PublicHost.fromJson(it) } }
                } ?: emptyList(),
                musicMood = o.optNullableString("musicMood"),
                musicOnStage = o.optBoolean("musicOnStage", true),
                saveToPds = o.optBoolean("saveToPds", false),
                audience = o.optString("audience", "public"),
                inviteDids = o.optJSONArray("inviteDids")?.let { arr ->
                    (0 until arr.length()).mapNotNull { i -> arr.optJSONObject(i)?.let(Invitee::fromJson) }
                } ?: emptyList(),
                hostPaidFeatures = o.optBoolean("hostPaidFeatures", false),
                recordings = if (hostedShape) emptyList() else recordingsArr?.let { RecordingEntry.listFromJson(it) } ?: emptyList(),
                hostedRecordings = if (hostedShape) recordingsArr?.let { HostedRecording.listFromJson(it) } ?: emptyList() else emptyList(),
            )
        }

        fun listFromJson(arr: JSONArray): List<Show> =
            (0 until arr.length()).map { fromJson(arr.getJSONObject(it)) }
    }
}

/** A show the user took part in, from GET /api/me/shows. */
data class JoinedShow(
    val sessionId: String,
    val role: String,
    val joinedAt: String,
    val stageSeconds: Int,
    val showId: String,
    val title: String,
    val status: String,
    val isLive: Boolean,
    val tags: List<String>,
    val host: PublicHost,
    /** Signed-in viewers: whether they get notified whenever this host goes live, on any show. */
    val hostSubscribed: Boolean = false,
) {
    companion object {
        fun fromJson(o: JSONObject): JoinedShow {
            val sp = o.getJSONObject("space")
            return JoinedShow(
                sessionId = o.getString("sessionId"),
                role = o.optString("role", "audience"),
                joinedAt = o.optString("joinedAt", ""),
                stageSeconds = o.optInt("stageSeconds", 0),
                showId = sp.getString("id"),
                title = sp.getString("title"),
                status = sp.optString("status", "active"),
                isLive = sp.optBoolean("isLive", false),
                tags = sp.optJSONArray("tags")?.toStringList() ?: emptyList(),
                host = PublicHost.fromJson(sp.getJSONObject("host")),
                hostSubscribed = sp.optBoolean("hostSubscribed", false),
            )
        }
    }
}

/** The signed-in user's own shows and the ones they joined. */
data class MyShows(val hosted: List<Show>, val joined: List<JoinedShow>) {
    companion object {
        fun fromJson(o: JSONObject): MyShows {
            val joined = o.optJSONArray("joined")
            return MyShows(
                hosted = o.optJSONArray("hosted")?.let { Show.listFromJson(it) } ?: emptyList(),
                joined = if (joined == null) emptyList() else (0 until joined.length()).map { JoinedShow.fromJson(joined.getJSONObject(it)) },
            )
        }
    }
}

/** A host's public profile, from GET /api/hosts/[did]. */
data class HostProfile(
    val did: String,
    val handle: String,
    val displayName: String? = null,
    val avatarUrl: String? = null,
    val isSupporter: Boolean = false,
    val planBadge: PlanBadge? = null,
) {
    companion object {
        fun fromJson(o: JSONObject) = HostProfile(
            did = o.getString("did"),
            handle = o.getString("handle"),
            displayName = o.optNullableString("displayName"),
            avatarUrl = o.optNullableString("avatarUrl"),
            isSupporter = o.optBoolean("isSupporter", false),
            planBadge = o.optPlanBadge("planBadge"),
        )
    }
}

/**
 * One of a host's shows rendered as a podcast card, mirroring the web host
 * page's per-show cards: the show's resolved feed title, description and
 * cover art, how many episodes it has, and when its newest one aired.
 * [pageUrl] is null when the show has no feed of its own.
 */
data class HostShowPodcast(
    val spaceId: String,
    val title: String,
    val description: String,
    val artUrl: String,
    val pageUrl: String?,
    val episodeCount: Int,
    val latestAt: String,
) {
    companion object {
        fun fromJson(o: JSONObject) = HostShowPodcast(
            spaceId = o.getString("spaceId"),
            title = o.optString("title", ""),
            description = o.optString("description", ""),
            artUrl = o.optString("artUrl", ""),
            pageUrl = o.optNullableString("pageUrl"),
            episodeCount = o.optInt("episodeCount", 0),
            latestAt = o.optString("latestAt", ""),
        )

        fun listFromJson(arr: JSONArray): List<HostShowPodcast> =
            (0 until arr.length()).map { fromJson(arr.getJSONObject(it)) }
    }
}

/**
 * A host's own public page (mirroring the web's
 * `/hosts/<handle>`): their profile, follow state, shows (bucketed
 * on-device into live/upcoming/past the same way the web page does),
 * their published shows as podcast cards and the stations they've hosted in.
 */
data class HostPage(
    val host: HostProfile,
    val isSelf: Boolean = false,
    val following: Boolean = false,
    val shows: List<Show> = emptyList(),
    val podcastShows: List<HostShowPodcast> = emptyList(),
    val stationTags: List<String> = emptyList(),
    val feedUrl: String? = null,
) {
    companion object {
        fun fromJson(o: JSONObject) = HostPage(
            host = HostProfile.fromJson(o.getJSONObject("host")),
            isSelf = o.optBoolean("isSelf", false),
            following = o.optBoolean("following", false),
            shows = o.optJSONArray("shows")?.let { Show.listFromJson(it) } ?: emptyList(),
            podcastShows = o.optJSONArray("podcastShows")?.let { HostShowPodcast.listFromJson(it) } ?: emptyList(),
            stationTags = o.optJSONArray("stationTags")?.toStringList() ?: emptyList(),
            feedUrl = o.optNullableString("feedUrl"),
        )
    }
}

/**
 * Mirror of HostEligibility in src/types/index.ts: whether the viewer may
 * host a show, carried on GET /api/me. A missing object (an
 * older/mocked response) defaults to eligible, same as the server treating
 * a lookup failure as eligible when checking on display (`failOpen: true`).
 */
data class HostEligibility(
    val eligible: Boolean = true,
    val followers: Int = 0,
    val follows: Int = 0,
    val minFollowers: Int = 100,
    val minFollows: Int = 20,
) {
    /** Mirrors hostIneligibleMessage in src/lib/host-eligibility.ts. */
    fun ineligibleMessage(): String =
        "Hosting needs $minFollowers followers and $minFollows follows on Bluesky; you have $followers and $follows."

    companion object {
        fun fromJson(o: JSONObject?): HostEligibility {
            if (o == null) return HostEligibility()
            return HostEligibility(
                eligible = o.optBoolean("eligible", true),
                followers = o.optInt("followers", 0),
                follows = o.optInt("follows", 0),
                minFollowers = o.optInt("minFollowers", 100),
                minFollows = o.optInt("minFollows", 20),
            )
        }
    }
}

/**
 * The host's weekly show allowance, mirrors
 * WeeklyShowUsageInfo from GET /api/me. A null [limit] is unlimited.
 */
data class WeeklyShowUsage(
    val limit: Int? = null,
    val used: Int = 0,
    val resetsAt: String? = null,
) {
    /** Always false when unlimited, mirroring atWeeklyShowLimit in src/lib/weekly-show-limit.ts. */
    val atLimit: Boolean get() = limit != null && used >= limit
    val showsLeft: Int? get() = limit?.let { (it - used).coerceAtLeast(0) }

    companion object {
        fun fromJson(o: JSONObject?): WeeklyShowUsage {
            if (o == null) return WeeklyShowUsage()
            return WeeklyShowUsage(
                limit = if (o.has("limit") && !o.isNull("limit")) o.optInt("limit") else null,
                used = o.optInt("used", 0),
                resetsAt = o.optNullableString("resetsAt"),
            )
        }
    }
}

data class Me(
    val id: String = "",
    val did: String,
    val handle: String,
    val displayName: String? = null,
    val avatarUrl: String? = null,
    /** Whether this DID is in the platform's ADMIN_DIDS allowlist. */
    val isAdmin: Boolean = false,
    /** Whether this DID is in the platform's MODERATOR_DIDS allowlist. */
    val isModerator: Boolean = false,
    /** The listener's "shows I follow" podcast feed URL, for import into a podcatcher. */
    val followingFeedUrl: String = "",
    /** Published episodes from hosts this listener follows, newest first. */
    val episodes: List<FollowingFeedEpisode> = emptyList(),
    /** Whether the viewer may host a show right now. */
    val hostEligibility: HostEligibility = HostEligibility(),
    /** Whether the viewer's plan unlocks the paid features (scheduling, audiences). */
    val paidFeatures: Boolean = false,
    /** The viewer's weekly show allowance, read before a show
     *  exists since there's no mobile equivalent of /stations/new to read it
     *  from otherwise. */
    val weeklyShowUsage: WeeklyShowUsage = WeeklyShowUsage(),
    /** The viewer's own avatar-ring mark, or null for Pirate. */
    val planBadge: PlanBadge? = null,
    /** The viewer's resolved plan id ("free" | "plus" | "pro" | "admin"). */
    val plan: String = "free",
    /** The plan's display name (PLAN_DISPLAY_NAMES on the server), e.g. "Producer". */
    val planName: String? = null,
    /** Subscribe links for the following feed, one per podcatcher (issue #914). */
    val followingFeedLinks: List<PodcatcherLink> = emptyList(),
) {
    companion object {
        fun fromJson(o: JSONObject) = Me(
            id = o.optString("id", ""),
            did = o.getString("did"),
            handle = o.getString("handle"),
            displayName = o.optNullableString("displayName"),
            avatarUrl = o.optNullableString("avatarUrl"),
            isAdmin = o.optBoolean("isAdmin", false),
            isModerator = o.optBoolean("isModerator", false),
            followingFeedUrl = o.optString("followingFeedUrl", ""),
            episodes = o.optJSONArray("episodes")?.let { FollowingFeedEpisode.listFromJson(it) } ?: emptyList(),
            planBadge = o.optPlanBadge("planBadge"),
            plan = o.optString("plan", "free"),
            planName = o.optNullableString("planName"),
            followingFeedLinks = o.optJSONArray("followingFeedLinks")?.let { PodcatcherLink.listFromJson(it) } ?: emptyList(),
            hostEligibility = HostEligibility.fromJson(o.optJSONObject("hostEligibility")),
            paidFeatures = o.optBoolean("paidFeatures", false),
            weeklyShowUsage = WeeklyShowUsage.fromJson(o.optJSONObject("weeklyShowUsage")),
        )
    }
}

/** Mirror of PlatformOverview from GET /api/admin/overview. */
data class AdminOverview(
    val totalUsers: Int = 0,
    val bannedUsers: Int = 0,
    val totalShows: Int = 0,
    val liveNow: Int = 0,
    val totalSessions: Int = 0,
    val buildId: String? = null,
) {
    companion object {
        fun fromJson(o: JSONObject) = AdminOverview(
            totalUsers = o.optInt("totalUsers", 0),
            bannedUsers = o.optInt("bannedUsers", 0),
            totalShows = o.optInt("totalShows", 0),
            liveNow = o.optInt("liveNow", 0),
            totalSessions = o.optInt("totalSessions", 0),
            buildId = o.optNullableString("buildId"),
        )
    }
}

/** One row of the user list in GET /api/admin/overview. */
data class AdminUser(
    val did: String,
    val handle: String,
    val displayName: String? = null,
    val createdAt: String = "",
    val bannedAt: String? = null,
    val banReason: String? = null,
    /** False when the viewer is a moderator and this row is an admin or
     * another moderator — hides the kick/ban/unban buttons;
     * the route enforces the same rule independently. */
    val canAct: Boolean = true,
) {
    companion object {
        fun fromJson(o: JSONObject) = AdminUser(
            did = o.getString("did"),
            handle = o.optString("handle", ""),
            displayName = o.optNullableString("displayName"),
            createdAt = o.optString("createdAt", ""),
            bannedAt = o.optNullableString("bannedAt"),
            banReason = o.optNullableString("banReason"),
            canAct = o.optBoolean("canAct", true),
        )
    }
}

/**
 * Mirror of the GET /api/admin/overview response. `overview` is null for a
 * moderator — the platform counts stay admin-only, same as the
 * web page withholding them from a moderator's render.
 */
data class AdminOverviewResponse(val overview: AdminOverview?, val users: List<AdminUser>) {
    companion object {
        fun fromJson(o: JSONObject) = AdminOverviewResponse(
            overview = o.optJSONObject("overview")?.let { AdminOverview.fromJson(it) },
            users = o.optJSONArray("users")?.let { arr ->
                (0 until arr.length()).map { AdminUser.fromJson(arr.getJSONObject(it)) }
            } ?: emptyList(),
        )
    }
}

/** One STUN/TURN entry from the join response (Cloudflare TURN credentials). */
data class IceServer(
    val urls: List<String>,
    val username: String? = null,
    val credential: String? = null,
) {
    companion object {
        fun fromJson(o: JSONObject): IceServer? {
            val urls = o.optJSONArray("urls")?.let { arr -> List(arr.length()) { arr.getString(it) } }
                ?: o.optString("urls", "").takeIf { it.isNotEmpty() }?.let { listOf(it) }
                ?: return null
            return IceServer(
                urls = urls,
                username = o.optNullableString("username"),
                credential = o.optNullableString("credential"),
            )
        }
    }
}

/** Mirror of the POST /api/spaces/[id]/join response. */
data class JoinResponse(
    val token: String,
    val wsUrl: String,
    val role: String,
    val roomName: String,
    val identity: String,
    val handle: String,
    val displayName: String? = null,
    val avatarUrl: String? = null,
    /** The joining user's own avatar-ring mark, or null for
     *  Pirate. This, not the profile cache, is authoritative for the local
     *  participant: it never waits on `/api/users` the way a remote
     *  member's does, and a bulk-oracle value that disagreed with it would
     *  be a cross-surface leak, not a display bug (REVIEW.md, SpaceRoom
     *  mergedProfiles note). */
    val planBadge: PlanBadge? = null,
    /** True when joined without a session (listen-only, never shown in the room). */
    val anonymous: Boolean = false,
    /**
     * Per-join STUN/TURN servers. Empty when the server offers no relay, in
     * which case the LiveKit SDK uses the SFU's own list (LAN only).
     */
    val iceServers: List<IceServer> = emptyList(),
    /**
     * ISO string of when the duration cap will end this show,
     * or null off air or unlimited. Drives the room's countdown.
     */
    val endsAt: String? = null,
    /** The cap behind [endsAt], for the "reached its N-minute limit" message. */
    val maxShowMinutes: Int? = null,
    /**
     * Host only: how many people the host's plan allows on stage at once,
     * or null if uncapped (a platform admin). Drives the
     * Invite button's own disable at the cap.
     */
    val maxStageSize: Int? = null,
    /** Host only: the plan behind [maxStageSize], for the Free-only upgrade hint. */
    val hostPlan: String? = null,
    /**
     * Seconds left before the weekly listen limit ends
     * this listener's session, or null when unlimited or not audience.
     * Drives the room's countdown.
     */
    val listenSecondsLeft: Int? = null,
    /** ISO string of when some of the usage ages out of the rolling window, alongside [listenSecondsLeft]. */
    val listenLimitResetsAt: String? = null,
    /**
     * Seconds of the anonymous listening budget (issue #865) left at join
     * time, so the client can count down to the sign-in prompt from the
     * right value. Null for signed-in listeners, who have no such budget.
     */
    val anonymousSecondsLeft: Int? = null,
) {
    companion object {
        fun fromJson(o: JSONObject) = JoinResponse(
            token = o.getString("token"),
            wsUrl = o.getString("wsUrl"),
            role = o.optString("role", "audience"),
            roomName = o.optString("roomName", ""),
            identity = o.optString("identity", ""),
            handle = o.optString("handle", ""),
            displayName = o.optNullableString("displayName"),
            avatarUrl = o.optNullableString("avatarUrl"),
            planBadge = o.optPlanBadge("planBadge"),
            anonymous = o.optBoolean("anonymous", false),
            iceServers = o.optJSONArray("iceServers")?.let { arr ->
                (0 until arr.length()).mapNotNull { i -> arr.optJSONObject(i)?.let(IceServer::fromJson) }
            } ?: emptyList(),
            endsAt = o.optNullableString("endsAt"),
            maxShowMinutes = if (o.has("maxShowMinutes") && !o.isNull("maxShowMinutes")) o.optInt("maxShowMinutes") else null,
            maxStageSize = if (o.has("maxStageSize") && !o.isNull("maxStageSize")) o.optInt("maxStageSize") else null,
            hostPlan = o.optNullableString("hostPlan"),
            listenSecondsLeft = if (o.has("listenSecondsLeft") && !o.isNull("listenSecondsLeft")) o.optInt("listenSecondsLeft") else null,
            listenLimitResetsAt = o.optNullableString("listenLimitResetsAt"),
            anonymousSecondsLeft = if (o.has("anonymousSecondsLeft") && !o.isNull("anonymousSecondsLeft")) o.optInt("anonymousSecondsLeft") else null,
        )
    }
}

/**
 * Mirror of the POST /api/spaces/[id]/live response. `endsAt`/`maxShowMinutes`
 * describe the duration cap when `action: "start"`; both
 * null for `action: "end"` or an unlimited host.
 */
data class OnAirResult(val show: Show, val endsAt: String? = null, val maxShowMinutes: Int? = null) {
    companion object {
        fun fromJson(o: JSONObject) = OnAirResult(
            show = Show.fromJson(o.getJSONObject("space")),
            endsAt = o.optNullableString("endsAt"),
            maxShowMinutes = if (o.has("maxShowMinutes") && !o.isNull("maxShowMinutes")) o.optInt("maxShowMinutes") else null,
        )
    }
}

data class ApiError(
    val error: String = "unknown",
    val message: String? = null,
    /** ISO string when the weekly listen limit resets, carried on the `weekly_listen_limit` join refusal. */
    val resetsAt: String? = null,
) {
    companion object {
        fun fromJson(o: JSONObject) = ApiError(
            error = o.optString("error", "unknown"),
            message = o.optNullableString("message"),
            resetsAt = o.optNullableString("resetsAt"),
        )
    }
}

/** A station is a category tag plus the shows whose primary tag it is. */
data class Station(val tag: String, val shows: List<Show>) {
    val hosts: List<PublicHost> get() = shows.map { it.host }.distinctBy { it.did }
    val liveCount: Int get() = shows.count { it.isLive }
}

/** Mirror of GET /api/spaces/[id]/stage. */
data class StageStatus(
    val onAir: Boolean,
    val onStage: Boolean,
    val pendingInviteFrom: String?,
) {
    companion object {
        fun fromJson(o: JSONObject) = StageStatus(
            onAir = o.optBoolean("onAir", false),
            onStage = o.optBoolean("onStage", false),
            pendingInviteFrom = o.optJSONObject("pendingInvite")?.optString("hostDid"),
        )
    }
}

/** Mirror of the accept/leave/remove responses from POST /api/spaces/[id]/stage. */
data class StageActionResponse(
    val token: String? = null,
    val wsUrl: String? = null,
    val role: String? = null,
) {
    companion object {
        fun fromJson(o: JSONObject) = StageActionResponse(
            token = o.optNullableString("token"),
            wsUrl = o.optNullableString("wsUrl"),
            role = o.optNullableString("role"),
        )
    }
}

/** One row of GET /api/users. */
data class UserSummary(
    val did: String,
    val handle: String,
    val displayName: String? = null,
    val avatarUrl: String? = null,
    /** The avatar-ring mark for a paid plan, or null for Pirate. */
    val planBadge: PlanBadge? = null,
) {
    companion object {
        fun fromJson(o: JSONObject) = UserSummary(
            did = o.getString("did"),
            handle = o.optString("handle", ""),
            displayName = o.optNullableString("displayName"),
            avatarUrl = o.optNullableString("avatarUrl"),
            planBadge = o.optPlanBadge("planBadge"),
        )
    }
}

/** A plan's enforced numbers, mirroring src/lib/plans.ts's PlanLimits — null means unlimited. */
data class PlanLimits(
    val maxListeners: Int? = null,
    val maxStageSize: Int? = null,
    val maxShowMinutes: Int? = null,
    val maxShowsPerWeek: Int? = null,
    val maxListenSecondsPerWeek: Int? = null,
    val canRecord: Boolean = false,
    val hasPodcastFeed: Boolean = false,
) {
    companion object {
        fun fromJson(o: JSONObject) = PlanLimits(
            maxListeners = o.optNullableInt("maxListeners"),
            maxStageSize = o.optNullableInt("maxStageSize"),
            maxShowMinutes = o.optNullableInt("maxShowMinutes"),
            maxShowsPerWeek = o.optNullableInt("maxShowsPerWeek"),
            maxListenSecondsPerWeek = o.optNullableInt("maxListenSecondsPerWeek"),
            canRecord = o.optBoolean("canRecord", false),
            hasPodcastFeed = o.optBoolean("hasPodcastFeed", false),
        )
    }
}

/** One row of GET /api/subscriptions/plans's comparison table. */
data class PlanOption(
    val plan: String,
    val displayName: String,
    val priceCents: Int,
    val limits: PlanLimits,
) {
    companion object {
        fun fromJson(o: JSONObject) = PlanOption(
            plan = o.getString("plan"),
            displayName = o.optString("displayName", ""),
            priceCents = o.optInt("priceCents", 0),
            limits = PlanLimits.fromJson(o.getJSONObject("limits")),
        )
    }
}

/** The viewer's own plan: which tier, where it came from, and (for a subscription) which store. */
data class CurrentPlan(val plan: String, val source: String, val provider: String?) {
    companion object {
        fun fromJson(o: JSONObject) = CurrentPlan(
            plan = o.getString("plan"),
            source = o.getString("source"),
            provider = o.optNullableString("provider"),
        )
    }
}

/** Whether Google Play purchasing is set up, this viewer's obfuscatedAccountId to send at
 *  purchase time, and the two subscription product ids to query (issue #484). */
data class PlayPurchaseInfo(
    val enabled: Boolean = false,
    val accountId: String? = null,
    val productIdPlus: String? = null,
    val productIdPro: String? = null,
) {
    companion object {
        fun fromJson(o: JSONObject?): PlayPurchaseInfo {
            if (o == null) return PlayPurchaseInfo()
            val productIds = o.optJSONObject("productIds")
            return PlayPurchaseInfo(
                enabled = o.optBoolean("enabled", false),
                accountId = o.optNullableString("accountId"),
                productIdPlus = productIds?.optNullableString("plus"),
                productIdPro = productIds?.optNullableString("pro"),
            )
        }
    }
}

/** GET /api/subscriptions/plans's body: the Plans screen's whole data source. */
data class PlansInfo(
    val plans: List<PlanOption> = emptyList(),
    val current: CurrentPlan? = null,
    val stripeCustomerId: String? = null,
    val play: PlayPurchaseInfo = PlayPurchaseInfo(),
) {
    companion object {
        fun fromJson(o: JSONObject) = PlansInfo(
            plans = o.optJSONArray("plans")?.let { arr ->
                (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.let(PlanOption::fromJson) }
            } ?: emptyList(),
            current = o.optJSONObject("current")?.let(CurrentPlan::fromJson),
            stripeCustomerId = o.optNullableString("stripeCustomerId"),
            play = PlayPurchaseInfo.fromJson(o.optJSONObject("play")),
        )
    }
}
