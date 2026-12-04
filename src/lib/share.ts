export function buildBlueskyShareHref(shareableUrl: string, title: string): string {
  return `https://bsky.app/intent/compose?text=${encodeURIComponent(
    `Tune in to my show on Rabble Radio: ${title}\n${shareableUrl}`
  )}`;
}

/**
 * Record a share tap server-side (POST /api/spaces/[id]/shares), best-effort:
 * the Bluesky intent link or clipboard copy already happened, so a failure
 * here never blocks the user-visible action, just the show's share count
 * (issue #458).
 */
export function beaconShare(spaceId: string, kind: 'intent' | 'copy_link'): void {
  void fetch(`/api/spaces/${encodeURIComponent(spaceId)}/shares`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind }),
  }).catch(() => undefined);
}
