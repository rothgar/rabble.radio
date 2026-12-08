// src/lib/space-access.ts
//
// The single audience/block gate every route that resolves a show by id or
// slug applies before answering (issue #722).
//
// A viewer may access a show when they are its host, or — if not — they are
// not blocked by the host and, for a restricted show, they clear the audience
// gate (src/lib/audience.ts). A blocked listener is refused even on a public
// show: blocking is the host saying "no" to that person, not just to a
// restricted room, so a blocked listener must not be able to read, react to,
// remind on, follow, like, share, or stage a show either.
//
// Every route that resolves a show by id or slug answers 404 for a viewer who
// fails this check, the same as GET /api/spaces/[id].

import { canJoinRestrictedSpace, isRestrictedAudience } from '@/lib/audience';
import { isShowHost } from '@/lib/cohosts';
import { isBlocked } from '@/lib/stage';

/**
 * Whether `viewerDid` may access `space` — read its details or act on it
 * (react, remind, follow, like, share, use the stage). The host always may.
 * Otherwise the viewer must not be blocked by the host and, for a restricted
 * show, must clear the audience gate. An anonymous viewer (null) may only
 * reach a public show.
 */
export async function canAccessSpace(
  space: { id: string; hostId: string; audience: string },
  viewerDid: string | null
): Promise<boolean> {
  if (viewerDid && viewerDid === space.hostId) return true;
  if (!viewerDid) return !isRestrictedAudience(space.audience);
  if (await isBlocked(space.id, viewerDid)) return false;
  if (!isRestrictedAudience(space.audience)) return true;
  return canJoinRestrictedSpace(space, viewerDid);
}

/**
 * Whether `viewerDid` may see the co-host roster of `space` (GET
 * /api/spaces/[id]/cohosts). This is {@link canAccessSpace} plus the co-host
 * case: an accepted co-host sees the roster even on a restricted show,
 * mirroring the join route (issue #682). The block-first ordering and the
 * owner-always-allowed rule of {@link canAccessSpace} are preserved, so a
 * blocked viewer is refused even if they are a co-host.
 */
export async function canAccessSpaceOrHost(
  space: { id: string; hostId: string; audience: string },
  viewerDid: string | null
): Promise<boolean> {
  if (await canAccessSpace(space, viewerDid)) return true;
  if (!viewerDid) return false;
  if (await isBlocked(space.id, viewerDid)) return false;
  return isShowHost(space, viewerDid);
}
