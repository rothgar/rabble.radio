// tests/api/subscriptions-checkout.test.ts — POST /api/subscriptions/checkout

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
  m.activeStripeSubscriptionFor.mockResolvedValue(null);
});

describe('POST /api/subscriptions/checkout', () => {
  it('503s while Stripe subscriptions are not configured', async () => {
    m.subscriptionsEnabled.mockReturnValue(false);
    const res = await POST(post({ plan: 'plus' }));
    expect(res.status).toBe(503);
    expect(m.createSubscriptionCheckoutSession).not.toHaveBeenCalled();
  });

  it('401s when signed out', async () => {
    m.getCurrentUser.mockResolvedValue(null);
    const res = await POST(post({ plan: 'plus' }));
    expect(res.status).toBe(401);
  });

  it('400s on an invalid plan', async () => {
    const res = await POST(post({ plan: 'ultra' }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('validation_error');
  });

  it('creates a Checkout session carrying the DID when there is no active subscription', async () => {
    m.createSubscriptionCheckoutSession.mockResolvedValue({ id: 'cs_1', url: 'https://checkout.stripe.com/pay/cs_1' });
    const res = await POST(post({ plan: 'plus' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: 'https://checkout.stripe.com/pay/cs_1' });
    expect(m.createSubscriptionCheckoutSession).toHaveBeenCalledWith({
      did: 'did:plc:alice',
      plan: 'plus',
      customerId: null,
      successUrl: 'https://rabble.radio/plans?checkout=success',
      cancelUrl: 'https://rabble.radio/plans?checkout=cancelled',
    });
  });

  it('reuses the existing Stripe customer id for a Checkout session', async () => {
    m.findUniqueUser.mockResolvedValue({ stripeCustomerId: 'cus_1' });
    m.createSubscriptionCheckoutSession.mockResolvedValue({ id: 'cs_1', url: 'https://checkout.stripe.com/pay/cs_1' });
    await POST(post({ plan: 'pro' }));
    expect(m.createSubscriptionCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({ customerId: 'cus_1' })
    );
  });

  it('upgrade path: changes an existing subscription in place instead of starting a second one', async () => {
    m.activeStripeSubscriptionFor.mockResolvedValue({ externalId: 'sub_1', plan: 'plus' });
    m.changeSubscriptionPlan.mockResolvedValue({ id: 'sub_1', status: 'active', plan: 'pro' });
    const res = await POST(post({ plan: 'pro' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ updated: true, plan: 'pro' });
    expect(m.changeSubscriptionPlan).toHaveBeenCalledWith('sub_1', 'pro');
    expect(m.syncSubscription).toHaveBeenCalledWith({ id: 'sub_1', status: 'active', plan: 'pro' });
    expect(m.createSubscriptionCheckoutSession).not.toHaveBeenCalled();
  });

  it('400s when already on the requested plan', async () => {
    m.activeStripeSubscriptionFor.mockResolvedValue({ externalId: 'sub_1', plan: 'pro' });
    const res = await POST(post({ plan: 'pro' }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('already_subscribed');
    expect(m.changeSubscriptionPlan).not.toHaveBeenCalled();
  });

  it('503s when Stripe is misconfigured mid-request', async () => {
    m.createSubscriptionCheckoutSession.mockRejectedValue(new PaymentsConfigError('no price'));
    const res = await POST(post({ plan: 'plus' }));
    expect(res.status).toBe(503);
  });
});
