// src/lib/paid-features.ts
//
// Features that need a paid plan, any tier: scheduling a show and
// restricting who can join one (issue #331's audiences). "Paid" is whatever
// planFor (src/lib/plans.ts) resolves above Free: a platform admin, an
// active subscription, or an active admin-gifted plan. #476's per-host
// numeric overrides (maxListeners/maxShowMinutes/limitsUntil) are a
// separate, narrower cap layered on top by showLimitsFor
// (src/lib/show-limits.ts) and don't imply a paid plan.

import { planFor, PLAN_DISPLAY_NAMES } from '@/lib/plans';

/** Shown wherever a locked option explains itself, and returned by the API. */
export const PAID_FEATURE_MESSAGES = {
  schedule: 'Scheduling a show is part of a paid plan.',
  audience: 'Choosing who can join is part of a paid plan.',
  podcastPublish: `Publishing episodes to your podcast feed is part of the ${PLAN_DISPLAY_NAMES.pro} plan.`,
  cohost: 'Inviting co-hosts is part of a paid plan.',
} as const;

/** The error code the create and edit routes return for a locked feature. */
export const PLAN_REQUIRED = 'plan_required';

export async function canUsePaidFeatures(
  user: { did: string; handle: string },
  now: Date = new Date()
): Promise<boolean> {
  const { plan } = await planFor(user.did, now);
  return plan !== 'free';
}
