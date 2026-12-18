import Foundation

struct APIError: LocalizedError {
    let status: Int
    let code: String
    let message: String?
    var errorDescription: String? { message ?? code }
}

/// Header POST /api/crashes checks against the server's CRASH_REPORT_SECRET.
private let crashSecretHeader = "X-Rabble-App-Secret"

/// Thin client for the rabble.radio JSON API. Session cookies come from
/// HTTPCookieStorage, where SessionStore puts them after the web sign-in.
final class RabbleAPI {
    let baseURL: URL
    private let http: URLSession
    private let decoder = JSONDecoder()

    init(baseURL: URL, session: SessionStore) {
        self.baseURL = baseURL
        let config = URLSessionConfiguration.default
        config.httpCookieStorage = HTTPCookieStorage.shared
        config.httpShouldSetCookies = true
        config.timeoutIntervalForRequest = 30
        http = URLSession(configuration: config)
    }

    /// The app's UI language: the device locale's primary language code
    /// ("ja", "en", …). Sent on list calls so the server scopes them to it,
    /// and on show creation so the server sets the new show's language from
    /// it. A language the server doesn't support is ignored there, where the
    /// Accept-Language header URLSession adds takes over.
    private var appLocale: String {
        Locale.current.language.languageCode?.identifier ?? "en"
    }

    func listShows() async throws -> [Show] {
        var comps = URLComponents(url: baseURL.appending(path: "/api/spaces"), resolvingAgainstBaseURL: false)!
        comps.queryItems = [URLQueryItem(name: "locale", value: appLocale)]
        return try await request(SpacesResponse.self, url: comps.url!).spaces
    }

    func stations() async throws -> [Station] {
        Station.group(try await listShows())
    }

    func shows(forStation tag: String) async throws -> [Show] {
        try await listShows().filter { $0.tags.contains(tag) }
    }

    func show(id: String) async throws -> Show {
        try await request(ShowEnvelope.self, path: "/api/spaces/\(id)").space
    }

    /// Open a show for a new session and land the caller in it as host, off
    /// air. Without `showId` the server reopens the host's default show (or
    /// creates it the first time); with one it reopens that show.
    func startShow(showId: String? = nil) async throws -> Show {
        var body: [String: Any] = ["startNow": true, "locale": appLocale]
        if let showId { body["spaceId"] = showId }
        return try await request(ShowEnvelope.self, path: "/api/spaces", method: "POST", json: body).space
    }

    /// The signed-in user's hosted and joined shows.
    func myShows() async throws -> MyShows {
        try await request(MyShows.self, path: "/api/me/shows")
    }

    /// A host's own public page: profile, shows, episodes and stations.
    func hostPage(hostDid: String) async throws -> HostPage {
        var comps = URLComponents(url: baseURL.appending(path: "/api/hosts/\(hostDid)"), resolvingAgainstBaseURL: false)!
        comps.queryItems = [URLQueryItem(name: "locale", value: appLocale)]
        return try await request(HostPage.self, url: comps.url!)
    }

    /// Host only: delete a whole show, its recordings and S3 objects.
    func deleteShow(id: String) async throws {
        _ = try await raw(path: "/api/spaces/\(id)", method: "DELETE", json: nil)
    }

    /// Host only: delete one recording; a published one leaves the podcast feed immediately.
    func deleteRecording(id: String) async throws {
        _ = try await raw(path: "/api/recordings/\(id)", method: "DELETE", json: nil)
    }

    /// Host only: go on air (start broadcasting + recording) or off air.
    /// `reason` is sent only when ending the show (`"duration_limit"` when
    /// the host's own client ends it for reaching its duration cap) and is
    /// omitted for a normal manual end.
    func setOnAir(showId: String, onAir: Bool, reason: String? = nil) async throws -> OnAirResponse {
        var body: [String: Any] = ["action": onAir ? "start" : "end"]
        if let reason { body["reason"] = reason }
        return try await request(OnAirResponse.self, path: "/api/spaces/\(showId)/live", method: "POST", json: body)
    }

    /// Create a show (mirrors the web's CreateSpaceForm). With `scheduledAt`
    /// the show is scheduled (always public); otherwise it starts now and the
    /// caller can navigate straight into the room. `audience`/`inviteDids`
    /// only apply to a show starting now.
    func createShow(title: String? = nil,
                    tags: [String] = [],
                    audience: String = "public",
                    inviteDids: [Invitee] = [],
                    coHostDids: [Invitee] = [],
                    scheduledAt: Date? = nil) async throws -> Show {
        var body: [String: Any] = ["tags": tags, "locale": appLocale]
        if let title, !title.isEmpty { body["title"] = title }
        if !coHostDids.isEmpty { body["coHostDids"] = Self.inviteDidsPayload(coHostDids) }
        if let scheduledAt {
            body["scheduledAt"] = ISO8601DateFormatter().string(from: scheduledAt)
        } else {
            body["startNow"] = true
            body["audience"] = audience
            if Audience.hasMode("invited", in: audience) {
                body["inviteDids"] = Self.inviteDidsPayload(inviteDids)
            }
        }
        return try await request(ShowEnvelope.self, path: "/api/spaces", method: "POST", json: body).space
    }

