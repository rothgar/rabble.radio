// src/lib/payments.ts
//
// Stripe Checkout tips for hosts (issue #260). The client is built on
// `Stripe.createFetchHttpClient()` because Workers has no `node:https`;
// webhook verification uses `constructEventAsync` with
// `Stripe.createSubtleCryptoProvider()` because Workers has no `node:crypto`
// — the same discipline src/lib/atproto.ts applies by calling XRPC over
// plain `fetch` instead of the `@atproto/api` Agent class.
//
// Configuration (env vars):
//   STRIPE_SECRET_KEY     Stripe secret key (sk_live_/sk_test_...).
//   STRIPE_WEBHOOK_SECRET Signing secret for POST /api/tips/webhook (whsec_...).
// Tipping is off (startTip/getStripeClient throw) until STRIPE_SECRET_KEY is
// set; everything else works without it.

import Stripe from 'stripe';

export class PaymentsConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PaymentsConfigError';
  }
}

/** Smallest and largest tip a listener can choose, in whole cents (USD). */
export const TIP_MIN_CENTS = 100;
export const TIP_MAX_CENTS = 50_000;

let cachedClient: Stripe | null = null;
let cachedKey: string | null = null;

/** Trim an env var and treat blank as unset; shared with src/lib/subscriptions.ts. */
export function readEnv(name: string, env: Record<string, string | undefined>): string | undefined {
  const raw = env[name];
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/** Whether STRIPE_SECRET_KEY is configured; callers use this to 503 instead of throwing. */
export function tipsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(readEnv('STRIPE_SECRET_KEY', env));
}

/** Lazily build (and cache) the fetch-based Stripe client. */
export function getStripeClient(env: Record<string, string | undefined> = process.env): Stripe {
  const key = readEnv('STRIPE_SECRET_KEY', env);
  if (!key) {
    throw new PaymentsConfigError('STRIPE_SECRET_KEY is not configured.');
  }
  if (cachedClient && cachedKey === key) return cachedClient;
  cachedClient = new Stripe(key, { httpClient: Stripe.createFetchHttpClient() });
  cachedKey = key;
  return cachedClient;
}

export interface CreateTipCheckoutInput {
  hostDid: string;
  hostName: string;
  spaceId?: string | null;
  /** Whole cents, already validated by the caller (src/lib/tips.ts). */
  amountCents: number;
  successUrl: string;
  cancelUrl: string;
}

/** Create the Stripe Checkout session a listener is redirected to. */
export async function createTipCheckoutSession(
  input: CreateTipCheckoutInput,
  env: Record<string, string | undefined> = process.env
): Promise<{ id: string; url: string }> {
  const stripe = getStripeClient(env);
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    line_items: [
      {
        price_data: {
          currency: 'usd',
          unit_amount: input.amountCents,
          product_data: { name: `Tip for ${input.hostName} on Rabble Radio` },
        },
        quantity: 1,
      },
    ],
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    metadata: {
      hostDid: input.hostDid,
      spaceId: input.spaceId ?? '',
    },
  });
  if (!session.url) {
    throw new PaymentsConfigError('Stripe did not return a Checkout URL.');
  }
  return { id: session.id, url: session.url };
}

/**
 * Verify and parse a Stripe webhook request without node:crypto.
 * `secretEnvVar` lets a second endpoint (src/app/api/subscriptions/webhook)
 * sign with its own secret instead of the tips webhook's.
 */
export async function constructWebhookEvent(
  payload: string,
  signature: string,
  env: Record<string, string | undefined> = process.env,
  secretEnvVar: string = 'STRIPE_WEBHOOK_SECRET'
): Promise<Stripe.Event> {
  const secret = readEnv(secretEnvVar, env);
  if (!secret) {
    throw new PaymentsConfigError(`${secretEnvVar} is not configured.`);
  }
  const stripe = getStripeClient(env);
  return stripe.webhooks.constructEventAsync(
    payload,
    signature,
    secret,
    undefined,
    Stripe.createSubtleCryptoProvider()
  );
}
