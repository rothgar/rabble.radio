// src/lib/audience.ts
//
// Who may join a restricted show (issue #331). A show's `audience` is
// "public" (anyone, the default), "followers" (only people who follow the
// host on Bluesky), "following" (only people the host follows) or
// "invited" (only the DIDs the host named, in ShowInvite). Anonymous
// listeners are never admitted to a non-"public" show (enforced by the
// join route, not here). Follow checks reuse getFollowedDids
// (src/lib/follows.ts), the same cached, budgeted lookup the home page
// uses: "followers" asks whether the viewer follows the host, "following"
// asks the reverse.

import { prisma } from '@/lib/db';
import { getFollowedDids } from '@/lib/follows';
import { BIND_CHUNK_SIZE, chunk } from '@/lib/bind-limit';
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

const AUDIENCE_VALUES: readonly string[] = Object.values(SPACE_AUDIENCE);

/** True for any of the four known audience values. */
export function isValidAudience(value: unknown): value is SpaceAudience {
  return typeof value === 'string' && AUDIENCE_VALUES.includes(value);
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

async function isInvited(spaceId: string, did: string): Promise<boolean> {
  const row = await prisma.showInvite.findUnique({
    where: { spaceId_did: { spaceId, did } },
    select: { spaceId: true },
  });
  return row !== null;
}

/**
 * Whether `viewerDid` may join a restricted ("followers"/"following"/
 * "invited") show. Only decides the non-host case — the join route checks
 * `space.hostId === viewerDid` itself, the same as the blocked-listener
 * gate. Never call this for a "public" show; there is nothing to check.
 */
export async function canJoinRestrictedSpace(
  space: { id: string; hostId: string; audience: string },
  viewerDid: string
): Promise<boolean> {
  switch (space.audience) {
    case SPACE_AUDIENCE.FOLLOWERS: {
      const followed = await getFollowedDids(viewerDid);
      return followed.has(space.hostId);
    }
    case SPACE_AUDIENCE.FOLLOWING: {
      const hostFollows = await getFollowedDids(space.hostId);
      return hostFollows.has(viewerDid);
    }
    case SPACE_AUDIENCE.INVITED:
      return isInvited(space.id, viewerDid);
    default:
      return true;
  }
}
