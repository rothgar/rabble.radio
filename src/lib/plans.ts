// src/lib/plans.ts
//
// Plans (issue #478): every host or listener is Free, Plus ($3/mo) or Pro
// ($7/mo), plus the Admin tier a platform admin always gets whatever their
// plan. The plan is the highest of: an active paid subscription (a later
// issue adds a `Subscription` table fed by Stripe, the App Store and Google
// Play — subscriptionPlanFor stubs null until then), an admin-gifted plan
// (`giftPlan` + optional `giftPlanUntil` on User, src/lib/admin.ts), or
// Free. #476's per-host numeric overrides stay separate and layer on top
// of whichever plan this resolves (src/lib/show-limits.ts#showLimitsFor).
//
// PLAN_LIMITS is the one place every limit number lives; nothing elsewhere
// should hard-code one.

import { prisma } from '@/lib/db';
import { didAllowlist, isAllowlisted } from '@/lib/did-allowlist';

/** A plan a host or listener can be gifted or subscribe to. */
export type Plan = 'free' | 'plus' | 'pro';
/** A resolved plan, including the platform-admin tier no gift or subscription can grant. */
export type EffectivePlan = Plan | 'admin';

/** Plans an admin can gift from /admin; Free is the baseline, never gifted. */
export const GIFTABLE_PLANS: readonly Plan[] = ['plus', 'pro'];

/** Display labels — placeholders per the issue; kept in this one constant. */
export const PLAN_DISPLAY_NAMES: Record<EffectivePlan, string> = {
  free: 'Free',
  plus: 'Plus',
  pro: 'Pro',
  admin: 'Admin',
};

export interface PlanLimits {
  /** Enforced on join (src/lib/show-limits.ts). Null = no app-side cap —
   * still bounded by LiveKit's room `maxParticipants` and the project-wide
   * connection limit. */
  maxListeners: number | null;
  /** On stage, host included. Enforced by issue #485. Null = no cap. */
  maxStageSize: number | null;
  /** On air. Enforced on join and by the duration-cap sweep (src/lib/live.ts). Null = unlimited. */
  maxShowMinutes: number | null;
  /** Shows aired per rolling 7 days. Enforced by issue #479
   * (src/lib/weekly-show-limit.ts). Null = unlimited. */
  maxShowsPerWeek: number | null;
  /** Shows can be recorded into replays. Gate lands in its own issue. */
  canRecord: boolean;
  /** Published recordings get a podcast feed. Gate lands in its own issue. */
  hasPodcastFeed: boolean;
}

const FREE: PlanLimits = {
  maxListeners: 100,
  maxStageSize: 3,
  maxShowMinutes: 75,
  maxShowsPerWeek: 3,
  canRecord: false,
  hasPodcastFeed: false,
};
const PLUS: PlanLimits = {
  maxListeners: 250,
  maxStageSize: 6,
  maxShowMinutes: 120,
  maxShowsPerWeek: 10,
  canRecord: true,
  hasPodcastFeed: false,
};
const PRO: PlanLimits = {
  maxListeners: null,
  maxStageSize: 6,
  maxShowMinutes: null,
  maxShowsPerWeek: null,
  canRecord: true,
  hasPodcastFeed: true,
};
const ADMIN: PlanLimits = {
  maxListeners: null,
  maxStageSize: null,
  maxShowMinutes: null,
  maxShowsPerWeek: null,
  canRecord: true,
  hasPodcastFeed: true,
};

export const PLAN_LIMITS: Record<EffectivePlan, PlanLimits> = {
  free: FREE,
  plus: PLUS,
  pro: PRO,
  admin: ADMIN,
};

/** Where a resolved plan (other than "admin") came from. */
export type PlanSource = 'subscription' | 'gift' | 'free';

export interface ResolvedPlan {
  plan: EffectivePlan;
  source: PlanSource;
}

const PLAN_RANK: Record<Plan, number> = { free: 0, plus: 1, pro: 2 };

export interface PlanUserFields {
  handle: string;
  giftPlan: string | null;
  giftPlanUntil: Date | null;
}

function isPlatformAdmin(
  user: { did: string; handle: string } | null,
  env: Record<string, string | undefined>
): boolean {
  return isAllowlisted(user, didAllowlist(env.ADMIN_DIDS));
}

function isPlan(value: string | null): value is Plan {
  return value === 'free' || value === 'plus' || value === 'pro';
}

/**
 * Stub until a later issue adds a `Subscription` table fed by Stripe, the
 * App Store and Google Play: no one has an active subscription yet.
 */
export async function subscriptionPlanFor(_did: string): Promise<Plan | null> {
  return null;
}

/**
 * Resolve the effective plan from already-loaded fields and a subscription
 * lookup done by the caller, so `showLimitsFor` (src/lib/show-limits.ts)
 * can share one `User` row between plan and legacy-override resolution
 * instead of querying twice.
 */
export function resolvePlan(
  hostDid: string,
  user: PlanUserFields | null,
  subscriptionPlan: Plan | null,
  now: Date,
  env: Record<string, string | undefined> = process.env
): ResolvedPlan {
  if (isPlatformAdmin(user ? { did: hostDid, handle: user.handle } : null, env)) {
    return { plan: 'admin', source: 'free' };
  }

  const giftPlan = user?.giftPlan ?? null;
  const giftPlanUntil = user?.giftPlanUntil ?? null;
  const giftActive = isPlan(giftPlan) && (giftPlanUntil === null || giftPlanUntil > now) ? giftPlan : null;

  const candidates: { plan: Plan; source: PlanSource }[] = [];
  if (subscriptionPlan) candidates.push({ plan: subscriptionPlan, source: 'subscription' });
  if (giftActive) candidates.push({ plan: giftActive, source: 'gift' });
  if (candidates.length === 0) return { plan: 'free', source: 'free' };

  return candidates.sort((a, b) => PLAN_RANK[b.plan] - PLAN_RANK[a.plan])[0];
}

/** Resolve a user's or host's effective plan: an active subscription, an
 * active gift, or Free — whichever is most generous — or Admin for a
 * platform admin whatever else is true. */
export async function planFor(hostDid: string, now: Date = new Date()): Promise<ResolvedPlan> {
  const [user, subscriptionPlan] = await Promise.all([
    prisma.user.findUnique({
      where: { did: hostDid },
      select: { handle: true, giftPlan: true, giftPlanUntil: true },
    }),
    subscriptionPlanFor(hostDid),
  ]);
  return resolvePlan(hostDid, user, subscriptionPlan, now);
}

/** A user's or host's effective plan and limits, with no legacy
 * per-host override applied (src/lib/show-limits.ts#showLimitsFor layers
 * that on top). */
export async function limitsFor(hostDid: string, now: Date = new Date()): Promise<PlanLimits & ResolvedPlan> {
  const resolved = await planFor(hostDid, now);
  return { ...PLAN_LIMITS[resolved.plan], ...resolved };
}
