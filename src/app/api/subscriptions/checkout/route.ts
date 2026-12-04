// src/app/api/subscriptions/checkout/route.ts
//
// POST /api/subscriptions/checkout
//   body { plan: "plus" | "pro" } -> { url } | { updated: true, plan }
// Starts (or changes) a paid plan (issue #482). A signed-in user with no
// active Stripe subscription gets a Checkout session url to redirect to;
// one already subscribed has their existing subscription's price changed
// in place, prorated, and reflected locally right away — no second
// subscription, no redirect. 503 while Stripe subscriptions aren't
// configured yet (subscriptionsEnabled).

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError, readJson, requireUser } from '@/lib/api';
import { prisma } from '@/lib/db';
import {
  subscriptionsEnabled,
  createSubscriptionCheckoutSession,
  changeSubscriptionPlan,
  syncSubscription,
  activeStripeSubscriptionFor,
} from '@/lib/subscriptions';
import { GIFTABLE_PLANS, type Plan } from '@/lib/plans';
import { PaymentsConfigError } from '@/lib/payments';
import { originFromRequest } from '@/lib/spaces';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function isSubscribablePlan(value: unknown): value is Plan {
  return typeof value === 'string' && (GIFTABLE_PLANS as readonly string[]).includes(value);
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!subscriptionsEnabled()) {
    return jsonError(503, 'subscriptions_disabled', 'Subscriptions are not set up yet.');
  }

  const user = await requireUser();
  if (user instanceof NextResponse) return user;

  const body = await readJson<{ plan?: unknown }>(request, 'Body must be JSON.');
  if (body instanceof NextResponse) return body;
  if (!isSubscribablePlan(body.plan)) {
    return jsonError(400, 'validation_error', `plan must be one of: ${GIFTABLE_PLANS.join(', ')}.`);
  }
  const plan = body.plan;

  const [userRow, activeSub] = await Promise.all([
    prisma.user.findUnique({ where: { did: user.did }, select: { stripeCustomerId: true } }),
    activeStripeSubscriptionFor(user.did),
  ]);

  try {
    if (activeSub) {
      if (activeSub.plan === plan) {
        return jsonError(400, 'already_subscribed', `You are already on the ${plan} plan.`);
      }
      const updated = await changeSubscriptionPlan(activeSub.externalId, plan);
      await syncSubscription(updated);
      return NextResponse.json({ updated: true, plan }, { status: 200 });
    }

    const origin = originFromRequest(request);
    const { url } = await createSubscriptionCheckoutSession({
      did: user.did,
      plan,
      customerId: userRow?.stripeCustomerId ?? null,
      successUrl: `${origin}/plans?checkout=success`,
      cancelUrl: `${origin}/plans?checkout=cancelled`,
    });
    return NextResponse.json({ url }, { status: 200 });
  } catch (err) {
    if (err instanceof PaymentsConfigError) {
      return jsonError(503, 'subscriptions_disabled', 'Subscriptions are not set up yet.');
    }
    throw err;
  }
}
