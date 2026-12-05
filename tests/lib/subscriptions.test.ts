// tests/lib/subscriptions.test.ts
//
// src/lib/subscriptions.ts builds Stripe Checkout sessions in subscription
// mode, changes an existing subscription's price in place, opens the
// Customer Portal, and syncs the shared `Subscription` table from Stripe's
// live state. The `stripe` package is mocked so these exercise our own
// logic, not a real network call.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';

const {
  mockCheckoutCreate,
  mockSubscriptionsRetrieve,
  mockSubscriptionsUpdate,
  mockPortalCreate,
  mockUpsertSubscription,
  mockUpdateManyUser,
  mockFindUniqueUser,
  mockFindFirstSubscription,
  mockFindUniqueSubscription,
} = vi.hoisted(() => ({
  mockCheckoutCreate: vi.fn(),
  mockSubscriptionsRetrieve: vi.fn(),
  mockSubscriptionsUpdate: vi.fn(),
  mockPortalCreate: vi.fn(),
  mockUpsertSubscription: vi.fn(),
  mockUpdateManyUser: vi.fn(async () => ({ count: 1 })),
  mockFindUniqueUser: vi.fn(),
  mockFindFirstSubscription: vi.fn(),
  mockFindUniqueSubscription: vi.fn(async (): Promise<{ status: string; lastEventAt: Date | null } | null> => null),
}));

vi.mock('stripe', () => {
  class MockStripe {
    checkout = { sessions: { create: mockCheckoutCreate } };
    subscriptions = { retrieve: mockSubscriptionsRetrieve, update: mockSubscriptionsUpdate };
    billingPortal = { sessions: { create: mockPortalCreate } };
    static createFetchHttpClient = vi.fn(() => ({ client: 'fetch' }));
    static createSubtleCryptoProvider = vi.fn(() => ({ provider: 'subtle' }));
    constructor(public key: string) {}
  }
  return { default: MockStripe };
});

vi.mock('@/lib/db', () => ({
  prisma: {
    subscription: {
      upsert: mockUpsertSubscription,
      findFirst: mockFindFirstSubscription,
      findUnique: mockFindUniqueSubscription,
    },
    user: { updateMany: mockUpdateManyUser, findUnique: mockFindUniqueUser },
  },
}));

vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

const ENV = {
  STRIPE_SECRET_KEY: 'sk_test_123',
  STRIPE_PRICE_PLUS: 'price_plus',
  STRIPE_PRICE_PRO: 'price_pro',
};

beforeEach(() => {
  vi.clearAllMocks();
  mockFindUniqueSubscription.mockResolvedValue(null);
});
afterEach(() => {
  vi.resetModules();
});

describe('subscriptionsEnabled', () => {
  it('is false until the secret key and both price ids are set', async () => {
    const { subscriptionsEnabled } = await import('@/lib/subscriptions');
    expect(subscriptionsEnabled({})).toBe(false);
    expect(subscriptionsEnabled({ STRIPE_SECRET_KEY: 'sk_test_123' })).toBe(false);
    expect(subscriptionsEnabled({ STRIPE_SECRET_KEY: 'sk_test_123', STRIPE_PRICE_PLUS: 'price_plus' })).toBe(false);
    expect(subscriptionsEnabled(ENV)).toBe(true);
  });
});

