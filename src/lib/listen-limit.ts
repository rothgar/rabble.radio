// src/lib/listen-limit.ts
//
// The weekly listening limit (issue #480): a signed-in Free listener gets 4
// hours in the audience per rolling 7 days
// (PLAN_LIMITS.free.maxListenSecondsPerWeek, src/lib/plans.ts); Plus, Pro
// and admins are unlimited. Stage time and a host's own shows never count
// (src/lib/metrics.ts#getListenWindowUsage, the same accounting issue #477
// built). Enforced in two places:
//
//   - POST /api/spaces/[id]/join refuses a listener already over the limit
//     and tells everyone else how long they have left.
//   - The */5 cron backstop (src/app/api/spaces/remove-listen-limited)
//     removes a Free listener who is still in a room more than
//     BACKSTOP_GRACE_SECONDS past their limit, in case their own client
//     never disconnected them.
//
// Anonymous listeners are NOT bound by this weekly cap: they are governed by
// the 5-minute budget in src/lib/anon-listen-limit.ts (issue #865) instead,
// and the backstop above removes them on that budget rather than this one.
//
// A listener invited to stage is never refused or removed for this: callers
// only check this for the audience role.

import { prisma } from '@/lib/db';
import { getListenWindowUsage } from '@/lib/metrics';
import { limitsFor, type EffectivePlan } from '@/lib/plans';
import { getRoomListenerIdentities, removeParticipant, roomNameForSpace } from '@/lib/livekit';
import { isSpeaker } from '@/lib/stage';
import { logger } from '@/lib/logger';
import { isAnonymousIdentity } from '@/lib/anonymous';
import { anonListenBudgetFor } from '@/lib/anon-listen-limit';

/** The rolling window the weekly cap counts over. */
export const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** The cron backstop's grace period past the limit before it removes someone
 * whose own client never disconnected them. */
export const BACKSTOP_GRACE_SECONDS = 5 * 60;

/**
 * The token TTL for a listener with `secondsLeft` of listening time left:
 * what is left plus the backstop's grace, capped at one hour (issues #535,
 * #580). The one home for this formula — the join route and leaveStage both
 * mint tokens with it, so a change to the ceiling or the grace lands in one
 * place.
 */
export function ttlSecondsFor(secondsLeft: number): number {
  return Math.min(60 * 60, secondsLeft + BACKSTOP_GRACE_SECONDS);
}

export interface ListenLimitStatus {
  /** The listener's weekly cap, in seconds, or null when their plan is unlimited. */
  limitSeconds: number | null;
  /** Listening time already used within the current window. Always 0 when unlimited. */
  secondsUsed: number;
  /** Seconds left before the limit, or null when unlimited. Never negative. */
  secondsLeft: number | null;
  /** `secondsUsed >= limitSeconds`. Always false when unlimited. */
  overLimit: boolean;
  /** How far past the limit this listener is, in seconds; 0 while under it. */
  overBySeconds: number;
  /** When enough of this window's usage ages out to give back some
   * headroom, or null when unlimited or nothing has been counted yet. This
   * is a rolling window, not a fixed weekly reset, so it does not guarantee
   * the listener is back under the limit at this instant — only that it's
   * the earliest moment some of their usage stops counting. */
  resetsAt: Date | null;
  /** This listener's resolved plan (issue #727), so a caller that refuses a
   * join for `overLimit` can record which plan the refusal counts against
   * without a second lookup. */
  plan: EffectivePlan;
}

/**
 * Resolve a listener's (or anonymous listener's) weekly listen-limit status.
 * `limitsFor` resolves Free for an `anon:` identity exactly as it does for
 * any signed-in listener with no row — there's no `User` for either to
 * find, so both land on the same plan lookup.
 */
export async function listenLimitStatusFor(
  identity: string,
  now: Date = new Date()
): Promise<ListenLimitStatus> {
  const limits = await limitsFor(identity, now);
  const limitSeconds = limits.maxListenSecondsPerWeek;
  if (limitSeconds === null) {
    return {
      limitSeconds: null,
      secondsUsed: 0,
      secondsLeft: null,
      overLimit: false,
      overBySeconds: 0,
      resetsAt: null,
      plan: limits.plan,
    };
  }

  const since = new Date(now.getTime() - WINDOW_MS);
  const usage = await getListenWindowUsage(identity, since, now);
  const overBySeconds = Math.max(0, usage.secondsUsed - limitSeconds);
  return {
    limitSeconds,
    secondsUsed: usage.secondsUsed,
    secondsLeft: Math.max(0, limitSeconds - usage.secondsUsed),
    overLimit: usage.secondsUsed >= limitSeconds,
    overBySeconds,
    resetsAt: usage.oldestJoinedAt ? new Date(usage.oldestJoinedAt.getTime() + WINDOW_MS) : null,
    plan: limits.plan,
  };
}

/**
 * Cron backstop: remove any Free listener still in a live room more than
 * BACKSTOP_GRACE_SECONDS past their weekly limit, in case their own client
 * never disconnected them (offline, closed tab). Normally the room's own
 * notice disconnects them right at the limit, well before this runs again,
 * so this only bites when that didn't happen. Anonymous listeners are
 * bounded by their 5-minute budget instead (issue #865): it is far shorter
 * than any weekly window, so it always binds first, and it has no grace —
 * a listener at or past their five minutes is removed. One room failing to
 * read or one identity failing to remove does not stop the rest of the
 * sweep.
 *
 * `getRoomListenerIdentities` classifies by `canPublish`, which a muted
 * stage speaker — or a self-muted host — also lacks, so neither is
 * excluded there: a stage identity is excluded here by its `StageSpeaker`
 * row, and the host by `Space.hostId`, both before the limit check.
 */
export async function removeListenLimitedListeners(now: Date = new Date()): Promise<number> {
  const liveSpaces = await prisma.space.findMany({
    where: { isLive: true },
    select: { id: true, hostId: true },
  });

  let removed = 0;
  for (const { id: spaceId, hostId } of liveSpaces) {
    try {
      const roomName = roomNameForSpace(spaceId);
      const identities = await getRoomListenerIdentities(roomName);
      if (!identities) continue;
      for (const identity of identities) {
        try {
          if (identity === hostId) continue;
          if (await isSpeaker(spaceId, identity)) continue;
          if (isAnonymousIdentity(identity)) {
            const budget = await anonListenBudgetFor(identity, now);
            if (budget.overLimit && (await removeParticipant(roomName, identity))) removed += 1;
            continue;
          }
          const status = await listenLimitStatusFor(identity, now);
          if (status.overBySeconds <= BACKSTOP_GRACE_SECONDS) continue;
          if (await removeParticipant(roomName, identity)) removed += 1;
        } catch (err) {
          logger.error('listen_limit.remove.failed', { err, spaceId, identity });
        }
      }
    } catch (err) {
      logger.error('listen_limit.sweep.failed', { err, spaceId });
    }
  }
  return removed;
}
