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

import { prisma, toSqliteIso } from '@/lib/db';
import { logger } from '@/lib/logger';
import type { EffectivePlan } from '@/lib/plans';

export type PlanLimitKind = 'weekly_show' | 'listen' | 'listener_cap' | 'stage_cap' | 'show_length';

/** Kinds counted in a person's "refused attempts" total on the dashboard. */
export const REFUSAL_KINDS: readonly PlanLimitKind[] = ['weekly_show', 'listen', 'stage_cap'];

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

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
 */
export async function recordPlanLimitEvent(input: PlanLimitEventInput): Promise<void> {
  try {
    await prisma.planLimitEvent.create({
      data: {
        kind: input.kind,
        subjectDid: input.subjectDid,
        plan: input.plan,
        spaceId: input.spaceId ?? null,
        createdAt: input.now ?? new Date(),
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
 * not every user scanned against their current usage. */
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
  const rows = await prisma.$queryRaw<{ subjectDid: string; kind: string; count: unknown }[]>`
    SELECT "subjectDid" AS subjectDid, "kind" AS kind, COUNT(*) AS count
    FROM "PlanLimitEvent"
    WHERE "createdAt" >= ${since}
    GROUP BY "subjectDid", "kind"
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
