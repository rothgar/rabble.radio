// src/app/api/subscriptions/checkout/route.ts
//
// POST /api/subscriptions/checkout
//   body { plan: "plus" | "pro" } -> { url } | { updated: true, plan }
// Starts (or changes) a paid plan. A signed-in user with no
// active Stripe subscription gets a Checkout session url to redirect to;
// one already subscribed has their existing subscription's price changed
// in place, prorated, and reflected locally right away — no second
// subscription, no redirect. A user whose active plan comes from Google
// Play or the App Store instead gets a 409 pointing them to manage it
// there, so a second, parallel Stripe subscription is never started. 503
// while Stripe subscriptions aren't configured yet (subscriptionsEnabled).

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
import { GIFTABLE_PLANS, activeSubscriptionFor, type Plan } from '@/lib/plans';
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
      // A "past_due" row still grants its current plan (Stripe's own
      // retry schedule may yet recover it) but can't change plan in place
      // until that's resolved — otherwise its unpaid balance would ride
      // along onto a higher-priced plan for free.
      if (activeSub.status !== 'active' && activeSub.status !== 'trialing') {
        return jsonError(
          409,
          'subscription_past_due',
          "Resolve your current subscription's payment (Manage subscription) before changing plans."
        );
      }
      // Stamped before the Stripe call, not after: the request can take
      // long enough to cross a second boundary, and a stamp taken after
      // would claim to be newer than a webhook event Stripe actually
      // committed later but in the second the request started in.
      const syncedAt = new Date();
      const updated = await changeSubscriptionPlan(activeSub.externalId, plan);
      await syncSubscription(updated, syncedAt);
      return NextResponse.json({ updated: true, plan }, { status: 200 });
    }

    // No active Stripe subscription. Before starting a new one, make sure the
    // user isn't already paying through Google Play or the App Store — a second
    // subscription would bill them twice for the same plan. The mobile apps hide
    // their purchase buttons in this case; the web checkout is the one surface
    // with no such guard, so it refuses here.
    const activeElsewhere = await activeSubscriptionFor(user.did);
    if (activeElsewhere) {
      return jsonError(409, 'subscription_managed_elsewhere', managedElsewhereMessage(activeElsewhere.provider));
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
    // An upgrade's immediate charge (changeSubscriptionPlan,
    // payment_behavior: 'error_if_incomplete') failing throws a StripeError
    // rather than changing the plan — surface it as a clean 402 instead of
    // a 500.
    if (isStripeApiError(err)) {
      return jsonError(402, 'payment_required', 'The charge for this change could not be completed.');
    }
    throw err;
  }
}

// Where a non-Stripe subscription lives, so the refusal tells the user where to
// manage it instead of just blocking them.
function managedElsewhereMessage(provider: string): string {
  switch (provider) {
    case 'play':
      return 'You already have a subscription managed in Google Play. Manage it there to change plans.';
    case 'app_store':
      return 'You already have a subscription managed in the App Store. Manage it there to change plans.';
    default:
      return 'You already have an active subscription managed elsewhere. Manage it there to change plans.';
  }
}

function isStripeApiError(err: unknown): err is { type: string } {
  return (
    typeof err === 'object' &&
    err !== null &&
    typeof (err as { type?: unknown }).type === 'string' &&
    (err as { type: string }).type.startsWith('Stripe')
  );
}
