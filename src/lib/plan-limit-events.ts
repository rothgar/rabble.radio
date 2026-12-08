// src/lib/plan-limit-events.ts
//
// Plan-limit events (issue #727): one row per refusal or cap-hit caused by
// a plan limit, written at the enforcement point itself --
// claimWeeklyShowSlot (src/lib/weekly-show-limit.ts), the join route's
// listener-cap and weekly-listen-limit refusals (src/app/api/spaces/[id]/
// join/route.ts), inviteToStage/acceptStageInvite's stage-cap refusal
// (src/lib/stage.ts) and endLiveShow's duration-cap end (src/lib/live.ts)
// -- so the admin usage dashboard (src/app/admin/usage/page.tsx) can show
// who hit or went over their limits this week without recomputing anything
// from ShowAiring or ShowParticipation.
//
// `subjectDid` is whose plan is responsible for the limit, not necessarily
// who made the refused request: the host for 'weekly_show', 'listener_cap',
// 'stage_cap' and 'show_length' (their plan is what raises the cap), the
// listener themself (including an `anon:` identity) for 'listen'. That's
// always whose plan the owner would gift to fix it.
//
// 'weekly_show', 'listen' and 'stage_cap' are refused attempts -- the
// request was blocked -- matching the issue's "going over" list.
// 'listener_cap' is a join refusal too, but of the host's plan, not the
// joining listener's, so it's tracked as a cap-hit, not folded into a
// person's own refused-attempts count. 'show_length' isn't a refusal at
// all, just a show that reached its cap and was ended.
//
// Bounded writes, pruning and a capped dashboard (issue #735): the join
// route calls recordPlanLimitEvent on every refused request, unrated and
// (for 'listen'/'listener_cap') with no session at all, so replaying one
// refusal would otherwise write one row per replay forever. recordPlanLimitEvent
// dedupes in-isolate instead -- see dedupeKey below -- old rows are pruned by
// pruneOldPlanLimitEvents (called from the cron sweep at
// src/app/api/plan-limit-events/prune/route.ts), and planLimitUserRows caps
// the subjects it returns to DASHBOARD_ROW_LIMIT.

import { prisma, toSqliteIso } from '@/lib/db';
import { Prisma } from '@prisma/client';
import { logger } from '@/lib/logger';
import type { EffectivePlan } from '@/lib/plans';

export type PlanLimitKind = 'weekly_show' | 'listen' | 'listener_cap' | 'stage_cap' | 'show_length';

/** Kinds counted in a person's "refused attempts" total on the dashboard. */
export const REFUSAL_KINDS: readonly PlanLimitKind[] = ['weekly_show', 'listen', 'stage_cap'];

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** How long a replayed refusal for the same subject, kind and show is folded
 * into the row already written instead of writing another one. Per isolate,
 * not a global lock: a flood spread across isolates can still write more
 * than one row per window, but never one row per request. */
const DEDUPE_WINDOW_MS = 60 * 1000;

/** How long a PlanLimitEvent row is kept. The dashboard never reads past
 * WEEK_MS, so nothing older than that is kept either. */
const RETENTION_MS = WEEK_MS;

/** Subjects returned by planLimitUserRows, worst case: bounds buildRows'
 * per-subject fan-out (src/app/admin/usage/page.tsx) to a fixed number of
 * queries whatever the table holds. */
const DASHBOARD_ROW_LIMIT = 200;

let lastWriteAt = new Map<string, number>();

/** Test-only: reset the module-level dedupe state so unit tests don't leak
 * a write across cases that reuse the same subject/kind/show. Not exported
 * via the public API surface. */
export function __resetPlanLimitEventDedupeForTests(): void {
  lastWriteAt = new Map();
}

function dedupeKey(input: PlanLimitEventInput): string {
  return `${input.kind}:${input.subjectDid}:${input.spaceId ?? ''}`;
}

export interface PlanLimitEventInput {
  kind: PlanLimitKind;
  /** Whose plan this limit is enforcing -- see module doc. */
  subjectDid: string;
  plan: EffectivePlan;
  spaceId?: string | null;
  now?: Date;
}

/**
 * Record one plan-limit event. Best-effort and never throws: every caller
 * is in the middle of returning a refusal (or, for 'show_length', tearing
 * down a show that already ended) that must reach the client whether or
 * not this write lands, the same rule weekly-show-limit.ts's
 * releaseWeeklyShowSlot and listen-limit.ts's removeListenLimitedListeners
 * already follow for their own secondary writes.
 *
 * Bounded (issue #735): a replayed refusal for the same subject, kind and
 * show within DEDUPE_WINDOW_MS writes nothing, so a flood of refused
 * requests -- the join route needs neither a session nor passes a rate
 * limit -- can't turn into one row per request.
 */
export async function recordPlanLimitEvent(input: PlanLimitEventInput): Promise<void> {
  const now = input.now ?? new Date();
  const key = dedupeKey(input);
  const last = lastWriteAt.get(key);
  if (last !== undefined && now.getTime() - last < DEDUPE_WINDOW_MS) return;
  lastWriteAt.set(key, now.getTime());
  try {
    await prisma.planLimitEvent.create({
      data: {
        kind: input.kind,
        subjectDid: input.subjectDid,
        plan: input.plan,
        spaceId: input.spaceId ?? null,
        createdAt: now,
      },
    });
  } catch (err) {
    logger.warn('plan_limit_events.record_failed', { err, kind: input.kind, subjectDid: input.subjectDid });
  }
}

