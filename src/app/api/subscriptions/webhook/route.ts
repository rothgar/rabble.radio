// src/app/api/subscriptions/webhook/route.ts
//
// POST /api/subscriptions/webhook
//
// Receives Stripe webhooks for subscriptions (issue #482): keeps the shared
// `Subscription` table (src/lib/plans.ts#subscriptionPlanFor) in sync.
// Verified with constructWebhookEvent against its own
// STRIPE_SUBSCRIPTIONS_WEBHOOK_SECRET (src/lib/payments.ts) — a separate
// endpoint and secret from the tips webhook's.
//
// `customer.subscription.created/updated/deleted` carry the subscription's
// full current state and are synced through that payload
// (src/lib/subscriptions.ts#syncSubscription). A terminal payload
// (canceled/incomplete_expired) always applies, whatever its timestamp; a
// non-terminal payload applies only over a row from strictly before the
// event's own second — a same-second row already holding that same content
// is a no-op, and a genuine same-second conflict with another event is
// resolved by a live Stripe read instead of either payload (issue #573).
// That same resolution also covers two same-second deliveries racing to
// create the very first row: the loser's `create` fails on the unique
// constraint, and is resolved the same way rather than dropped (issue
// #690). A completed subscription Checkout only saves the Stripe customer
// id here — Stripe fires a paired `customer.subscription.created` with the
// actual row. A renewal's `invoice.payment_failed` is logged only: Stripe
// also fires `customer.subscription.updated` for that same status change
// to "past_due", which is what syncs it.

import { NextResponse, type NextRequest } from 'next/server';
import { constructWebhookEvent, PaymentsConfigError } from '@/lib/payments';
import { syncSubscription, saveStripeCustomerId } from '@/lib/subscriptions';
import { createLogger, correlationIdFromRequest } from '@/lib/logger';
import type Stripe from 'stripe';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const WEBHOOK_SECRET_ENV_VAR = 'STRIPE_SUBSCRIPTIONS_WEBHOOK_SECRET';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const log = createLogger({ correlationId: correlationIdFromRequest(request) });
  const body = await request.text();
  const signature = request.headers.get('stripe-signature') ?? '';

  let event: Stripe.Event;
  try {
    event = await constructWebhookEvent(body, signature, process.env, WEBHOOK_SECRET_ENV_VAR);
  } catch (err) {
    if (err instanceof PaymentsConfigError) {
      log.error('subscriptions.webhook.misconfigured', { err });
      return NextResponse.json({ error: 'stripe_misconfigured' }, { status: 500 });
    }
    log.warn('subscriptions.webhook.rejected', { err });
    return NextResponse.json({ error: 'invalid_signature' }, { status: 401 });
  }

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object as Stripe.Checkout.Session;
    if (session.mode !== 'subscription') {
      return NextResponse.json({ ok: true, ignored: event.type }, { status: 200 });
    }
    const did = session.client_reference_id ?? (session.metadata?.did as string | undefined) ?? null;
    const customerId = typeof session.customer === 'string' ? session.customer : (session.customer?.id ?? null);
    if (did && customerId) await saveStripeCustomerId(did, customerId);
    log.info('subscriptions.webhook.checkout_completed', { did, customerId });
    return NextResponse.json({ ok: true, event: event.type }, { status: 200 });
  }

  if (
    event.type === 'customer.subscription.created' ||
    event.type === 'customer.subscription.updated' ||
    event.type === 'customer.subscription.deleted'
  ) {
    const subscription = event.data.object as Stripe.Subscription;
    // The event's own `created` (not "now"): syncSubscription uses it to
    // refuse an older, late/retried delivery that arrives after a newer
    // one already wrote the row (security review, issue #482).
    await syncSubscription(subscription, new Date(event.created * 1000));
    log.info('subscriptions.webhook.subscription_synced', { subscriptionId: subscription.id, type: event.type });
    return NextResponse.json({ ok: true, event: event.type }, { status: 200 });
  }

  if (event.type === 'invoice.payment_failed') {
    const invoice = event.data.object as Stripe.Invoice;
    // `invoice.subscription` moved under `parent.subscription_details` in
    // this Stripe API version.
    const subscriptionField = invoice.parent?.subscription_details?.subscription;
    const subscriptionId = typeof subscriptionField === 'string' ? subscriptionField : (subscriptionField?.id ?? null);
    log.info('subscriptions.webhook.payment_failed', { subscriptionId });
    return NextResponse.json({ ok: true, event: event.type }, { status: 200 });
  }

  return NextResponse.json({ ok: true, ignored: event.type }, { status: 200 });
}