    /// The inviteDids wire shape: [{did, handle?}].
    private static func inviteDidsPayload(_ invitees: [Invitee]) -> [[String: Any]] {
        invitees.map { entry in
            var entryBody: [String: Any] = ["did": entry.did]
            if let handle = entry.handle { entryBody["handle"] = handle }
            return entryBody
        }
    }

    /// Host only: set the pre-show music mood (nil for silence).
    func setMusicMood(showId: String, mood: String?) async throws -> Show {
        let body: [String: Any] = ["musicMood": mood ?? NSNull()]
        return try await request(ShowEnvelope.self, path: "/api/spaces/\(showId)", method: "PATCH", json: body).space
    }

    /// Host only: move music on/off the stage while live, without changing the mood.
    func setMusicOnStage(showId: String, onStage: Bool) async throws -> Show {
        try await request(ShowEnvelope.self, path: "/api/spaces/\(showId)", method: "PATCH", json: ["musicOnStage": onStage]).space
    }

    /// nil when there is no valid session.
    func me() async throws -> Me? {
        do {
            return try await request(Me.self, path: "/api/me")
        } catch let error as APIError where error.status == 401 || error.status == 404 {
            return nil
        }
    }

    func join(showId: String) async throws -> JoinResponse {
        try await request(JoinResponse.self, path: "/api/spaces/\(showId)/join", method: "POST", json: [:])
    }

    /// The caller's stage status: pending invite, on-stage flag, on-air flag.
    func stageStatus(showId: String) async throws -> StageStatus {
        try await request(StageStatus.self, path: "/api/spaces/\(showId)/stage")
    }

    /// Stage actions. `accept` and `leave` return a fresh LiveKit token with the
    /// new role; the room must be reconnected with it.
    func stageAction(showId: String, action: String) async throws -> StageActionResponse {
        try await request(StageActionResponse.self, path: "/api/spaces/\(showId)/stage", method: "POST", json: ["action": action])
    }

    /// Host only: invite a listener onto the stage. Mirrors the web host's POST /api/spaces/{id}/stage with action "invite".
    func invite(showId: String, identity: String) async throws {
        _ = try await request(StageActionResponse.self, path: "/api/spaces/\(showId)/stage", method: "POST", json: ["action": "invite", "targetIdentity": identity])
    }

    /// Host only: block a listener. `scope` is `"show"` (block
    /// them from this show only) or `"network"` (also block them on Bluesky /
    /// all AT apps, by writing an `app.bsky.graph.block` record server-side).
    /// Mirrors the web host's block dialog; the server validates
    /// the scope and kicks the listener from the room.
    func block(showId: String, identity: String, scope: String) async throws {
        _ = try await request(StageActionResponse.self, path: "/api/spaces/\(showId)/stage", method: "POST",
                              json: ["action": "block", "targetIdentity": identity, "scope": scope])
    }

    /// Record a reaction; the server counts it and broadcasts it to the room with our profile.
    func react(showId: String, emoji: String) async throws {
        _ = try await raw(path: "/api/spaces/\(showId)/reactions", method: "POST", json: ["emoji": emoji])
    }

    /// Report the set of signed-in participants currently speaking (issue
    /// #1060): the server appends it to the show's speaker timeline, which
    /// the transcript is later aligned to. Best-effort — the caller swallows
    /// failures, as a failed report must never surface to the user.
    func reportActiveSpeakers(showId: String, speakers: [String]) async throws {
        _ = try await raw(path: "/api/spaces/\(showId)/active-speakers", method: "POST", json: ["speakers": speakers])
    }

    /// Send a problem report. Works signed out. `context` is the Diagnostics
    /// capture; the server adds the session user and User-Agent.
    func sendFeedback(message: String, category: String, showId: String?, context: [String: Any]) async throws {
        var body: [String: Any] = [
            "message": message,
            "category": category,
            "platform": "ios",
            "appVersion": Diagnostics.appVersion,
            "page": Diagnostics.screen,
            "context": context,
        ]
        if let showId { body["spaceId"] = showId }
        _ = try await raw(path: "/api/feedback", method: "POST", json: body)
    }

