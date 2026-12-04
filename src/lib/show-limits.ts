// src/lib/show-limits.ts
//
// A host's effective show limits (issue #478): their plan's limits
// (src/lib/plans.ts), with #476's per-host numeric override layered on top
// field by field — the effective `maxListeners`/`maxShowMinutes` is
// whichever of the plan's and the override's is more generous (null always
// wins: it means unlimited). The override predates plans and still comes
// from the same `User` row (`maxListeners`/`maxShowMinutes`/`limitsUntil`);
// nothing else about it changed. `maxStageSize`, `maxShowsPerWeek`,
// `canRecord` and `hasPodcastFeed` have no override — they come straight
// from the plan.

import { prisma } from '@/lib/db';
import { PLAN_LIMITS, resolvePlan, subscriptionPlanFor, type EffectivePlan, type PlanLimits, type PlanSource } from '@/lib/plans';

export const DEFAULT_MAX_LISTENERS = PLAN_LIMITS.free.maxListeners as number;
export const DEFAULT_MAX_SHOW_MINUTES = PLAN_LIMITS.free.maxShowMinutes as number;

export interface ShowLimits extends PlanLimits {
  plan: EffectivePlan;
  source: PlanSource;
}

/** The more generous of the plan's value and the override's: null (unlimited)
 * always wins; an unset override (null) leaves the plan's value untouched. A
 * per-host override only ever raises a limit — admins gift, they don't
 * restrict below the plan's own baseline (src/lib/admin.ts#setShowLimits
 * takes any positive value, but a value below the plan's baseline has no
 * effect here; the admin UI shows the enforced number, not the raw gift, so
 * that case is never silently misleading — see
 * effectiveShowLimits/AdminUserActions). */
function withOverride(planValue: number | null, overrideValue: number | null): number | null {
  if (overrideValue === null) return planValue;
  if (planValue === null) return null;
  return Math.max(planValue, overrideValue);
}

export interface ShowLimitsOverride {
  maxListeners: number | null;
  maxShowMinutes: number | null;
  limitsUntil: Date | null;
}

/**
 * Merge a plan's limits with a per-host override, with no DB access — for
 * the admin page, which already has both in hand from `listUsersForAdmin`
 * and `resolvePlan` and would otherwise re-query per row.
 */
export function effectiveShowLimits(
  plan: EffectivePlan,
  override: ShowLimitsOverride,
  now: Date
): { maxListeners: number | null; maxShowMinutes: number | null } {
  const base = PLAN_LIMITS[plan];
  const overrideActive = override.limitsUntil === null || override.limitsUntil > now;
  if (!overrideActive) return { maxListeners: base.maxListeners, maxShowMinutes: base.maxShowMinutes };
  return {
    maxListeners: withOverride(base.maxListeners, override.maxListeners),
    maxShowMinutes: withOverride(base.maxShowMinutes, override.maxShowMinutes),
  };
}

/**
 * Resolve the effective show limits for a host: their plan's limits
 * (unlimited for a platform admin, regardless of any override on their
 * row), with their own per-host override — while it hasn't expired —
 * raising `maxListeners`/`maxShowMinutes` further if it's more generous.
 */
export async function showLimitsFor(hostDid: string, now: Date = new Date()): Promise<ShowLimits> {
  const [user, subscriptionPlan] = await Promise.all([
    prisma.user.findUnique({
      where: { did: hostDid },
      select: {
        handle: true,
        giftPlan: true,
        giftPlanUntil: true,
        maxListeners: true,
        maxShowMinutes: true,
        limitsUntil: true,
      },
    }),
    subscriptionPlanFor(hostDid),
  ]);

  const resolved = resolvePlan(hostDid, user, subscriptionPlan, now);
  const base = PLAN_LIMITS[resolved.plan];
  if (!user) return { ...base, ...resolved };

  return {
    ...base,
    ...resolved,
    ...effectiveShowLimits(
      resolved.plan,
      { maxListeners: user.maxListeners, maxShowMinutes: user.maxShowMinutes, limitsUntil: user.limitsUntil },
      now
    ),
  };
}
