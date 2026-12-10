// src/app/api/subscriptions/plans/route.ts
//
// GET /api/subscriptions/plans
// The Free/Plus/Pro comparison table plus the viewer's own plan, read from
// the server the way src/app/plans/page.tsx already does for the web — the
// mobile apps have no server-rendered page of their own (issue #484, #483).
// Signed out: `current` is null and the table shows limits only, like the
// web page's signed-out view.

import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/session';
import { limitsFor, activeSubscriptionFor, PLAN_DISPLAY_NAMES, PLAN_LIMITS, PLAN_PRICE_CENTS, type Plan } from '@/lib/plans';
import { stripeCustomerIdFor, getOrCreatePlayAccountId } from '@/lib/subscriptions';
import { playSubscriptionsEnabled, productIdForPlan } from '@/lib/google-play';
import type { PlansResponse } from '@/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const PLAN_ORDER: Plan[] = ['free', 'plus', 'pro'];

export async function GET(): Promise<NextResponse<PlansResponse>> {
  const user = await getCurrentUser();

  const [resolved, subscription, stripeCustomerId, playAccountId] = await Promise.all([
    user ? limitsFor(user.did) : Promise.resolve(null),
    user ? activeSubscriptionFor(user.did) : Promise.resolve(null),
    user ? stripeCustomerIdFor(user.did) : Promise.resolve(null),
    user ? getOrCreatePlayAccountId(user.did) : Promise.resolve(null),
  ]);

  const body: PlansResponse = {
    plans: PLAN_ORDER.map((plan) => ({
      plan,
      displayName: PLAN_DISPLAY_NAMES[plan],
      priceCents: PLAN_PRICE_CENTS[plan],
      limits: PLAN_LIMITS[plan],
    })),
    current: resolved
      ? { plan: resolved.plan, source: resolved.source, provider: resolved.source === 'subscription' ? (subscription?.provider ?? null) : null }
      : null,
    stripeCustomerId,
    play: {
      enabled: playSubscriptionsEnabled(),
      accountId: playAccountId,
      productIds: { plus: productIdForPlan('plus'), pro: productIdForPlan('pro') },
    },
  };
  return NextResponse.json(body, { status: 200 });
}
