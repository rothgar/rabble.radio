package radio.rabble.android.data

import android.os.Build
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import radio.rabble.android.Tags
import java.io.IOException

class ApiException(val status: Int, val code: String, message: String?, val resetsAt: String? = null) :
    IOException(message ?: code)

/** Header POST /api/crashes checks against the server's CRASH_REPORT_SECRET. */
private const val CRASH_SECRET_HEADER = "X-Rabble-App-Secret"

/** Thin client for the rabble.radio JSON API. */
class RabbleApi(
    private val baseUrl: String,
    private val session: SessionStore,
    private val client: OkHttpClient = OkHttpClient(),
) {
    private val jsonType = "application/json; charset=utf-8".toMediaType()

    /**
     * The app's UI language: the device locale's primary language subtag
     * ("ja", "en", …). Sent on list calls so the server scopes them to it,
     * and on show creation so the server sets the new show's language from
     * it. Locales the server doesn't support are ignored there, where the
     * Accept-Language header (sent on every request) takes over.
     */
    private val appLocale: String
        get() = java.util.Locale.getDefault().language

    suspend fun listShows(): List<Show> =
        Show.listFromJson(request(get("/api/spaces?locale=$appLocale")).getJSONArray("spaces"))

    /**
     * Free-text search against a show's title, description, host handle/
     * display name or tags. A blank query asks nothing, matching the web
     * SearchBox falling back to the home page's normal sections.
     */
    suspend fun search(query: String): List<Show> {
        val q = query.trim()
        if (q.isEmpty()) return emptyList()
        val encoded = java.net.URLEncoder.encode(q, "UTF-8")
        return Show.listFromJson(request(get("/api/search?q=$encoded&locale=$appLocale")).getJSONArray("spaces"))
    }

    suspend fun stations(): List<Station> {
        val shows = listShows()
        return Tags.CATEGORIES.mapNotNull { tag ->
            val inStation = shows.filter { Tags.primaryTagOf(it.tags) == tag }
            if (inStation.isEmpty()) null else Station(tag, inStation)
        }
    }

    suspend fun showsForStation(tag: String): List<Show> =
        listShows().filter { tag in it.tags }

    suspend fun show(id: String): Show =
        Show.fromJson(request(get("/api/spaces/$id")).getJSONObject("space"))

    /**
     * Open a show for a new session and land the caller in it as host, off
     * air. Without [showId] the server reopens the host's default show (or
     * creates it the first time); with one it reopens that show. The host
     * token in the response is ignored because ShowScreen joins through
     * /join, which mints a host token for the owner anyway.
     */
    suspend fun startShow(showId: String? = null): Show {
        val body = JSONObject().put("startNow", true).put("locale", appLocale)
        if (showId != null) body.put("spaceId", showId)
        return Show.fromJson(request(post("/api/spaces", body)).getJSONObject("space"))
    }

    /**
     * Create a show from the create form. With [startNow] the
     * show opens immediately (and [audience]/[inviteDids] may restrict who
     * can join); otherwise [scheduledAt] (an ISO instant) is required and the
     * show is scheduled. [coHostDids] invites co-hosts (a paid feature, sent
     * for both start-now and scheduled shows). Mirrors POST /api/spaces.
     */
    suspend fun createShow(
        title: String?,
        tags: List<String>,
        startNow: Boolean,
        scheduledAt: String? = null,
        audience: String? = null,
        inviteDids: List<Invitee>? = null,
        coHostDids: List<Invitee>? = null,
    ): Show {
        val body = JSONObject().put("locale", appLocale)
        if (!title.isNullOrBlank()) body.put("title", title)
        body.put("tags", JSONArray(tags))
        if (startNow) {
            body.put("startNow", true)
            if (audience != null) {
                body.put("audience", audience)
                if (audienceHasMode(audience, "invited") && inviteDids != null) body.put("inviteDids", inviteDidsJson(inviteDids))
            }
        } else {
            body.put("scheduledAt", scheduledAt)
        }
        if (!coHostDids.isNullOrEmpty()) body.put("coHostDids", inviteDidsJson(coHostDids))
        return Show.fromJson(request(post("/api/spaces", body)).getJSONObject("space"))
    }

    /**
     * Bluesky actor typeahead for the "invite someone" search. Hits the public
     * AppView directly (a different host than [baseUrl], so it bypasses the
     * base-URL-prefixed helpers).
     */
    suspend fun searchActors(query: String): List<ActorSuggestion> {
        val q = query.trim().removePrefix("@").trim()
        if (q.isEmpty()) return emptyList()
        val encoded = java.net.URLEncoder.encode(q, "UTF-8")
        val url = "https://public.api.bsky.app/xrpc/app.bsky.actor.searchActorsTypeahead?q=$encoded&limit=6"
        val req = Request.Builder().url(url).get().header("Accept", "application/json").build()
        val arr = request(req).optJSONArray("actors") ?: return emptyList()
        val out = mutableListOf<ActorSuggestion>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val handle = o.optString("handle", "")
            if (handle.isEmpty() || handle == "handle.invalid") continue
            out.add(ActorSuggestion.fromJson(o))
        }
        return out
    }

    private fun inviteDidsJson(invitees: List<Invitee>): JSONArray {
        val arr = JSONArray()
        invitees.forEach { inv ->
            val o = JSONObject().put("did", inv.did)
            if (inv.handle != null) o.put("handle", inv.handle)
            arr.put(o)
        }
        return arr
    }

    /** The signed-in user's hosted and joined shows. */
    suspend fun myShows(): MyShows = MyShows.fromJson(request(get("/api/me/shows")))

    /** A host's own public page: profile, shows, podcast cards and stations. */
    suspend fun hostPage(hostDid: String): HostPage =
        HostPage.fromJson(request(get("/api/hosts/$hostDid?locale=$appLocale")))

    /** Host only: delete a whole show, its recordings and S3 objects. */
    suspend fun deleteShow(showId: String) {
        request(delete("/api/spaces/$showId", JSONObject()))
    }

    /** Host only: delete one recording; a published one leaves the podcast feed immediately. */
    suspend fun deleteRecording(recordingId: String) {
        request(delete("/api/recordings/$recordingId", JSONObject()))
    }

    /**
     * Host only: go on air (start broadcasting + recording) or off air.
     * [reason] is sent only when ending the show (`"duration_limit"` when
     * the host's own client ends it for reaching its duration cap) and is
     * omitted for a normal manual end.
     */
    suspend fun setOnAir(showId: String, onAir: Boolean, reason: String? = null): OnAirResult {
        val body = JSONObject().put("action", if (onAir) "start" else "end")
        if (reason != null) body.put("reason", reason)
        return OnAirResult.fromJson(request(post("/api/spaces/$showId/live", body)))
    }

    /** Host only: set the pre-show music mood (null for silence). */
    suspend fun setMusicMood(showId: String, mood: String?): Show {
        val body = JSONObject().put("musicMood", mood ?: JSONObject.NULL)
        return Show.fromJson(request(patch("/api/spaces/$showId", body)).getJSONObject("space"))
    }

    /** Host only: move music on/off the stage while live, without changing the mood. */
    suspend fun setMusicOnStage(showId: String, onStage: Boolean): Show {
        val body = JSONObject().put("musicOnStage", onStage)
        return Show.fromJson(request(patch("/api/spaces/$showId", body)).getJSONObject("space"))
    }

    /** Returns null when there is no valid session. */
    suspend fun me(): Me? = try {
        Me.fromJson(request(get("/api/me")))
    } catch (e: ApiException) {
        if (e.status == 401 || e.status == 404) null else throw e
    }

    suspend fun join(showId: String): JoinResponse =
        JoinResponse.fromJson(
            request(
                Request.Builder()
                    .url("$baseUrl/api/spaces/$showId/join")
                    .post("{}".toRequestBody(jsonType))
                    .withSession()
                    .build()
            )
        )

    /** The caller's stage status: pending invite, on-stage flag, on-air flag. */
    suspend fun stageStatus(showId: String): StageStatus =
        StageStatus.fromJson(request(get("/api/spaces/$showId/stage")))

    /**
     * Stage actions. `accept` and `leave` return a fresh LiveKit token with the
     * new role; the room must be reconnected with it.
     */
    suspend fun stageAction(showId: String, action: String): StageActionResponse =
        StageActionResponse.fromJson(request(post("/api/spaces/$showId/stage", JSONObject().put("action", action))))

    /** Host: bring an audience member on stage immediately, muted. */
    suspend fun inviteToStage(showId: String, targetIdentity: String) {
        request(post("/api/spaces/$showId/stage", JSONObject().put("action", "invite").put("targetIdentity", targetIdentity)))
    }

    /**
     * Host: block a listener. [scope] is `"show"` (this show
     * only — the existing per-show block) or `"network"` (also write an
     * `app.bsky.graph.block` record, so they're blocked on Bluesky / all AT
     * apps too). Mirrors the web host's block dialog; the server
     * validates the scope and rejects anything else.
     */
    suspend fun blockListener(showId: String, targetIdentity: String, scope: String) {
        request(
            post(
                "/api/spaces/$showId/stage",
                JSONObject().put("action", "block").put("targetIdentity", targetIdentity).put("scope", scope),
            ),
        )
    }

    /** Record a reaction; the server counts it and broadcasts it to the room with our profile. */
    suspend fun react(showId: String, emoji: String) {
        request(post("/api/spaces/$showId/reactions", JSONObject().put("emoji", emoji)))
    }

    /**
     * Report the set of signed-in participants currently speaking (issue
     * #1060): the server appends it to the show's speaker timeline, which
     * the transcript is later aligned to. Best-effort — the caller swallows
     * failures, as a failed report must never surface to the user.
     */
    suspend fun reportActiveSpeakers(showId: String, speakers: List<String>) {
        request(post("/api/spaces/$showId/active-speakers", JSONObject().put("speakers", JSONArray(speakers))))
    }

    /**
     * Send a problem report. Works signed out. `context` is the Diagnostics
     * capture; the server adds the session user and User-Agent.
     */
    suspend fun sendFeedback(message: String, category: String, showId: String?, context: JSONObject) {
        val body = JSONObject()
            .put("message", message)
            .put("category", category)
            .put("platform", "android")
            .put("appVersion", radio.rabble.android.BuildConfig.VERSION_NAME)
            .put("page", Diagnostics.screen)
            .put("context", context)
        if (showId != null) body.put("spaceId", showId)
        request(post("/api/feedback", body))
    }

    /**
     * Report a crash persisted on a prior run. The response is 204 with no
     * body, so this bypasses [request]'s JSON parsing; the caller swallows
     * failures (there is no retry — the caller deletes the file either way).
     */
    suspend fun reportCrash(exceptionClass: String, message: String, stack: String, screen: String): Unit =
        withContext(Dispatchers.IO) {
            val body = JSONObject()
                .put("platform", "android")
                .put("message", message)
                .put("exceptionClass", exceptionClass)
                .put("stack", stack)
                .put("appVersion", radio.rabble.android.BuildConfig.VERSION_NAME)
                .put("osVersion", Build.VERSION.RELEASE)
                .put("device", Build.MODEL)
                .put("screen", screen)
                .put("fatal", true)
            var req = post("/api/crashes", body)
            val secret = radio.rabble.android.BuildConfig.CRASH_REPORT_SECRET
            if (secret.isNotEmpty()) req = req.newBuilder().header(CRASH_SECRET_HEADER, secret).build()
            client.newCall(req).execute().use { }
        }

    /** "Notify me" on a scheduled show. Returns the resulting state. */
    suspend fun remind(showId: String, on: Boolean): Boolean =
        request(post("/api/spaces/$showId/remind", JSONObject().put("on", on))).optBoolean("reminded", on)

    /** "Follow this host" for every show they go live on, not just one. Returns the resulting state. */
    suspend fun followHost(hostDid: String, on: Boolean): Boolean =
        request(post("/api/hosts/$hostDid/follow", JSONObject().put("on", on))).optBoolean("following", on)

    /** "Follow this show": notified only when this exact named show goes live. Returns the resulting state. */
    suspend fun followShow(showId: String, on: Boolean): Boolean =
        request(post("/api/spaces/$showId/follow", JSONObject().put("on", on))).optBoolean("following", on)

    /** Reminders whose show just went on air; each is returned once. */
    suspend fun dueReminders(): List<DueReminder> {
        val arr = request(get("/api/me/reminders?due=1")).optJSONArray("due") ?: return emptyList()
        return (0 until arr.length()).map { DueReminder.fromJson(arr.getJSONObject(it)) }
    }

    /** Register this device's FCM token for push delivery. Returns how many devices/browsers the account now has. */
    suspend fun registerDevice(token: String, appVersion: String): Int =
        request(
            post(
                "/api/push/device",
                JSONObject().put("token", token).put("platform", "android").put("appVersion", appVersion),
            )
        ).optInt("count", 0)

    /**
     * Forget this device's token, e.g. on log out. [cookie] lets the caller pass a cookie
     * snapshot taken before it clears the session, so this still reaches the server as that
     * session even though the clear can otherwise win the race with this request's dispatch.
     */
    suspend fun unregisterDevice(token: String, cookie: String? = null): Boolean =
        request(delete("/api/push/device", JSONObject().put("token", token), cookie)).optBoolean("removed", false)

    /** The Free/Plus/Pro comparison table and the viewer's own plan, for the Plans screen (issue #484). */
    suspend fun plans(): PlansInfo = PlansInfo.fromJson(request(get("/api/subscriptions/plans")))

    /**
     * Verify a Google Play purchase with the server right after Play Billing hands it to us —
     * the server checks it against the Android Publisher API, writes the shared plan, and
     * acknowledges it. Returns the plan now in effect.
     */
    suspend fun verifyPlayPurchase(purchaseToken: String): String =
        request(post("/api/subscriptions/play/verify", JSONObject().put("purchaseToken", purchaseToken))).optString("plan", "")

    /** Admin only: platform overview counts and the user list to moderate. 404s for non-admins. */
    suspend fun adminOverview(): AdminOverviewResponse =
        AdminOverviewResponse.fromJson(request(get("/api/admin/overview")))

    /**
     * The Admin screen's user list for a moderator: GET
     * /api/admin/overview 404s a moderator (its platform counts stay
     * admin-only), so AdminScreen/AdminView call this instead when that
     * happens, and render with no overview section.
     */
    suspend fun adminUsers(): AdminOverviewResponse =
        AdminOverviewResponse.fromJson(request(get("/api/admin/users")))

    /** Admin only: ban, unban or kick a user from the platform. */
    suspend fun adminAction(did: String, action: String, reason: String? = null) {
        val body = JSONObject().put("did", did).put("action", action)
        if (reason != null) body.put("reason", reason)
        request(post("/api/admin/users", body))
    }

    /** Absolute URL for a replay's audio. */
    fun absolute(path: String): String = if (path.startsWith("http")) path else "$baseUrl$path"

    /** Resolve DIDs to handles and avatars for the people in a room. */
    suspend fun users(identities: Collection<String>): List<UserSummary> {
        if (identities.isEmpty()) return emptyList()
        val q = java.net.URLEncoder.encode(identities.joinToString(","), "UTF-8")
        val arr = request(get("/api/users?identities=$q")).optJSONArray("users") ?: return emptyList()
        return (0 until arr.length()).map { UserSummary.fromJson(arr.getJSONObject(it)) }
    }

    private fun post(path: String, body: JSONObject): Request =
        Request.Builder().url("$baseUrl$path").post(body.toString().toRequestBody(jsonType)).withSession().build()

    private fun patch(path: String, body: JSONObject): Request =
        Request.Builder().url("$baseUrl$path").patch(body.toString().toRequestBody(jsonType)).withSession().build()

    private fun delete(path: String, body: JSONObject, cookie: String? = null): Request =
        Request.Builder().url("$baseUrl$path").delete(body.toString().toRequestBody(jsonType)).withSession(cookie).build()

    private fun get(path: String): Request =
        Request.Builder().url("$baseUrl$path").get().withSession().build()

    private fun Request.Builder.withSession(cookieOverride: String? = null): Request.Builder = apply {
        header("Accept", "application/json")
        header("Accept-Language", java.util.Locale.getDefault().toLanguageTag())
        (cookieOverride ?: session.cookieHeader())?.let { header("Cookie", it) }
    }

    private suspend fun request(req: Request): JSONObject =
        withContext(Dispatchers.IO) {
            val call = runCatching { client.newCall(req).execute() }.getOrElse { e ->
                Diagnostics.event("network_error", "${req.method} ${req.url.encodedPath}: ${e.message ?: e.javaClass.simpleName}")
                throw e
            }
            call.use { res ->
                val body = res.body.string()
                if (!res.isSuccessful) {
                    val err = runCatching { ApiError.fromJson(JSONObject(body)) }
                        .getOrDefault(ApiError("http_${res.code}"))
                    Diagnostics.event(
                        "api_error",
                        "${req.method} ${req.url.encodedPath} -> ${res.code} ${err.error}",
                        JSONObject().put("message", err.message ?: JSONObject.NULL),
                    )
                    throw ApiException(res.code, err.error, err.message, err.resetsAt)
                }
                JSONObject(body)
            }
        }
}
