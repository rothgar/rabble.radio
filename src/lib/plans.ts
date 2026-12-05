// src/lib/plans.ts
//
// Plans: every host or listener is Free, Plus ($3/mo) or Pro ($7/mo), plus
// the Admin tier a platform admin always gets whatever their plan. The plan
// is the highest of: an active paid subscription (the `Subscription` table,
// fed by Stripe today and the App Store and Google Play as they land), an
// admin-gifted plan (`giftPlan` + optional `giftPlanUntil` on User,
// src/lib/admin.ts), or Free. Per-host numeric overrides stay separate and
// layer on top of whichever plan this resolves
// (src/lib/show-limits.ts#showLimitsFor).
//
// PLAN_LIMITS is the one place every limit number lives; nothing elsewhere
// should hard-code one.

import { prisma } from '@/lib/db';
import { chunk } from '@/lib/bind-limit';
import { didAllowlist, isAllowlisted } from '@/lib/did-allowlist';
import { activePlanWhere } from '@/lib/subscriptions';
import type { PlanBadge } from '@/lib/plan-badge';

// The type only. The guards stay in @/lib/plan-badge and are imported from
// there: re-exporting them here would hand a client component a path to the
// badge helpers through the module that pulls in Prisma, which is the one
// thing splitting plan-badge.ts out was for.
export type { PlanBadge };

/** A plan a host or listener can be gifted or subscribe to. */
export type Plan = 'free' | 'plus' | 'pro';
/** A resolved plan, including the platform-admin tier no gift or subscription can grant. */
export type EffectivePlan = Plan | 'admin';

/** Plans an admin can gift from /admin; Free is the baseline, never gifted. */
export const GIFTABLE_PLANS: readonly Plan[] = ['plus', 'pro'];

/** Display names (owner's decision): Free is "Pirate", Plus
 * is "DJ", Pro is "Producer". Internal plan ids (free/plus/pro) are
 * unchanged everywhere else — types, the database, webhooks, Stripe product
 * metadata — only this display label changes. */
export const PLAN_DISPLAY_NAMES: Record<EffectivePlan, string> = {
  free: 'Pirate',
  plus: 'DJ',
  pro: 'Producer',
  admin: 'Admin',
};

/** Monthly price in whole cents, for the Plans page; Stripe's
 * own price objects (STRIPE_PRICE_PLUS/STRIPE_PRICE_PRO) are the actual
 * source of truth charged, this is display-only. */
export const PLAN_PRICE_CENTS: Record<Plan, number> = {
  free: 0,
  plus: 300,
  pro: 700,
};

