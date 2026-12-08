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
// aired. Read by the web UI so a host sees how many shows they have left
// before they press Go live.
//
// `claimWeeklyShowSlot` (issue #531) is what POST /api/spaces/[id]/live
// calls before a new session opens, not a plain `weeklyShowUsage` read
// followed by the insert: D1 has no multi-statement transactions (see
// src/lib/db.ts), so two concurrent "start" requests for different shows
// of the same host would both read `used < limit` before either insert
// landed, both passing a host with one slot left. The count and the insert
// are instead one SQL statement — `INSERT ... SELECT ... WHERE (count) <
// limit` — which SQLite (and so D1) always runs as a single atomic unit,
// closing the window a separate read and write left open.

import { prisma, toSqliteIso } from '@/lib/db';
import { showLimitsFor } from '@/lib/show-limits';
import { recordPlanLimitEvent } from '@/lib/plan-limit-events';
import { logger } from '@/lib/logger';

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

/** The outcome of a `claimWeeklyShowSlot` call. `id` is the `ShowAiring` row
 * it wrote, present exactly when `claimed` is true — the only handle
 * `releaseWeeklyShowSlot` accepts, since the triple `(hostDid, spaceId,
 * startedAt)` isn't unique (issue #607: two same-millisecond claims for the
 * same host and space share it, and deleting by it would refund both). */
export type ClaimResult = { claimed: true; id: string } | { claimed: false };

/**
 * Claim one of the host's weekly show slots for a fresh go-live, writing the
 * `ShowAiring` row that counts it. `claimed: false` means the host was
 * already at their plan's limit and no row was written.
 *
 * Unlimited plans (`maxShowsPerWeek` null) always claim: there's no cap to
 * race against, so the row is just inserted.
 *
 * A capped plan claims through one `INSERT ... SELECT ... WHERE` statement
 * that counts the host's `ShowAiring` rows in the window and the insert in
 * the same statement, so two concurrent claims for the same host can never
 * both read the count as under the limit before either writes: SQLite (and
 * so D1) runs one statement as one atomic unit, where a separate count-then-
 * create would leave a window for both to pass.
 */
export async function claimWeeklyShowSlot(
  hostDid: string,
  spaceId: string,
  now: Date = new Date()
): Promise<ClaimResult> {
  const limits = await showLimitsFor(hostDid, now);
  // randomUUID is available in Node 19+ and the runtime we target (src/lib/logger.ts does the same fallback).
  // Generated here, for both branches, so the caller always gets back the id
  // of the row this call wrote rather than one Prisma assigned on its own.
  const id = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
  if (limits.maxShowsPerWeek === null) {
    await prisma.showAiring.create({ data: { id, hostDid, spaceId, startedAt: now } });
    return { claimed: true, id };
  }

  const windowStart = new Date(now.getTime() - WEEK_MS);
  // Both bounds go through toSqliteIso, not a raw Date: Prisma/D1 stores
  // DateTime as text in that exact format (src/lib/db.ts), and a raw-SQL
  // comparison or insert against the column has to match it — a bound Date
  // isn't guaranteed to serialize the same way, which would both mis-count
  // the window and leave this row's own startedAt in a different format
  // than one written through `prisma.showAiring.create`.
  const inserted = await prisma.$executeRaw`
    INSERT INTO "ShowAiring" ("id", "hostDid", "spaceId", "startedAt")
    SELECT ${id}, ${hostDid}, ${spaceId}, ${toSqliteIso(now)}
    WHERE (
      SELECT COUNT(*) FROM "ShowAiring"
      WHERE "hostDid" = ${hostDid} AND "startedAt" >= ${toSqliteIso(windowStart)}
    ) < ${limits.maxShowsPerWeek}
  `;
  if (inserted > 0) return { claimed: true, id };
  // Record the refusal (issue #727) after the claim has already failed, so
  // a slow or failed write here never costs a host a slot they'd otherwise
  // have gotten.
  await recordPlanLimitEvent({ kind: 'weekly_show', subjectDid: hostDid, plan: limits.plan, spaceId, now });
  return { claimed: false };
}

