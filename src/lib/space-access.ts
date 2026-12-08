// src/lib/space-access.ts
//
// The single audience/block gate every route that resolves a show by id or
// slug applies before answering (issue #722), and the single place those
// routes resolve and gate a show (resolveGatedSpace, issue #790).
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

import {
  canJoinRestrictedSpace,
  isRestrictedAudience,
  SPACE_AUDIENCE,
} from '@/lib/audience';
import { isShowHost } from '@/lib/cohosts';
import { getSpaceById, getSpaceBySlug, type SpaceWithHost } from '@/lib/spaces';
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

/**
 * A fixed stand-in the gate is run against when the requested show does not
 * exist (issue #790). Its audience is a single restricted mode so the dummy
 * pays the same gate queries a gated viewer pays for a typical restricted
 * show.
 */
const GATE_COST_DUMMY: { id: string; hostId: string; audience: string } = {
  id: '00000000-0000-4000-8000-000000000000',
  hostId: '00000000-0000-4000-8000-000000000000',
  audience: SPACE_AUDIENCE.INVITED,
};

export interface GatedSpaceResolution {
  /** The resolved show, or null when no such show exists. */
  space: SpaceWithHost | null;
  /** Whether the viewer may access it; false when the show is missing. */
  allowed: boolean;
}

/**
 * Resolve a show by id or slug and apply the access gate in one step,
 * issuing the same D1 round trips whether or not the show exists
 * (issue #790): both lookups always run, and a missing show pays the gate's
 * queries against a fixed dummy, so a 404 for a missing show and a 404 for a
 * gated one cost the caller the same — the response time can no longer
 * confirm the show exists.
 *
 * `allowed` is false both when the show is missing and when the viewer fails
 * the gate; routes answer 404 for either.
 */
export async function resolveGatedSpace(
  identifier: string,
  viewerDid: string | null
): Promise<GatedSpaceResolution> {
  // Both lookups always run (in parallel), so a hit by id and a miss cost the
  // caller the same round trips.
  const [byId, bySlug] = await Promise.all([
    getSpaceById(identifier),
    getSpaceBySlug(identifier),
  ]);
  const space = byId ?? bySlug;
  if (space) {
    return { space, allowed: await canAccessSpace(space, viewerDid) };
  }
  // No such show: pay the gate's cost against a fixed dummy so a missing show
  // costs the caller what a gated one would. The flow mirrors canAccessSpace
  // (block check first, audience gate second) so a blocked viewer pays the
  // same either way. A signed-out viewer pays nothing extra, matching the
  // real gate, which runs no queries for them.
  if (viewerDid) {
    if (!(await isBlocked(GATE_COST_DUMMY.id, viewerDid))) {
      await canJoinRestrictedSpace(GATE_COST_DUMMY, viewerDid);
    }
  }
  return { space: null, allowed: false };
}
