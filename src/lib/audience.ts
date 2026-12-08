// src/lib/audience.ts
//
// Who may join a restricted show (issue #331, multi-select issue #675). A
// show's `audience` is "public" (anyone, the default) or a comma-joined,
// OR'd set of "followers" (people who follow the host on Bluesky),
// "following" (people the host follows) and "invited" (the DIDs the host
// named, in ShowInvite) — e.g. "followers,invited" admits a viewer who
// clears either gate. Stored canonically in that order
// (FOLLOWERS,FOLLOWING,INVITED); `normalizeAudience` re-sorts and
// de-duplicates whatever a caller sends. Anonymous listeners are never
// admitted to a non-"public" show (enforced by the join route, not here).
// Follow checks reuse getFollowedDids (src/lib/follows.ts), the same
// cached, budgeted lookup the home page uses: "followers" asks whether the
// viewer follows the host, "following" asks the reverse.

import { prisma } from '@/lib/db';
import { getFollowedDids } from '@/lib/follows';
import { BIND_CHUNK_SIZE, chunk } from '@/lib/bind-limit';
import { logger } from '@/lib/logger';
import type { ShowInviteEntry } from '@/types';

/** Each ShowInvite row binds 3 params (spaceId, did, handle); stay under
 *  D1's per-statement bind limit on a `createMany` the same way
 *  host-follows.ts/show-follows.ts/push.ts chunk their own multi-row writes. */
const INVITE_CHUNK_SIZE = Math.floor(BIND_CHUNK_SIZE / 3);

export const SPACE_AUDIENCE = {
  PUBLIC: 'public',
  FOLLOWERS: 'followers',
  FOLLOWING: 'following',
  INVITED: 'invited',
} as const;
export type SpaceAudience = (typeof SPACE_AUDIENCE)[keyof typeof SPACE_AUDIENCE];

/** The modes that can be OR'd together; canonical storage order. */
const RESTRICTED_MODES = [
  SPACE_AUDIENCE.FOLLOWERS,
  SPACE_AUDIENCE.FOLLOWING,
  SPACE_AUDIENCE.INVITED,
] as const;

/** A stored `audience` string's selected modes, in canonical order; empty
 *  for "public". */
export function audienceModes(audience: string): SpaceAudience[] {
  if (audience === SPACE_AUDIENCE.PUBLIC) return [];
  const parts = new Set(audience.split(','));
  return RESTRICTED_MODES.filter((mode) => parts.has(mode));
}

/** The canonical stored string for a set of modes: sorted, de-duplicated,
 *  "public" for an empty set. */
export function encodeAudienceModes(modes: readonly string[]): string {
  const set = new Set(modes);
  const ordered = RESTRICTED_MODES.filter((mode) => set.has(mode));
  return ordered.length > 0 ? ordered.join(',') : SPACE_AUDIENCE.PUBLIC;
}

/** Re-sort and de-duplicate whatever a caller sent into the canonical
 *  stored form. Assumes `isValidAudience` already passed. */
export function normalizeAudience(audience: string): string {
  return encodeAudienceModes(audienceModes(audience));
}

/** Whether `audience` has `mode` among its OR'd set (false for "public"). */
export function audienceHasMode(audience: string, mode: SpaceAudience): boolean {
  return audienceModes(audience).includes(mode);
}

/** True for "public", or a non-empty, de-duplicated, comma-joined set of
 *  "followers"/"following"/"invited" in any order. */
export function isValidAudience(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value === SPACE_AUDIENCE.PUBLIC) return true;
  const parts = value.split(',');
  if (new Set(parts).size !== parts.length) return false;
  return parts.every((part) => (RESTRICTED_MODES as readonly string[]).includes(part));
}

/** True for anything other than the default, unrestricted audience. */
export function isRestrictedAudience(audience: string): boolean {
  return audience !== SPACE_AUDIENCE.PUBLIC;
}

/** A DID, loosely: `did:<method>:<id>`, capped at a sane length. */
const DID_PATTERN = /^did:[a-zA-Z0-9]+:[A-Za-z0-9._:%-]{1,2048}$/;

export function isValidDidString(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 2048 && DID_PATTERN.test(value);
}

/** The host's named allowlist for an "invited" show, oldest first. */
export async function listShowInvites(spaceId: string): Promise<ShowInviteEntry[]> {
  return prisma.showInvite.findMany({
    where: { spaceId },
    orderBy: { createdAt: 'asc' },
    select: { did: true, handle: true },
  });
}

/** Maximum number of DIDs a host can name on one show's invite list. */
export const MAX_SHOW_INVITES = 500;

/**
 * Replace a show's invite allowlist as a set — the same replace-on-PATCH
 * shape `updateSpace` uses for tags. De-duplicated by DID (first handle
 * seen wins) and capped at MAX_SHOW_INVITES.
 */
