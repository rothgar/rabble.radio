import Foundation

/// The host's weekly show allowance (issue #479/#518), mirrors
/// WeeklyShowUsageInfo from GET /api/me. A nil `limit` is unlimited.
/// Lives in RabbleShared rather than Data/Models.swift so RabbleUITests can
/// exercise its `Decodable` parsing directly, without the rest of the app.
struct WeeklyShowUsage: Decodable, Hashable {
    var limit: Int?
    var used: Int = 0
    var resetsAt: String?

    enum CodingKeys: String, CodingKey { case limit, used, resetsAt }

    init(limit: Int? = nil, used: Int = 0, resetsAt: String? = nil) {
        self.limit = limit
        self.used = used
        self.resetsAt = resetsAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        limit = (try? c.decodeIfPresent(Int.self, forKey: .limit)) ?? nil
        used = (try? c.decodeIfPresent(Int.self, forKey: .used)) ?? 0
        resetsAt = (try? c.decodeIfPresent(String.self, forKey: .resetsAt)) ?? nil
    }

    /// Always false when unlimited, mirroring atWeeklyShowLimit in src/lib/weekly-show-limit.ts.
    var atLimit: Bool { limit.map { used >= $0 } ?? false }
    /// Nil when unlimited.
    var showsLeft: Int? { limit.map { max(0, $0 - used) } }
}