function toNumber(value: unknown): number {
  return value === null || value === undefined ? 0 : Number(value);
}

/** Per-subject counts of plan-limit events in the rolling week ending `now`,
 * sorted by refused attempts descending -- the admin dashboard's default
 * (and only) sort, per the issue. Only DIDs with at least one event appear:
 * the dashboard's "who is at or over a limit" list is exactly this set,
 * not every user scanned against their current usage. Capped to
 * DASHBOARD_ROW_LIMIT subjects (issue #735), so buildRows'
 * (src/app/admin/usage/page.tsx) per-subject fan-out stays bounded whatever
 * the table holds; a subject that would fall outside the cap simply doesn't
 * appear, same as it wouldn't have made a shorter, unbounded list either. */
export interface PlanLimitUserRow {
  subjectDid: string;
  refusedCount: number;
  weeklyShowCount: number;
  listenCount: number;
  listenerCapCount: number;
  stageCapCount: number;
  showLengthCount: number;
}

export async function planLimitUserRows(now: Date = new Date()): Promise<PlanLimitUserRow[]> {
  const since = toSqliteIso(new Date(now.getTime() - WEEK_MS));
  // The outer join bounds how many subjects' rows come back (DASHBOARD_ROW_LIMIT)
  // while still breaking each one out by kind: the CTE picks the top subjects
  // by refused-attempt count, over the same window, then only their rows are
  // grouped by kind.
  const rows = await prisma.$queryRaw<{ subjectDid: string; kind: string; count: unknown }[]>`
    WITH top_subjects AS (
      SELECT "subjectDid" AS subjectDid,
        SUM(CASE WHEN "kind" IN (${Prisma.join(REFUSAL_KINDS)}) THEN 1 ELSE 0 END) AS refusedCount
      FROM "PlanLimitEvent"
      WHERE "createdAt" >= ${since}
      GROUP BY "subjectDid"
      ORDER BY refusedCount DESC
      LIMIT ${DASHBOARD_ROW_LIMIT}
    )
    SELECT e."subjectDid" AS subjectDid, e."kind" AS kind, COUNT(*) AS count
    FROM "PlanLimitEvent" e
    JOIN top_subjects t ON t."subjectDid" = e."subjectDid"
    WHERE e."createdAt" >= ${since}
    GROUP BY e."subjectDid", e."kind"
  `;

  const byDid = new Map<string, PlanLimitUserRow>();
  for (const row of rows) {
    const current = byDid.get(row.subjectDid) ?? {
      subjectDid: row.subjectDid,
      refusedCount: 0,
      weeklyShowCount: 0,
      listenCount: 0,
      listenerCapCount: 0,
      stageCapCount: 0,
      showLengthCount: 0,
    };
    const count = toNumber(row.count);
    const kind = row.kind as PlanLimitKind;
    if (kind === 'weekly_show') current.weeklyShowCount = count;
    else if (kind === 'listen') current.listenCount = count;
    else if (kind === 'listener_cap') current.listenerCapCount = count;
    else if (kind === 'stage_cap') current.stageCapCount = count;
    else if (kind === 'show_length') current.showLengthCount = count;
    if (REFUSAL_KINDS.includes(kind)) current.refusedCount += count;
    byDid.set(row.subjectDid, current);
  }
  return [...byDid.values()].sort((a, b) => b.refusedCount - a.refusedCount);
}

/** Per-limit, per-plan counts across everyone in the rolling week ending
 * `now` -- whether a limit is set too low for a plan, at a glance. */
export interface PlanLimitSummaryRow {
  kind: PlanLimitKind;
  plan: string;
  count: number;
}

export async function planLimitSummaryByPlan(now: Date = new Date()): Promise<PlanLimitSummaryRow[]> {
  const since = toSqliteIso(new Date(now.getTime() - WEEK_MS));
  const rows = await prisma.$queryRaw<{ kind: string; plan: string; count: unknown }[]>`
    SELECT "kind" AS kind, "plan" AS plan, COUNT(*) AS count
    FROM "PlanLimitEvent"
    WHERE "createdAt" >= ${since}
    GROUP BY "kind", "plan"
  `;
  return rows
    .map((row) => ({ kind: row.kind as PlanLimitKind, plan: row.plan, count: toNumber(row.count) }))
    .sort((a, b) => b.count - a.count);
}

/**
 * Delete PlanLimitEvent rows older than RETENTION_MS (issue #735): nothing
 * past that age is ever read by planLimitUserRows or planLimitSummaryByPlan,
 * so keeping them only grows the table every replayed refusal adds to.
 * Called from the cron sweep (src/app/api/plan-limit-events/prune/route.ts).
 */
export async function pruneOldPlanLimitEvents(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - RETENTION_MS);
  const { count } = await prisma.planLimitEvent.deleteMany({
    where: { createdAt: { lt: cutoff } },
  });
  return count;
}
