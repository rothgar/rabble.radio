/// Who may join a show (issue #331, multi-select issue #675). Mirrors
/// src/lib/audience.ts: the audience is "public" (anyone) or a
/// comma-joined, OR'd set of "followers" (people who follow the host),
/// "following" (people the host follows) and "invited" (the DIDs the host
/// named), stored canonically in that order.
enum Audience {
    /// The restricted audience modes, in canonical storage order.
    static let modes = ["followers", "following", "invited"]

    /// The selected restricted modes of a stored audience, in canonical
    /// order; empty for "public". Unknown parts (a value a newer version
    /// wrote) are ignored, like the web's audienceModes.
    static func selectedModes(in audience: String) -> [String] {
        guard audience != "public" else { return [] }
        let parts = Set(audience.split(separator: ",").map(String.init))
        return modes.filter { parts.contains($0) }
    }

    /// The canonical stored string for a set of modes: sorted, de-duplicated,
    /// "public" for an empty set.
    static func encode(_ modes: some Collection<String>) -> String {
        let set = Set(modes)
        let ordered = Self.modes.filter { set.contains($0) }
        return ordered.isEmpty ? "public" : ordered.joined(separator: ",")
    }

    /// Whether `audience` has `mode` among its OR'd set (false for "public").
    static func hasMode(_ mode: String, in audience: String) -> Bool {
        selectedModes(in: audience).contains(mode)
    }

    /// The audience string after tapping `mode` in the "Who can join"
    /// picker: "public" (the exclusive "Everyone") clears everything, a
    /// restricted mode is toggled in or out of the OR'd set.
    static func toggled(_ audience: String, _ mode: String) -> String {
        if mode == "public" { return "public" }
        var modes = selectedModes(in: audience)
        if let i = modes.firstIndex(of: mode) {
            modes.remove(at: i)
        } else {
            modes.append(mode)
        }
        return encode(modes)
    }
}
