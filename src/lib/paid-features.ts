// src/lib/paid-features.ts
//
// Features that need a paid plan, any tier: scheduling a show and
// restricting who can join one (issue #331's audiences). The plan model
// (issue #478) isn't built yet, so for now "paid" means what the platform
// can already grant: a platform admin, or a host with an active admin gift
// (#476's per-host limit override on User). When #478 lands, the body of
// `canUsePaidFeatures` becomes "planFor(did) is not Free" and nothing that
// calls it changes.

import { prisma } from '@/lib/db';
// The ADMIN_DIDS check itself, not src/lib/admin.ts: that module pulls in
// LiveKit and the live-show sweep, which a page rendering the create form
// has no use for.
import { didAllowlist, isAllowlisted } from '@/lib/did-allowlist';

/** Shown wherever a locked option explains itself, and returned by the API. */
export const PAID_FEATURE_MESSAGES = {
  schedule: 'Scheduling a show is part of a paid plan.',
  audience: 'Choosing who can join is part of a paid plan.',
} as const;

/** The error code the create and edit routes return for a locked feature. */
export const PLAN_REQUIRED = 'plan_required';

export async function canUsePaidFeatures(
  user: { did: string; handle: string },
  now: Date = new Date()
): Promise<boolean> {
  if (isAllowlisted(user, didAllowlist(process.env.ADMIN_DIDS))) return true;
  const row = await prisma.user.findUnique({
    where: { did: user.did },
    select: { maxListeners: true, maxShowMinutes: true, limitsUntil: true },
  });
  if (!row) return false;
  const gifted = row.maxListeners !== null || row.maxShowMinutes !== null;
  const active = row.limitsUntil === null || row.limitsUntil > now;
  return gifted && active;
}
