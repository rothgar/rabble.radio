// src/lib/tips.ts
//
// Service functions for the Tip model (issue #260): start a tip alongside
// its Stripe Checkout session, then flip it to "paid"/"expired" from the
// webhook (src/app/api/tips/webhook/route.ts). A host's first paid tip
// stamps User.firstTipAt, which is what the supporter badge beside a host's
// name (src/components/SupporterBadge.tsx) reads.

import { prisma } from '@/lib/db';
import { createTipCheckoutSession, TIP_MIN_CENTS, TIP_MAX_CENTS } from '@/lib/payments';
import { logger } from '@/lib/logger';

export class TipValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TipValidationError';
  }
}

function assertValidAmount(amountCents: unknown): number {
  if (typeof amountCents !== 'number' || !Number.isInteger(amountCents)) {
    throw new TipValidationError('amountCents must be a whole number of cents.');
  }
  if (amountCents < TIP_MIN_CENTS || amountCents > TIP_MAX_CENTS) {
    throw new TipValidationError(
      `amountCents must be between ${TIP_MIN_CENTS} and ${TIP_MAX_CENTS}.`
    );
  }
  return amountCents;
}

export interface StartTipInput {
  hostDid: string;
  hostName: string;
  spaceId?: string | null;
  amountCents: unknown;
  successUrl: string;
  cancelUrl: string;
}

/** Validate the amount, create the Stripe Checkout session, and record the pending Tip. */
export async function startTip(input: StartTipInput): Promise<{ url: string }> {
  const amountCents = assertValidAmount(input.amountCents);
  const session = await createTipCheckoutSession({
    hostDid: input.hostDid,
    hostName: input.hostName,
    spaceId: input.spaceId ?? null,
    amountCents,
    successUrl: input.successUrl,
    cancelUrl: input.cancelUrl,
  });
  await prisma.tip.create({
    data: {
      hostDid: input.hostDid,
      spaceId: input.spaceId ?? null,
      amountCents,
      stripeCheckoutSessionId: session.id,
    },
  });
  return { url: session.url };
}

/**
 * Webhook: a Checkout session actually completed with money moved. Looks up
 * the Tip by Stripe's session id, so unrecognised sessions (another Stripe
 * integration sharing the account, a replayed test event) are ignored
 * rather than throwing. Idempotent: Stripe redelivers events, and a Tip
 * already marked "paid" is left alone.
 */
export async function markTipPaid(
  stripeCheckoutSessionId: string,
  stripePaymentIntentId: string | null
): Promise<void> {
  const tip = await prisma.tip.findUnique({ where: { stripeCheckoutSessionId } });
  if (!tip) {
    logger.warn('tips.webhook.unknown_session', { stripeCheckoutSessionId });
    return;
  }
  if (tip.status === 'paid') return;
  await prisma.tip.update({
    where: { id: tip.id },
    data: { status: 'paid', paidAt: new Date(), stripePaymentIntentId },
  });
  await prisma.user.updateMany({
    where: { did: tip.hostDid, firstTipAt: null },
    data: { firstTipAt: new Date() },
  });
}

/** Webhook: a Checkout session expired or its delayed payment method failed. */
export async function expireTip(stripeCheckoutSessionId: string, status: 'expired' | 'failed'): Promise<void> {
  await prisma.tip.updateMany({
    where: { stripeCheckoutSessionId, status: 'pending' },
    data: { status },
  });
}
