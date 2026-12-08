package radio.rabble.android.data

/**
 * Who may join a show (issue #331, multi-select issue #675). Mirrors
 * src/lib/audience.ts: the audience is "public" (anyone) or a comma-joined,
 * OR'd set of "followers" (people who follow the host), "following" (people
 * the host follows) and "invited" (the DIDs the host named), stored
 * canonically in that order.
 */

/** The restricted audience modes, in canonical storage order. */
val AUDIENCE_MODES = listOf("followers", "following", "invited")

/** The selected restricted modes of a stored audience, in canonical order;
 *  empty for "public". Unknown parts (a value a newer version wrote) are
 *  ignored, like the web's audienceModes. */
fun audienceModes(audience: String): List<String> {
    if (audience == "public") return emptyList()
    val parts = audience.split(',').toSet()
    return AUDIENCE_MODES.filter { it in parts }
}

/** The canonical stored string for a set of modes: sorted, de-duplicated,
 *  "public" for an empty set. */
fun encodeAudienceModes(modes: Collection<String>): String {
    val ordered = AUDIENCE_MODES.filter { it in modes }
    return if (ordered.isEmpty()) "public" else ordered.joinToString(",")
}

/** Whether [audience] has [mode] among its OR'd set (false for "public"). */
fun audienceHasMode(audience: String, mode: String): Boolean =
    audienceModes(audience).contains(mode)

/**
 * The audience string after tapping [mode] in the "Who can join" picker:
 * "public" (the exclusive "Everyone") clears everything, a restricted mode
 * is toggled in or out of the OR'd set.
 */
fun audienceToggled(audience: String, mode: String): String {
    if (mode == "public") return "public"
    val modes = audienceModes(audience).toMutableList()
    if (!modes.remove(mode)) modes.add(mode)
    return encodeAudienceModes(modes)
}
