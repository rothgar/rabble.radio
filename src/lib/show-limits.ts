// src/lib/show-limits.ts
//
// Default show limits (issue #476): every show gets 100 listeners and 75
// minutes on air. A platform admin has no limits; an admin can gift a host
// longer/bigger shows (and a future paid tier can do the same) by writing
// `maxListeners`/`maxShowMinutes`/`limitsUntil` on their User row
// (src/lib/admin.ts). Nothing here is gift-specific: the same fields serve
// either source.

import { prisma } from '@/lib/db';
import { didAllowlist, isAllowlisted } from '@/lib/did-allowlist';

// Checks ADMIN_DIDS itself (same allowlist src/lib/admin.ts#isAdmin reads)
// rather than importing that module: src/lib/live.ts (which admin.ts
// imports, for endLiveShow) imports this file for the duration-cap sweep,
// and importing admin.ts here would close that into a cycle.
function isPlatformAdmin(
  user: { did: string; handle: string } | null,
  env: Record<string, string | undefined> = process.env
): boolean {
  return isAllowlisted(user, didAllowlist(env.ADMIN_DIDS));
}

/** Enforced on POST /api/spaces/[id]/join for signed-in and anonymous listeners alike. */
export const DEFAULT_MAX_LISTENERS = 100;
/** Enforced from when a show goes on air (the open ShowSession). */
export const DEFAULT_MAX_SHOW_MINUTES = 75;

export interface ShowLimits {
  /** null = unlimited (a platform admin). */
  maxListeners: number | null;
  /** null = unlimited (a platform admin). */
  maxShowMinutes: number | null;
}

const UNLIMITED: ShowLimits = { maxListeners: null, maxShowMinutes: null };
const DEFAULTS: ShowLimits = {
  maxListeners: DEFAULT_MAX_LISTENERS,
  maxShowMinutes: DEFAULT_MAX_SHOW_MINUTES,
};

/**
 * Resolve the effective show limits for a host: unlimited for a platform
 * admin, their own override while it hasn't expired, otherwise the
 * defaults. A host with no User row (shouldn't happen outside tests) also
 * gets the defaults.
 */
export async function showLimitsFor(
  hostDid: string,
  now: Date = new Date()
): Promise<ShowLimits> {
  const user = await prisma.user.findUnique({
    where: { did: hostDid },
    select: { handle: true, maxListeners: true, maxShowMinutes: true, limitsUntil: true },
  });
  if (isPlatformAdmin(user ? { did: hostDid, handle: user.handle } : null)) {
    return UNLIMITED;
  }
  if (!user) return DEFAULTS;

  const overrideActive = user.limitsUntil === null || user.limitsUntil > now;
  if (!overrideActive) return DEFAULTS;

  return {
    maxListeners: user.maxListeners ?? DEFAULTS.maxListeners,
    maxShowMinutes: user.maxShowMinutes ?? DEFAULTS.maxShowMinutes,
  };
}