/**
 * The outcome of a {@link claimCoHostWeeklySlot} call. `slotId` is the id of
 * the `ShowAiring` row backing this airing's charge, whenever the co-host is
 * charged for it: on a fresh insert this call wrote the row, and on an
 * idempotent re-join (the row already existed — e.g. `mayHostAiring` charged
 * it earlier in the same request) it is the pre-existing row's id. It is
 * `undefined` only on a refusal, when nothing was charged to release.
 */
export interface CoHostSlotClaim {
  charged: boolean;
  overLimit: boolean;
  /**
   * The `ShowAiring` row this airing is charged against: the row this call
   * inserted on a fresh charge, or the pre-existing row on an idempotent
   * re-join. `undefined` only when the co-host was not charged (a refusal).
   */
  slotId?: string;
  /**
   * True only when THIS call inserted `slotId` (a fresh charge). `false` on
   * an idempotent re-join (the row pre-existed, charged by an earlier
   * request) and on a refusal. A caller may only release `slotId` when this
   * is true: releasing a pre-existing row would refund a charge that belongs
   * to the request that created it (issue #775 follow-up).
   */
  fresh: boolean;
}

/**
 * Charge a co-host for joining an airing they're not the one who started
 * (issue #682). Unlike {@link claimWeeklyShowSlot} — which the owner's
 * "go live" path calls once per go-live — a co-host can re-join the same
 * airing (a reload, a reconnect, a second tab) and must be charged only once
 * for it. So this claim is idempotent per airing: the single
 * `INSERT ... SELECT` writes a row only when the host is under their weekly
 * cap AND has no `ShowAiring` row for this airing yet, so a racing re-join is
 * a no-op instead of a second charge (the check-then-act a separate read
 * would leave open).
 *
 * Returns whether the co-host now holds a valid charge for this airing:
 * `charged: true` when this call charged them or they were already charged
 * for the airing; `overLimit: true` only when they're over their weekly
 * allowance with no existing charge for this airing. `slotId` is the id of
 * the row this airing is charged against — the row this call inserted on a
 * fresh charge, or the pre-existing row on an idempotent re-join (see
 * {@link CoHostSlotClaim}). `fresh` tells the caller whether THIS call wrote
 * that row: only then may the caller release it on a later refusal. A re-join
 * returns a row an earlier request owns, which must not be released here
 * (issue #682 re-audit, #775).
 */
