import Foundation

/// The servers the app can be pointed at (issue #570). The build-time
/// default comes from Info.plist's `RabbleBaseURL` (set from
/// `RABBLE_BASE_URL` in project.yml); the user can switch between the two
/// known servers from the hidden switch on the About screen, and the choice
/// persists across launches.
enum RabbleServer {
    static let radio = URL(string: "https://rabble.radio")!
    static let rodeo = URL(string: "https://rabble.rodeo")!
    /// The choices the hidden switch offers.
    static let choices: [URL] = [radio, rodeo]

    private static let storageKey = "rabble.server.url"

    /// The user's persisted choice, if any. A stored value outside
    /// `choices` is ignored so a tampered or stale value can never point
    /// the app (and its session cookie) at an untrusted origin.
    static var chosen: URL? {
        get {
            guard let raw = UserDefaults.standard.string(forKey: storageKey),
                  let url = URL(string: raw),
                  choices.contains(url) else { return nil }
            return url
        }
        set {
            if let newValue {
                UserDefaults.standard.set(newValue.absoluteString, forKey: storageKey)
            } else {
                UserDefaults.standard.removeObject(forKey: storageKey)
            }
        }
    }

    /// The build-time default from Info.plist, falling back to production.
    static var buildDefault: URL {
        guard let raw = Bundle.main.object(forInfoDictionaryKey: "RabbleBaseURL") as? String,
              let url = URL(string: raw) else { return radio }
        return url
    }

    /// The server the app talks to: the user's choice, else the build default.
    static var active: URL { chosen ?? buildDefault }

    /// The host of a server URL, for display ("rabble.rodeo").
    static func host(of url: URL) -> String {
        url.host ?? url.absoluteString
    }
}
