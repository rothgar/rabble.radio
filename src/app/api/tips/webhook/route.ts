// src/app/api/tips/webhook/route.ts
//
// POST /api/tips/webhook
//
// Receives Stripe webhooks for Checkout tips (issue #260) and flips a Tip
// from "pending" to "paid" once Stripe confirms the Checkout session
// actually completed with money moved — this is what "verified" means for
// the supporter badge, not merely that the Checkout session was created.
// Verified with constructWebhookEvent (src/lib/payments.ts); anything that
// fails signature verification gets a 401. Other event types are
// acknowledged and ignored.

import { NextResponse, type NextRequest } from 'next/server';
import { constructWebhookEvent, PaymentsConfigError } from '@/lib/payments';
import { markTipPaid, expireTip } from '@/lib/tips';
import { createLogger, correlationIdFromRequest } from '@/lib/logger';
import type Stripe from 'stripe';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const log = createLogger({ correlationId: correlationIdFromRequest(request) });
  const body = await request.text();
  const signature = request.headers.get('stripe-signature') ?? '';

  let event: Stripe.Event;
  try {
    event = await constructWebhookEvent(body, signature);
  } catch (err) {
    if (err instanceof PaymentsConfigError) {
      log.error('tips.webhook.misconfigured', { err });
      return NextResponse.json({ error: 'stripe_misconfigured' }, { status: 500 });
    }
    log.warn('tips.webhook.rejected', { err });
    return NextResponse.json({ error: 'invalid_signature' }, { status: 401 });
  }

  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    const session = event.data.object as Stripe.Checkout.Session;
    if (session.payment_status === 'paid') {
      const paymentIntent =
        typeof session.payment_intent === 'string'
          ? session.payment_intent
          : (session.payment_intent?.id ?? null);
      await markTipPaid(session.id, paymentIntent);
      log.info('tips.webhook.paid', { sessionId: session.id });
    }
    return NextResponse.json({ ok: true, event: event.type }, { status: 200 });
  }

  if (event.type === 'checkout.session.expired') {
    const session = event.data.object as Stripe.Checkout.Session;
    await expireTip(session.id, 'expired');
    return NextResponse.json({ ok: true, event: event.type }, { status: 200 });
  }

  if (event.type === 'checkout.session.async_payment_failed') {
    const session = event.data.object as Stripe.Checkout.Session;
    await expireTip(session.id, 'failed');
    return NextResponse.json({ ok: true, event: event.type }, { status: 200 });
  }

  return NextResponse.json({ ok: true, ignored: event.type }, { status: 200 });
}
