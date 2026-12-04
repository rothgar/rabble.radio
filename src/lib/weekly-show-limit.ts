// src/lib/weekly-show-limit.ts
//
// Weekly show allowance (issue #479): a host's plan caps how many shows
// they can take on air in a rolling 7-day window (src/lib/plans.ts
// `PlanLimits.maxShowsPerWeek`; null is unlimited — Pro and admins, and no
// override raises it per show-limits.ts). Counted by `ShowAiring` rows with
// this host as `hostDid`, `startedAt` in the last 7 days: creating or
// scheduling a show doesn't touch it, only going on air does, and
// `startShowSession` (src/lib/metrics.ts) is idempotent, so re-going live
// in a session that's still open never writes a second row and never costs
// the allowance. `ShowAiring` has no relation to Space or ShowSession (both
// cascade-delete with their Space) on purpose: counting ShowSession rows
// directly let a host delete an aired show and recreate it to bypass the
// cap entirely, since Space deletion has no check on whether the show
// aired. Checked in POST /api/spaces/[id]/live before a new session opens;
// read by the web UI so a host sees how many shows they have left before
// they press Go live.

import { prisma } from '@/lib/db';
import { showLimitsFor } from '@/lib/show-limits';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export interface WeeklyShowUsage {
  /** The host's plan allowance; null is unlimited. */
  limit: number | null;
  /** Shows aired in the last 7 days. */
  used: number;
  /** ISO timestamp when the oldest counted show leaves the window, freeing
   * a slot. Null when `used` is 0 or the plan is unlimited. */
  resetsAt: string | null;
}

/** A host's weekly show usage against their plan's allowance. */
export async function weeklyShowUsage(
  hostDid: string,
  now: Date = new Date()
): Promise<WeeklyShowUsage> {
  const limits = await showLimitsFor(hostDid, now);
  if (limits.maxShowsPerWeek === null) {
    return { limit: null, used: 0, resetsAt: null };
  }

  const windowStart = new Date(now.getTime() - WEEK_MS);
  const [used, oldest] = await Promise.all([
    prisma.showAiring.count({
      where: { hostDid, startedAt: { gte: windowStart } },
    }),
    prisma.showAiring.findFirst({
      where: { hostDid, startedAt: { gte: windowStart } },
      orderBy: { startedAt: 'asc' },
      select: { startedAt: true },
    }),
  ]);
  const resetsAt = oldest ? new Date(oldest.startedAt.getTime() + WEEK_MS).toISOString() : null;
  return { limit: limits.maxShowsPerWeek, used, resetsAt };
}

/** Whether `usage` is at or over its limit; always false when unlimited. */
export function atWeeklyShowLimit(usage: Pick<WeeklyShowUsage, 'limit' | 'used'>): boolean {
  return usage.limit !== null && usage.used >= usage.limit;
}

// Pinned locale and zone, spelled out, so the message reads the same,
// unambiguous way for everyone instead of silently taking on the server
// runtime's zone (src/lib/push.ts follows the same rule for scheduled-show
// times).
function formatResetsAt(resetsAt: string): string {
  return new Date(resetsAt).toLocaleString('en-US', {
    timeZone: 'UTC',
    timeZoneName: 'short',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** The message for a host at their weekly limit: the API's 403 and the web
 * UI both show this verbatim. No upgrade link yet — #482 (Stripe checkout)
 * adds a real destination for one. */
export function weeklyShowLimitMessage(usage: WeeklyShowUsage): string {
  const next = usage.resetsAt
    ? ` Your next slot opens ${formatResetsAt(usage.resetsAt)}.`
    : '';
  return `You've aired ${usage.limit} shows this week, the most your plan allows.${next}`;
}
