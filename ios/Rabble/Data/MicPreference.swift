import Foundation

/// The host's last deliberate mic choice, persisted locally so joining a show
/// doesn't auto-unmute every time (issue #449; the mobile analog of web's
/// `rabble-mic`, `src/lib/mic-preference.ts`).
enum MicPreference {
    static let storageKey = "micEnabled"

    static var enabled: Bool {
        get { UserDefaults.standard.object(forKey: storageKey) as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: storageKey) }
    }
}