export async function claimCoHostWeeklySlot(
  hostDid: string,
  spaceId: string,
  sessionStartedAt: Date,
  now: Date = new Date()
): Promise<CoHostSlotClaim> {
  const limits = await showLimitsFor(hostDid, now);
  const id = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
  const windowStart = new Date(now.getTime() - WEEK_MS);

  let inserted = 0;
  if (limits.maxShowsPerWeek === null) {
    // Unlimited plan: no cap to race against, so just enforce one row per
    // airing.
    inserted = await prisma.$executeRaw`
      INSERT INTO "ShowAiring" ("id", "hostDid", "spaceId", "startedAt")
      SELECT ${id}, ${hostDid}, ${spaceId}, ${toSqliteIso(now)}
      WHERE NOT EXISTS (
        SELECT 1 FROM "ShowAiring"
        WHERE "hostDid" = ${hostDid} AND "spaceId" = ${spaceId}
          AND "startedAt" >= ${toSqliteIso(sessionStartedAt)}
      )
    `;
  } else {
    inserted = await prisma.$executeRaw`
      INSERT INTO "ShowAiring" ("id", "hostDid", "spaceId", "startedAt")
      SELECT ${id}, ${hostDid}, ${spaceId}, ${toSqliteIso(now)}
      WHERE (
        SELECT COUNT(*) FROM "ShowAiring"
        WHERE "hostDid" = ${hostDid} AND "startedAt" >= ${toSqliteIso(windowStart)}
      ) < ${limits.maxShowsPerWeek}
      AND NOT EXISTS (
        SELECT 1 FROM "ShowAiring"
        WHERE "hostDid" = ${hostDid} AND "spaceId" = ${spaceId}
          AND "startedAt" >= ${toSqliteIso(sessionStartedAt)}
      )
    `;
  }

  // A fresh insert: this call is the one that wrote the charge, so hand back
  // the row's id. A caller releasing on a failed start must release exactly
  // this row (releaseCoHostWeeklySlot), never a range of rows.
  if (inserted > 0) return { charged: true, overLimit: false, slotId: id, fresh: true };

  // The insert was a no-op. Either this airing was already charged (an
  // idempotent re-join — still a valid host) or the host is over their
  // allowance; tell them apart so the caller only downgrades a co-host who
  // is genuinely out of allowance.
  //
  // When the row already exists we still hand back its id (issue #775): the
  // charge may have been written earlier in the *same* request by
  // `mayHostAiring` (src/lib/cohosts.ts), which runs before the route's own
  // co-host claim and discards the id it gets back. Without it the route
  // would have no `slotId` to release on a later refusal, and the co-host
  // would stay charged for a show that never aired.
  const alreadyCharged = await prisma.showAiring.findFirst({
    where: { hostDid, spaceId, startedAt: { gte: sessionStartedAt } },
    select: { id: true },
  });
  // A pre-existing row: this call did NOT write it (an earlier request did),
  // so it must not be released as if this call created it (fresh: false).
  if (alreadyCharged)
    return { charged: true, overLimit: false, slotId: alreadyCharged.id, fresh: false };

  await recordPlanLimitEvent({
    kind: 'weekly_show',
    subjectDid: hostDid,
    plan: limits.plan,
    spaceId,
    now,
  });
  return { charged: false, overLimit: true, fresh: false };
}

/**
 * Undo a `claimWeeklyShowSlot` claim for a start that failed after it
 * (issue #603): `markSessionClaimed` couldn't record the claim against the
 * session, so the route fails the start rather than let the sweep end a
 * paid, airing show as an unclaimed orphan — and the host must not be
 * charged a slot for a show that never aired. `id` is the `ShowAiring` row
 * the matching `claimWeeklyShowSlot` call wrote — deleting by it, rather
 * than by `(hostDid, spaceId, startedAt)`, is what keeps this from also
 * deleting a different claim that happens to share that triple (issue
 * #607). Best-effort: a failure here just leaves one claim counted against
 * a show that never aired, the same over-count a host hitting "start" again
 * after any transient failure already risks.
 */
export async function releaseWeeklyShowSlot(id: string): Promise<void> {
  try {
    await prisma.showAiring.deleteMany({ where: { id } });
  } catch (err) {
    logger.warn('weekly_show_limit.release_failed', { id, err });
  }
}

/**
 * Undo a {@link claimCoHostWeeklySlot} for a start that failed after it
 * (issue #682 audit): a co-host pressed On air and their slot was claimed
 * before `setSpaceLive`, but the start then failed (e.g. the ATProto publish
 * failed), so they must not be charged for a show that never aired.
 *
 * `slotId` is the id of the exact `ShowAiring` row the charge is held against
 * (see {@link CoHostSlotClaim.slotId}). Deleting by that id — rather than by
 * a `(hostDid, spaceId, startedAt >= …)` range, as this once did — is what
 * keeps a failed start from deleting a charge that belongs to a different,
 * already-happened airing: a range delete could reach back over an earlier
 * airing's row and refund a show that genuinely aired.
 */
export async function releaseCoHostWeeklySlot(slotId: string): Promise<void> {
  try {
    await prisma.showAiring.deleteMany({ where: { id: slotId } });
  } catch (err) {
    logger.warn('cohost_weekly_slot.release_failed', { slotId, err });
  }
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