    /// Send a crash report persisted by `CrashReporter` on a previous
    /// launch. Works signed out; fire-and-forget, same as `sendFeedback`.
    func reportCrash(exceptionClass: String, message: String, stack: String, osVersion: String, device: String, screen: String) async throws {
        let body: [String: Any] = [
            "platform": "ios",
            "message": message,
            "exceptionClass": exceptionClass,
            "stack": stack,
            "appVersion": Diagnostics.appVersion,
            "osVersion": osVersion,
            "device": device,
            "screen": screen,
            "fatal": true,
        ]
        let secret = Bundle.main.object(forInfoDictionaryKey: "RabbleCrashSecret") as? String ?? ""
        let headers: [String: String] = secret.isEmpty ? [:] : [crashSecretHeader: secret]
        _ = try await raw(path: "/api/crashes", method: "POST", json: body, headers: headers)
    }

    /// "Notify me" on a show that is off air. Returns the resulting state.
    func remind(showId: String, on: Bool) async throws -> Bool {
        try await request(RemindResponse.self, path: "/api/spaces/\(showId)/remind", method: "POST", json: ["on": on]).reminded ?? on
    }

    /// "Follow this host" for every show they go live on, not just one. Returns the resulting state.
    func followHost(hostDid: String, on: Bool) async throws -> Bool {
        try await request(FollowResponse.self, path: "/api/hosts/\(hostDid)/follow", method: "POST", json: ["on": on]).following ?? on
    }

    /// "Follow this show": notified only when this exact named show goes live. Returns the resulting state.
    func followShow(showId: String, on: Bool) async throws -> Bool {
        try await request(FollowResponse.self, path: "/api/spaces/\(showId)/follow", method: "POST", json: ["on": on]).following ?? on
    }

    /// Reminders whose show just went on air; each is returned once.
    func dueReminders() async throws -> [DueReminder] {
        try await request(DueRemindersResponse.self, path: "/api/me/reminders?due=1").due
    }

    /// Register this device's FCM token for push. Returns how many devices the account now has.
    @discardableResult
    func registerDevice(token: String, platform: String, appVersion: String?) async throws -> Int {
        var body: [String: Any] = ["token": token, "platform": platform]
        if let appVersion { body["appVersion"] = appVersion }
        return try await request(DeviceRegistrationResponse.self, path: "/api/push/device", method: "POST", json: body).count
    }

    /// Forget a device's FCM token. Call this before the session cookie is cleared on log out: the route is signed-in only.
    func unregisterDevice(token: String) async throws {
        _ = try await raw(path: "/api/push/device", method: "DELETE", json: ["token": token])
    }

    /// Admin only: platform overview counts and the user list to moderate. 404s for non-admins.
    func adminOverview() async throws -> AdminOverviewResponse {
        try await request(AdminOverviewResponse.self, path: "/api/admin/overview")
    }

    /// The Admin screen's user list for a moderator:
    /// `adminOverview()` 404s a moderator (its platform counts stay
    /// admin-only), so `AdminView` calls this instead when that happens,
    /// and renders with no overview section. `overview` in the decoded
    /// response is always nil here.
    func adminUsers() async throws -> AdminOverviewResponse {
        try await request(AdminOverviewResponse.self, path: "/api/admin/users")
    }

    /// Admin only: ban, unban or kick a user from the platform.
    func adminAction(did: String, action: String, reason: String? = nil) async throws {
        var body: [String: Any] = ["did": did, "action": action]
        if let reason { body["reason"] = reason }
        _ = try await raw(path: "/api/admin/users", method: "POST", json: body)
    }

    /// Plan limits, display names and the viewer's current plan (the Plans
    /// screen). Works signed out too.
    func subscriptionStatus() async throws -> SubscriptionStatusResponse {
        try await request(SubscriptionStatusResponse.self, path: "/api/subscriptions/status")
    }

    /// A fresh UUID to set as a StoreKit 2 purchase's `appAccountToken`,
    /// so the server can map the transaction it later
    /// verifies back to this signed-in account.
    func appStoreAccountToken() async throws -> String {
        try await request(AppStoreAccountTokenResponse.self, path: "/api/subscriptions/app-store/token", method: "POST", json: [:]).token
    }

    /// Send a StoreKit 2 transaction's signed JWS representation after a
    /// purchase or restore, so the server can verify it and update the
    /// shared plan.
    func verifyAppStoreTransaction(signedTransaction: String) async throws {
        _ = try await raw(path: "/api/subscriptions/app-store/verify", method: "POST", json: ["signedTransaction": signedTransaction])
    }

