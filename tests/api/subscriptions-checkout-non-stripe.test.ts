// tests/api/subscriptions-checkout-non-stripe.test.ts
// POST /api/subscriptions/checkout must refuse to start a Stripe
// subscription for a user whose active plan already comes from Google Play
// or the App Store — otherwise they are billed twice for the same plan.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { m, PaymentsConfigError } = vi.hoisted(() => {
  class PaymentsConfigError extends Error {}
  return {
    m: {
      getCurrentUser: vi.fn(),
      findUniqueUser: vi.fn(),
      subscriptionsEnabled: vi.fn(),
      createSubscriptionCheckoutSession: vi.fn(),
      changeSubscriptionPlan: vi.fn(),
      syncSubscription: vi.fn(async () => undefined),
      activeStripeSubscriptionFor: vi.fn(),
      activeSubscriptionFor: vi.fn(),
    },
    PaymentsConfigError,
  };
});

vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/db', () => ({ prisma: { user: { findUnique: m.findUniqueUser } } }));
vi.mock('@/lib/subscriptions', () => ({
  subscriptionsEnabled: m.subscriptionsEnabled,
  createSubscriptionCheckoutSession: m.createSubscriptionCheckoutSession,
  changeSubscriptionPlan: m.changeSubscriptionPlan,
  syncSubscription: m.syncSubscription,
  activeStripeSubscriptionFor: m.activeStripeSubscriptionFor,
}));
vi.mock('@/lib/payments', () => ({ PaymentsConfigError }));
vi.mock('@/lib/spaces', () => ({ originFromRequest: () => 'https://rabble.radio' }));
vi.mock('@/lib/plans', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/plans')>()),
  activeSubscriptionFor: m.activeSubscriptionFor,
}));

import { POST } from '@/app/api/subscriptions/checkout/route';

const VIEWER = { did: 'did:plc:alice', handle: 'alice.test', displayName: 'Alice' };

function post(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/subscriptions/checkout', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.subscriptionsEnabled.mockReturnValue(true);
  m.getCurrentUser.mockResolvedValue(VIEWER);
  m.findUniqueUser.mockResolvedValue({ stripeCustomerId: null });
  // No Stripe subscription of any kind.
  m.activeStripeSubscriptionFor.mockResolvedValue(null);
  // No active subscription from any provider unless a test says otherwise.
  m.activeSubscriptionFor.mockResolvedValue(null);
});

describe('POST /api/subscriptions/checkout with an active non-Stripe subscription', () => {
  it('refuses to start a Stripe subscription when an active Google Play subscription exists', async () => {
    m.activeSubscriptionFor.mockResolvedValue({ plan: 'plus', provider: 'play' });
    const res = await POST(post({ plan: 'plus' }));
    // Must be refused, not handed a Checkout session for a second subscription.
    expect(res.status).toBe(409);
    expect(m.createSubscriptionCheckoutSession).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body.url).toBeUndefined();
    expect(body.error).toBe('subscription_managed_elsewhere');
    // The message names where the subscription lives.
    expect(JSON.stringify(body)).toMatch(/play/i);
  });

  it('refuses to start a Stripe subscription when an active App Store subscription exists', async () => {
    m.activeSubscriptionFor.mockResolvedValue({ plan: 'pro', provider: 'app_store' });
    const res = await POST(post({ plan: 'pro' }));
    expect(res.status).toBe(409);
    expect(m.createSubscriptionCheckoutSession).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body.url).toBeUndefined();
    expect(body.error).toBe('subscription_managed_elsewhere');
    expect(JSON.stringify(body)).toMatch(/app store/i);
  });

  it('still creates a Checkout session when there is no subscription at all', async () => {
    m.activeSubscriptionFor.mockResolvedValue(null);
    m.createSubscriptionCheckoutSession.mockResolvedValue({ id: 'cs_1', url: 'https://checkout.stripe.com/pay/cs_1' });
    const res = await POST(post({ plan: 'plus' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: 'https://checkout.stripe.com/pay/cs_1' });
  });
});