export async function setShowInvites(
  spaceId: string,
  entries: Array<{ did: string; handle?: string | null }>
): Promise<void> {
  const seen = new Set<string>();
  const deduped: ShowInviteEntry[] = [];
  for (const entry of entries) {
    if (seen.has(entry.did) || deduped.length >= MAX_SHOW_INVITES) continue;
    seen.add(entry.did);
    deduped.push({ did: entry.did, handle: entry.handle ?? null });
  }
  await prisma.showInvite.deleteMany({ where: { spaceId } });
  for (const batch of chunk(deduped, INVITE_CHUNK_SIZE)) {
    await prisma.showInvite.createMany({
      data: batch.map((e) => ({ spaceId, did: e.did, handle: e.handle })),
    });
  }
}

/**
 * How many per-viewer follow lookups a fan-out may have in flight at once
 * (issue #756). "followers" mode is inherently one getFollowedDids per
 * viewer, so a 150-reminder fan-out used to serialise 150 of them — each on
 * its own FOLLOWS_BUDGET_MS network budget — inside the awaited go-live
 * request. Capping the concurrency bounds that worst case to
 * ceil(N / FANOUT_FOLLOW_CHECK_CONCURRENCY) budgets instead of N.
 */
const FANOUT_FOLLOW_CHECK_CONCURRENCY = 8;

/**
 * Batched form of {@link canJoinRestrictedSpace} for fan-outs (issue
 * #756): decides the same gate for many viewers at once so a go-live
 * fan-out can batch its reads instead of doing one round-trip per
 * recipient inside the awaited request:
 *
 * - "invited" is one `findMany` over the show's invite list, not one
 *   `findUnique` per recipient;
 * - "following" is one `getFollowedDids(hostId)` shared by every viewer,
 *   not one per recipient;
 * - "followers" is inherently per-viewer (each viewer's own follow list),
 *   but the lookups run with capped concurrency instead of one awaited
 *   call after another.
 *
 * A viewer is admitted when they clear ANY of the show's OR'd modes.
 * Fails closed like canJoinRestrictedSpace: an audience naming no mode this
 * build recognises (issue #740) admits nobody.
 */
export async function canJoinRestrictedSpaceBatched(
  space: { id: string; hostId: string; audience: string },
  viewerDids: string[]
): Promise<Set<string>> {
  const admitted = new Set<string>();
  if (viewerDids.length === 0) return admitted;
  const modes = audienceModes(space.audience);
  if (modes.length === 0) {
    logger.warn('audience.unrecognized_mode', { spaceId: space.id, audience: space.audience });
    return admitted;
  }
  // Reads shared by every viewer, hoisted out of the per-viewer loop: the
  // host's follow list is one fetch no matter how many viewers are checked,
  // and the invite allowlist is one query, not one point lookup a viewer.
  const hostFollows = modes.includes(SPACE_AUDIENCE.FOLLOWING)
    ? await getFollowedDids(space.hostId)
    : null;
  const invited = modes.includes(SPACE_AUDIENCE.INVITED)
    ? new Set(
        (
          await prisma.showInvite.findMany({
            where: { spaceId: space.id },
            select: { did: true },
          })
        ).map((row) => row.did)
      )
    : null;
  const checkFollowers = modes.includes(SPACE_AUDIENCE.FOLLOWERS);
  for (const batch of chunk(viewerDids, FANOUT_FOLLOW_CHECK_CONCURRENCY)) {
    await Promise.all(
      batch.map(async (did) => {
        if (checkFollowers) {
          const followed = await getFollowedDids(did);
          if (followed.has(space.hostId)) {
            admitted.add(did);
            return;
          }
        }
        if (hostFollows?.has(did)) {
          admitted.add(did);
          return;
        }
        if (invited?.has(did)) admitted.add(did);
      })
    );
  }
  return admitted;
}

/**
 * Whether `viewerDid` may join a restricted show: true if they clear *any*
 * of its OR'd modes ("followers"/"following"/"invited", issue #675). Only
 * decides the non-host case — the join route checks `space.hostId ===
 * viewerDid` itself, the same as the blocked-listener gate. Never call this
 * for a "public" show; there is nothing to check.
 *
 * Fails closed: a stored `audience` that names no mode this build recognises
 * (a value a newer version wrote, or a future mode read by an older one
 * during a rollback, issue #740) refuses the viewer rather than treating
 * "nothing recognised" as "no restriction".
 */
export async function canJoinRestrictedSpace(
  space: { id: string; hostId: string; audience: string },
  viewerDid: string
): Promise<boolean> {
  const admitted = await canJoinRestrictedSpaceBatched(space, [viewerDid]);
  return admitted.has(viewerDid);
}