describe('createSubscriptionCheckoutSession', () => {
  it('creates a subscription-mode Checkout session carrying the did', async () => {
    mockCheckoutCreate.mockResolvedValue({ id: 'cs_1', url: 'https://checkout.stripe.com/pay/cs_1' });
    const { createSubscriptionCheckoutSession } = await import('@/lib/subscriptions');
    const result = await createSubscriptionCheckoutSession(
      {
        did: 'did:plc:alice',
        plan: 'plus',
        customerId: null,
        successUrl: 'https://rabble.radio/plans?checkout=success',
        cancelUrl: 'https://rabble.radio/plans?checkout=cancelled',
      },
      ENV
    );
    expect(result).toEqual({ id: 'cs_1', url: 'https://checkout.stripe.com/pay/cs_1' });
    expect(mockCheckoutCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'subscription',
        client_reference_id: 'did:plc:alice',
        line_items: [{ price: 'price_plus', quantity: 1 }],
        subscription_data: { metadata: { did: 'did:plc:alice' } },
        metadata: { did: 'did:plc:alice', plan: 'plus' },
      })
    );
    expect(mockCheckoutCreate.mock.calls[0][0]).not.toHaveProperty('customer');
  });

  it('reuses an existing Stripe customer id instead of creating a second one', async () => {
    mockCheckoutCreate.mockResolvedValue({ id: 'cs_1', url: 'https://checkout.stripe.com/pay/cs_1' });
    const { createSubscriptionCheckoutSession } = await import('@/lib/subscriptions');
    await createSubscriptionCheckoutSession(
      {
        did: 'did:plc:alice',
        plan: 'pro',
        customerId: 'cus_existing',
        successUrl: 'u',
        cancelUrl: 'u',
      },
      ENV
    );
    expect(mockCheckoutCreate).toHaveBeenCalledWith(expect.objectContaining({ customer: 'cus_existing' }));
  });

  it('throws PaymentsConfigError when the plan has no configured price', async () => {
    const { createSubscriptionCheckoutSession } = await import('@/lib/subscriptions');
    const { PaymentsConfigError } = await import('@/lib/payments');
    await expect(
      createSubscriptionCheckoutSession(
        { did: 'd', plan: 'plus', customerId: null, successUrl: 'u', cancelUrl: 'u' },
        { STRIPE_SECRET_KEY: 'sk_test_123' }
      )
    ).rejects.toThrow(PaymentsConfigError);
  });
});

describe('changeSubscriptionPlan', () => {
  it('upgrading to Pro invoices and charges the proration immediately, erroring rather than changing plan on a failed charge', async () => {
    mockSubscriptionsRetrieve.mockResolvedValue({
      id: 'sub_1',
      items: { data: [{ id: 'si_1', price: { id: 'price_plus' } }] },
    });
    mockSubscriptionsUpdate.mockResolvedValue({ id: 'sub_1', status: 'active' });
    const { changeSubscriptionPlan } = await import('@/lib/subscriptions');
    await changeSubscriptionPlan('sub_1', 'pro', ENV);
    expect(mockSubscriptionsUpdate).toHaveBeenCalledWith('sub_1', {
      items: [{ id: 'si_1', price: 'price_pro' }],
      proration_behavior: 'always_invoice',
      payment_behavior: 'error_if_incomplete',
    });
  });

  it('propagates the Stripe error when an upgrade charge fails, without having changed the price', async () => {
    mockSubscriptionsRetrieve.mockResolvedValue({
      id: 'sub_1',
      items: { data: [{ id: 'si_1', price: { id: 'price_plus' } }] },
    });
    const declined = Object.assign(new Error('Your card was declined.'), { type: 'StripeCardError' });
    mockSubscriptionsUpdate.mockRejectedValue(declined);
    const { changeSubscriptionPlan } = await import('@/lib/subscriptions');
    await expect(changeSubscriptionPlan('sub_1', 'pro', ENV)).rejects.toBe(declined);
  });

  it('downgrading to Plus only credits a future invoice, charging nothing now', async () => {
    mockSubscriptionsRetrieve.mockResolvedValue({
      id: 'sub_1',
      items: { data: [{ id: 'si_1', price: { id: 'price_pro' } }] },
    });
    mockSubscriptionsUpdate.mockResolvedValue({ id: 'sub_1', status: 'active' });
    const { changeSubscriptionPlan } = await import('@/lib/subscriptions');
    await changeSubscriptionPlan('sub_1', 'plus', ENV);
    expect(mockSubscriptionsUpdate).toHaveBeenCalledWith('sub_1', {
      items: [{ id: 'si_1', price: 'price_plus' }],
      proration_behavior: 'create_prorations',
    });
  });
});

