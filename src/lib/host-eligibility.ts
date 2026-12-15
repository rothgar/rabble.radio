// src/lib/host-eligibility.ts
//
// Who may host a show: a platform admin (src/lib/admin.ts), or an
// established Bluesky account — at least MIN_FOLLOWERS followers and
// MIN_FOLLOWS follows (issue #475). Counts come from the public AppView's
// `app.bsky.actor.getProfile`, cached per DID for an hour so repeat checks
// (create, then go live) don't round-trip to Bluesky.
//
// Checked at two points, with different failure tolerance when the lookup
// can't be served from cache and Bluesky is unreachable: creating a show
// fails closed (refuses), going on air with an already-created show fails
// open (the host already passed this check once to create it).

import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import { isAdmin } from '@/lib/admin';
import { readEnv } from '@/lib/payments';

export const MIN_FOLLOWERS = 100;
export const MIN_FOLLOWS = 20;

export const PROFILE_COUNTS_TTL_MS = 60 * 60 * 1000;
const APPVIEW = 'https://public.api.bsky.app';

export interface ProfileCounts {
  followersCount: number;
  followsCount: number;
}

/** Whether `profile`'s counts clear both thresholds. */
export function canHost(profile: ProfileCounts): boolean {
  return profile.followersCount >= MIN_FOLLOWERS && profile.followsCount >= MIN_FOLLOWS;
}

/**
 * Why a host was refused: the real reasons to show the caller. `unknown`
 * is distinct from "0 followers, 0 follows" — it's what `checkHostEligibility`
 * returns when the profile lookup failed with no cache to fall back on, so
 * the counts in `eligibility` aren't real and must not be asserted as such.
 */
export function hostIneligibleMessage(eligibility: Pick<HostEligibility, 'followers' | 'follows' | 'unknown'>): string {
  if (eligibility.unknown) {
    return "Couldn't check your followers and follows on Bluesky right now; try again shortly.";
  }
  return `Hosting needs ${MIN_FOLLOWERS} followers and ${MIN_FOLLOWS} follows on Bluesky; you have ${eligibility.followers} and ${eligibility.follows}.`;
}

interface ActorProfile {
  followersCount?: number;
  followsCount?: number;
}

async function fetchProfileCounts(did: string, fetchImpl: typeof fetch): Promise<ProfileCounts> {
  const url = new URL('/xrpc/app.bsky.actor.getProfile', APPVIEW);
  url.searchParams.set('actor', did);
  const res = await fetchImpl(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`getProfile failed: HTTP ${res.status}`);
  const body = (await res.json()) as ActorProfile;
  return {
    followersCount: body.followersCount ?? 0,
    followsCount: body.followsCount ?? 0,
  };
}

/**
 * Cached follower/follows counts for `did`. Serves the cache when fresh;
 * otherwise refetches, falling back to a stale cache row (or null, with
 * none) when Bluesky can't be reached. Never throws.
 */
export async function getProfileCounts(
  did: string,
  now: Date = new Date(),
  fetchImpl: typeof fetch = fetch
): Promise<ProfileCounts | null> {
  let cached: (ProfileCounts & { fetchedAt: Date }) | null = null;
  try {
    const row = await prisma.profileCountCache.findUnique({ where: { did } });
    if (row) cached = row;
  } catch {
    cached = null;
  }
  if (cached && now.getTime() - cached.fetchedAt.getTime() < PROFILE_COUNTS_TTL_MS) {
    return cached;
  }
  try {
    const counts = await fetchProfileCounts(did, fetchImpl);
    await prisma.profileCountCache
      .upsert({
        where: { did },
        create: { did, ...counts, fetchedAt: now },
        update: { ...counts, fetchedAt: now },
      })
      .catch(() => undefined);
    return counts;
  } catch (err) {
    logger.warn('host_eligibility.profile_lookup_failed', {
      did,
      error: err instanceof Error ? err.message : String(err),
    });
    return cached;
  }
}

export interface HostEligibility {
  eligible: boolean;
  followers: number;
  follows: number;
  /** True when the profile lookup failed with no cache to fall back on:
   *  `followers`/`follows` are the zero default, not real counts. */
  unknown?: boolean;
}

/**
 * The DIDs exempt from the follower/follow minimums (issue #944): a
 * comma-separated allowlist read the same way as APPLE_SANDBOX_REVIEW_DIDS
 * (src/lib/app-store.ts). Empty by default, so nobody is exempt until the
 * owner sets it. A DID on it skips the follower/follow minimums only — it
 * gains none of an admin's other powers.
 */
function hostEligibilityBypassDids(env: Record<string, string | undefined>): Set<string> {
  const raw = readEnv('HOST_ELIGIBILITY_BYPASS_DIDS', env);
  return new Set(raw ? raw.split(',').map((d) => d.trim()).filter(Boolean) : []);
}

/**
 * Whether `user` may host. `failOpen` controls what happens when the
 * profile lookup fails with no cache to fall back on: `false` (show
 * creation) refuses; `true` (going on air) lets it through.
 */
export async function checkHostEligibility(
  user: { did: string; handle: string },
  opts: { failOpen: boolean },
  env: Record<string, string | undefined> = process.env
): Promise<HostEligibility> {
  if (isAdmin(user, env)) return { eligible: true, followers: 0, follows: 0 };
  if (hostEligibilityBypassDids(env).has(user.did)) return { eligible: true, followers: 0, follows: 0 };
  const counts = await getProfileCounts(user.did);
  if (!counts) {
    logger.warn('host_eligibility.lookup_unavailable', { did: user.did, failOpen: opts.failOpen });
    return { eligible: opts.failOpen, followers: 0, follows: 0, unknown: true };
  }
  return {
    eligible: canHost(counts),
    followers: counts.followersCount,
    follows: counts.followsCount,
  };
}