    /// Absolute URL for a server-relative path such as a replay's audio.
    func absolute(_ path: String) -> URL {
        if path.hasPrefix("http"), let url = URL(string: path) { return url }
        return baseURL.appending(path: path)
    }

    /// Free-text search against GET /api/search: shows whose title,
    /// description, host handle/display name or tags match the query.
    func search(query: String) async throws -> [Show] {
        var comps = URLComponents(url: baseURL.appending(path: "/api/search"), resolvingAgainstBaseURL: false)!
        comps.queryItems = [
            URLQueryItem(name: "q", value: query),
            URLQueryItem(name: "locale", value: appLocale),
        ]
        return try await request(SpacesResponse.self, url: comps.url!).spaces
    }

    /// Resolve DIDs to handles and avatars for the people in a room.
    func users(identities: [String]) async throws -> [UserSummary] {
        if identities.isEmpty { return [] }
        var comps = URLComponents(url: baseURL.appending(path: "/api/users"), resolvingAgainstBaseURL: false)!
        comps.queryItems = [URLQueryItem(name: "identities", value: identities.joined(separator: ","))]
        return try await request(UsersResponse.self, url: comps.url!).users
    }

    private func request<T: Decodable>(_ type: T.Type, path: String, method: String = "GET", json: [String: Any]? = nil) async throws -> T {
        try await request(type, url: baseURL.appending(path: path), method: method, json: json)
    }

    private func request<T: Decodable>(_ type: T.Type, url: URL, method: String = "GET", json: [String: Any]? = nil) async throws -> T {
        let data = try await raw(url: url, method: method, json: json)
        do {
            return try decoder.decode(T.self, from: data)
        } catch {
            Diagnostics.event("decode_error", "\(method) \(url.path): \(error)")
            throw error
        }
    }

    @discardableResult
    private func raw(path: String, method: String, json: [String: Any]?, headers: [String: String] = [:]) async throws -> Data {
        try await raw(url: baseURL.appending(path: path), method: method, json: json, headers: headers)
    }

    private func raw(url: URL, method: String, json: [String: Any]?, headers: [String: String] = [:]) async throws -> Data {
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        for (name, value) in headers { req.setValue(value, forHTTPHeaderField: name) }
        if let json {
            req.httpBody = try JSONSerialization.data(withJSONObject: json)
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await http.data(for: req)
        } catch {
            Diagnostics.event("network_error", "\(method) \(url.path): \(error.localizedDescription)")
            throw error
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let err = (try? decoder.decode(APIErrorBody.self, from: data)) ?? APIErrorBody(error: "http_\(status)")
            Diagnostics.event("api_error", "\(method) \(url.path) -> \(status) \(err.error)", extra: ["message": err.message ?? NSNull()])
            throw APIError(status: status, code: err.error, message: err.message)
        }
        return data
    }
}

/// One account from Bluesky's public typeahead endpoint, or an empty list
/// for a blank query. Mirrors src/lib/bluesky-typeahead.ts; the endpoint is
/// public and needs no auth, so this goes straight to public.api.bsky.app
/// rather than through the API base URL.
func searchActorsTypeahead(_ query: String, limit: Int = 6) async throws -> [ActorSuggestion] {
    var q = query.trimmingCharacters(in: .whitespacesAndNewlines)
    if q.hasPrefix("@") { q.removeFirst() }
    guard !q.isEmpty else { return [] }
    var comps = URLComponents()
    comps.scheme = "https"
    comps.host = "public.api.bsky.app"
    comps.path = "/xrpc/app.bsky.actor.searchActorsTypeahead"
    comps.queryItems = [
        URLQueryItem(name: "q", value: q),
        URLQueryItem(name: "limit", value: String(limit)),
    ]
    guard let url = comps.url else { return [] }
    var request = URLRequest(url: url)
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    let (data, response) = try await URLSession.shared.data(for: request)
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    guard (200..<300).contains(status) else {
        throw APIError(status: status, code: "typeahead_failed", message: nil)
    }
    // Lenient per-entry decode: skip malformed actors instead of failing the
    // whole search, like the web's typeahead does.
    struct Response: Decodable {
        struct Actor: Decodable {
            var did: String?
            var handle: String?
            var displayName: String?
            var avatar: String?
        }
        var actors: [Actor]?
    }
    let body = try JSONDecoder().decode(Response.self, from: data)
    return (body.actors ?? []).compactMap { actor in
        guard let did = actor.did, let handle = actor.handle, handle != "handle.invalid" else { return nil }
        let name = actor.displayName?.trimmingCharacters(in: .whitespaces)
        return ActorSuggestion(
            did: did,
            handle: handle,
            displayName: (name?.isEmpty == false) ? name : nil,
            avatar: actor.avatar
        )
    }
}