describe('createCustomerPortalSession', () => {
  it('opens a portal session for the given customer', async () => {
    mockPortalCreate.mockResolvedValue({ url: 'https://billing.stripe.com/session/xyz' });
    const { createCustomerPortalSession } = await import('@/lib/subscriptions');
    const result = await createCustomerPortalSession('cus_1', 'https://rabble.radio/plans', ENV);
    expect(result).toEqual({ url: 'https://billing.stripe.com/session/xyz' });
    expect(mockPortalCreate).toHaveBeenCalledWith({ customer: 'cus_1', return_url: 'https://rabble.radio/plans' });
  });
});

function stripeSubscription(overrides: Record<string, unknown> = {}): Stripe.Subscription {
  return {
    id: 'sub_1',
    status: 'active',
    cancel_at_period_end: false,
    customer: 'cus_1',
    metadata: { did: 'did:plc:alice' },
    items: {
      data: [
        {
          id: 'si_1',
          price: { id: 'price_plus' },
          current_period_end: Math.floor(new Date('2027-01-04T12:00:00Z').getTime() / 1000),
        },
      ],
    },
    ...overrides,
  } as unknown as Stripe.Subscription;
}

const T1 = new Date('2026-12-01T00:00:00Z');
const T2 = new Date('2026-12-02T00:00:00Z');
const T0 = new Date('2026-11-30T00:00:00Z');

describe('syncSubscription', () => {
  it('upserts the row from the subscription object it is handed, recording the event timestamp', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    await syncSubscription(stripeSubscription(), T1, ENV);
    expect(mockUpsertSubscription).toHaveBeenCalledWith({
      where: { provider_externalId: { provider: 'stripe', externalId: 'sub_1' } },
      create: {
        did: 'did:plc:alice',
        provider: 'stripe',
        externalId: 'sub_1',
        plan: 'plus',
        status: 'active',
        currentPeriodEnd: new Date('2027-01-04T12:00:00Z'),
        cancelAtPeriodEnd: false,
        lastEventAt: T1,
      },
      update: {
        did: 'did:plc:alice',
        plan: 'plus',
        status: 'active',
        currentPeriodEnd: new Date('2027-01-04T12:00:00Z'),
        cancelAtPeriodEnd: false,
        lastEventAt: T1,
      },
    });
  });

  it('saves the Stripe customer id onto the user once', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    await syncSubscription(stripeSubscription(), T1, ENV);
    expect(mockUpdateManyUser).toHaveBeenCalledWith({
      where: { did: 'did:plc:alice', stripeCustomerId: null },
      data: { stripeCustomerId: 'cus_1' },
    });
  });

  it('upgrades the plan when the subscription moved to the Pro price', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    await syncSubscription(
      stripeSubscription({ items: { data: [{ id: 'si_1', price: { id: 'price_pro' }, current_period_end: 1 }] } }),
      T1,
      ENV
    );
    expect(mockUpsertSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ plan: 'pro' }) })
    );
  });

  it('records cancel-at-period-end', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    await syncSubscription(stripeSubscription({ cancel_at_period_end: true }), T1, ENV);
    expect(mockUpsertSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ cancelAtPeriodEnd: true }) })
    );
  });

  it('records a subscription Stripe has cancelled outright', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    await syncSubscription(stripeSubscription({ status: 'canceled' }), T1, ENV);
    expect(mockUpsertSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ status: 'canceled' }) })
    );
  });

  it('applies a newer event over an existing row (a past_due renewal failure, then recovering back to active)', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    mockFindUniqueSubscription.mockResolvedValueOnce(null);
    await syncSubscription(stripeSubscription({ status: 'past_due' }), T1, ENV);
    expect(mockUpsertSubscription).toHaveBeenLastCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ status: 'past_due' }) })
    );
    mockFindUniqueSubscription.mockResolvedValueOnce({ status: 'past_due', lastEventAt: T1 });
    await syncSubscription(stripeSubscription({ status: 'active' }), T2, ENV);
    expect(mockUpsertSubscription).toHaveBeenLastCalledWith(
      expect.objectContaining({ update: expect.objectContaining({ status: 'active' }) })
    );
  });

  it('skips a stale event older than the one already applied to the row', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    mockFindUniqueSubscription.mockResolvedValueOnce({ status: 'canceled', lastEventAt: T2 });
    await syncSubscription(stripeSubscription({ status: 'active' }), T1, ENV);
    expect(mockUpsertSubscription).not.toHaveBeenCalled();
  });

  it('applies a terminal payload even when its own timestamp is older than the row\'s last-applied event', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    mockFindUniqueSubscription.mockResolvedValueOnce({ status: 'active', lastEventAt: T2 });
    await syncSubscription(stripeSubscription({ status: 'canceled' }), T1, ENV);
    expect(mockUpsertSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ update: expect.objectContaining({ status: 'canceled' }) })
    );
  });

  it('never moves a row out of a terminal status, even for a newer-timestamped event', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    mockFindUniqueSubscription.mockResolvedValueOnce({ status: 'canceled', lastEventAt: T0 });
    await syncSubscription(stripeSubscription({ status: 'active' }), T2, ENV);
    expect(mockUpsertSubscription).not.toHaveBeenCalled();
  });

  it('is idempotent: redelivering the same event (same timestamp) upserts the same state again', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    mockFindUniqueSubscription.mockResolvedValueOnce(null);
    await syncSubscription(stripeSubscription(), T1, ENV);
    mockFindUniqueSubscription.mockResolvedValueOnce({ status: 'active', lastEventAt: T1 });
    await syncSubscription(stripeSubscription(), T1, ENV);
    expect(mockUpsertSubscription).toHaveBeenCalledTimes(2);
    expect(mockUpsertSubscription.mock.calls[0]).toEqual(mockUpsertSubscription.mock.calls[1]);
  });

  it('skips a subscription with no did in its metadata', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    await syncSubscription(stripeSubscription({ metadata: {} }), T1, ENV);
    expect(mockUpsertSubscription).not.toHaveBeenCalled();
  });

  it('skips a subscription on a price with no known plan', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    await syncSubscription(
      stripeSubscription({ items: { data: [{ id: 'si_1', price: { id: 'price_unknown' }, current_period_end: 1 }] } }),
      T1,
      ENV
    );
    expect(mockUpsertSubscription).not.toHaveBeenCalled();
  });
});