export interface PlanLimits {
  /** Enforced on join (src/lib/show-limits.ts). Null = no app-side cap —
   * still bounded by LiveKit's room `maxParticipants` and the project-wide
   * connection limit. */
  maxListeners: number | null;
  /** On stage, host included, co-hosts and speakers with publish rights,
   * plus pending invites. Enforced by src/lib/stage.ts. Null = no cap. */
  maxStageSize: number | null;
  /** On air. Enforced on join and by the duration-cap sweep (src/lib/live.ts). Null = unlimited. */
  maxShowMinutes: number | null;
  /** Shows aired per rolling 7 days. Enforced by the weekly show limit
   * (src/lib/weekly-show-limit.ts). Null = unlimited. */
  maxShowsPerWeek: number | null;
  /** Time in the audience (not on stage, not a host's own shows) per
   * rolling 7 days. Enforced on join and by the backstop sweep
   * (src/lib/listen-limit.ts). Null = unlimited. */
  maxListenSecondsPerWeek: number | null;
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
  maxListenSecondsPerWeek: 4 * 60 * 60,
  canRecord: false,
  hasPodcastFeed: false,
};
const PLUS: PlanLimits = {
  maxListeners: 250,
  maxStageSize: 6,
  maxShowMinutes: 120,
  maxShowsPerWeek: 10,
  maxListenSecondsPerWeek: null,
  canRecord: true,
  hasPodcastFeed: false,
};
const PRO: PlanLimits = {
  maxListeners: null,
  maxStageSize: 6,
  maxShowMinutes: null,
  maxShowsPerWeek: null,
  maxListenSecondsPerWeek: null,
  canRecord: true,
  hasPodcastFeed: true,
};
const ADMIN: PlanLimits = {
  maxListeners: null,
  maxStageSize: null,
  maxShowMinutes: null,
  maxShowsPerWeek: null,
  maxListenSecondsPerWeek: null,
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
 * The highest plan among this did's active subscription rows, across every
 * provider (Stripe today, App Store and Google Play as they land) — so a
 * listener who bought in two places isn't downgraded by one lapsing. Null
 * when none is active. `activePlanWhere` also drops a row past its own
 * `currentPeriodEnd` (plus a grace window) even if its status still says
 * active — a safety net for a webhook that never arrived (security review).
 */
export async function subscriptionPlanFor(did: string, now: Date = new Date()): Promise<Plan | null> {
  const active = await activeSubscriptionFor(did, now);
  return active?.plan ?? null;
}

export interface ActiveSubscription {
  plan: Plan;
  /** "stripe", "app_store" or "play" — whichever provider granted the
   * winning plan, so a client can point a subscriber at the right place to
   * manage it instead of offering a second purchase (the iOS Plans screen:
   * "A user who already subscribes through Stripe or Play sees their plan
   * and where to manage it, not a second purchase."). */
  provider: string;
}

/** Same ranking and active-row criteria as subscriptionPlanFor, but keeping
 * which provider granted the winning plan. */
export async function activeSubscriptionFor(did: string, now: Date = new Date()): Promise<ActiveSubscription | null> {
  const rows = await prisma.subscription.findMany({
    where: { did, ...activePlanWhere(now) },
    select: { plan: true, provider: true },
  });
  const candidates = rows.filter((r): r is ActiveSubscription => isPlan(r.plan));
  if (candidates.length === 0) return null;
  return candidates.sort((a, b) => PLAN_RANK[b.plan] - PLAN_RANK[a.plan])[0];
}

/**
 * The provider behind a user's active subscription plan, for the mobile
 * Plans screen (issue #484): a subscriber who bought through one store
 * shouldn't be offered a second purchase through another. Same ranking as
 * `subscriptionPlanFor` (the highest plan across providers wins); its
 * provider rides along.
 */
export async function activeSubscriptionFor(
  did: string,
  now: Date = new Date()
): Promise<{ plan: Plan; provider: string } | null> {
  const rows = await prisma.subscription.findMany({
    where: { did, ...activePlanWhere(now) },
    select: { plan: true, provider: true },
  });
  const valid = rows.filter((r): r is { plan: Plan; provider: string } => isPlan(r.plan));
  if (valid.length === 0) return null;
  return valid.sort((a, b) => PLAN_RANK[b.plan] - PLAN_RANK[a.plan])[0];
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
    subscriptionPlanFor(hostDid, now),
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

// ---------- Plan badge ----------
//
// The badge type and its guard live in src/lib/plan-badge.ts so the browser
// can import them without this module's Prisma client. Resolving one from a
// plan is here, beside the plan it derives from. The badge deliberately
// reverses the earlier withholding of `hostPlan`: the owner's decision is
// that a person's paid tier is fine to see, and should be visible as a small
// reward.

/**
 * The badge a resolved plan earns, or null for Pirate.
 *
 * A platform admin reads as Producer (owner's decision). That rewards the
 * top tier without re-opening the admin-disclosure question: because admin
 * and Pro are indistinguishable here, no avatar tells a stranger who is on
 * the `ADMIN_DIDS` allowlist. Moderators get nothing of their own —
 * `isModerator` never enters this — unless they separately hold a paid or
 * gifted plan.
 */
export function badgeForPlan(plan: EffectivePlan): PlanBadge | null {
  if (plan === 'plus') return 'dj';
  if (plan === 'pro' || plan === 'admin') return 'producer';
  return null;
}

/**
 * Badges for many dids at once: two chunked queries whatever the list
 * length, never `planFor` in a loop. `GET /api/users` resolves up to 100
 * identities a call and the live room calls it on every roster change, so
 * a per-did resolution here would be a query storm during a busy show.
 *
 * Dids with no badge are absent from the map rather than mapped to null,
 * which keeps it small — most people are on Pirate. A did with no `User`
 * row (an `anon:` listener, or someone who has never signed in) resolves to
 * no badge, as does one whose gift expired or whose subscription lapsed:
 * nothing here is stored, so a border is lost the moment the plan behind it
 * is.
 */
export async function planBadgesFor(
  dids: string[],
  now: Date = new Date(),
  env: Record<string, string | undefined> = process.env
): Promise<Map<string, PlanBadge>> {
  const badges = new Map<string, PlanBadge>();
  const unique = Array.from(new Set(dids.filter((d) => typeof d === 'string' && d.length > 0)));
  if (unique.length === 0) return badges;

  const users = new Map<string, PlanUserFields>();
  const subscriptions = new Map<string, Plan>();
  for (const batch of chunk(unique)) {
    const [userRows, subscriptionRows] = await Promise.all([
      prisma.user.findMany({
        where: { did: { in: batch } },
        select: { did: true, handle: true, giftPlan: true, giftPlanUntil: true },
      }),
      prisma.subscription.findMany({
        where: { did: { in: batch }, ...activePlanWhere(now) },
        select: { did: true, plan: true },
      }),
    ]);
    for (const row of userRows) {
      users.set(row.did, { handle: row.handle, giftPlan: row.giftPlan, giftPlanUntil: row.giftPlanUntil });
    }
    // Highest plan wins across providers, the same rule subscriptionPlanFor
    // applies for one did: two places bought from, one lapsing, no downgrade.
    for (const row of subscriptionRows) {
      if (!isPlan(row.plan)) continue;
      const current = subscriptions.get(row.did);
      if (!current || PLAN_RANK[row.plan] > PLAN_RANK[current]) subscriptions.set(row.did, row.plan);
    }
  }

  for (const did of unique) {
    const { plan } = resolvePlan(did, users.get(did) ?? null, subscriptions.get(did) ?? null, now, env);
    const badge = badgeForPlan(plan);
    if (badge) badges.set(did, badge);
  }
  return badges;
}

/** One did's badge. Prefer {@link planBadgesFor} for anything plural. */
export async function planBadgeFor(did: string, now: Date = new Date()): Promise<PlanBadge | null> {
  return badgeForPlan((await planFor(did, now)).plan);
}