describe('activeStripeSubscriptionFor', () => {
  it('queries for an active, trialing or past_due Stripe row still within its grace window', async () => {
    mockFindFirstSubscription.mockResolvedValue(null);
    const { activeStripeSubscriptionFor } = await import('@/lib/subscriptions');
    await activeStripeSubscriptionFor('did:plc:alice', T1);
    expect(mockFindFirstSubscription).toHaveBeenCalledWith({
      where: {
        did: 'did:plc:alice',
        provider: 'stripe',
        status: { in: ['active', 'trialing', 'past_due'] },
        currentPeriodEnd: { gte: new Date(T1.getTime() - 3 * 24 * 60 * 60 * 1000) },
      },
    });
  });
});

describe('activePlanWhere', () => {
  it('does not match a row with no known period end (issue #534: fail closed, not open-ended)', async () => {
    const { activePlanWhere } = await import('@/lib/subscriptions');
    expect(activePlanWhere(T1)).toEqual({
      status: { in: ['active', 'trialing', 'past_due'] },
      currentPeriodEnd: { gte: new Date(T1.getTime() - 3 * 24 * 60 * 60 * 1000) },
    });
  });
});

describe('stripeCustomerIdFor', () => {
  it('is null when the user has never subscribed', async () => {
    mockFindUniqueUser.mockResolvedValue({ stripeCustomerId: null });
    const { stripeCustomerIdFor } = await import('@/lib/subscriptions');
    await expect(stripeCustomerIdFor('did:plc:alice')).resolves.toBeNull();
  });

  it('returns the stored Stripe customer id', async () => {
    mockFindUniqueUser.mockResolvedValue({ stripeCustomerId: 'cus_1' });
    const { stripeCustomerIdFor } = await import('@/lib/subscriptions');
    await expect(stripeCustomerIdFor('did:plc:alice')).resolves.toBe('cus_1');
  });
});
