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
  mockUpdateManySubscription,
  mockCreateSubscription,
  mockUpdateManyUser,
  mockFindUniqueUser,
  mockFindFirstSubscription,
} = vi.hoisted(() => ({
  mockCheckoutCreate: vi.fn(),
  mockSubscriptionsRetrieve: vi.fn(),
  mockSubscriptionsUpdate: vi.fn(),
  mockPortalCreate: vi.fn(),
  mockUpdateManySubscription: vi.fn(),
  mockCreateSubscription: vi.fn(),
  mockUpdateManyUser: vi.fn(async () => ({ count: 1 })),
  mockFindUniqueUser: vi.fn(),
  mockFindFirstSubscription: vi.fn(),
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
      updateMany: mockUpdateManySubscription,
      create: mockCreateSubscription,
      findFirst: mockFindFirstSubscription,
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

interface FakeRow {
  status: string;
  lastEventAt: Date | null;
  plan?: string;
  currentPeriodEnd?: Date | null;
  cancelAtPeriodEnd?: boolean;
}

interface GuardedWhere {
  status: { notIn: string[] };
  OR?: Array<{ lastEventAt: null } | { lastEventAt: { lte: Date } }>;
}

/** A minimal in-memory stand-in for the one row syncSubscription's guarded
 * `updateMany`/`create` pair acts on — evaluated fresh against `fakeRow` on
 * every call, the way D1 evaluates a real `UPDATE ... WHERE ...` against
 * whatever the row actually is, not an earlier read. */
let fakeRow: FakeRow | null = null;

function matchesGuard(row: FakeRow | null, where: GuardedWhere): boolean {
  if (!row) return false;
  if (where.status.notIn.includes(row.status)) return false;
  if (where.OR) {
    return where.OR.some(clause => {
      if ('lastEventAt' in clause && clause.lastEventAt === null) return row.lastEventAt == null;
      const lte = (clause as { lastEventAt: { lte: Date } }).lastEventAt?.lte;
      return lte !== undefined && row.lastEventAt !== null && row.lastEventAt.getTime() <= lte.getTime();
    });
  }
  return true;
}

beforeEach(() => {
  vi.clearAllMocks();
  fakeRow = null;
  mockUpdateManySubscription.mockImplementation((args: { where: GuardedWhere; data: FakeRow }) =>
    Promise.resolve(matchesGuard(fakeRow, args.where) ? ((fakeRow = { ...args.data }), { count: 1 }) : { count: 0 })
  );
  mockCreateSubscription.mockImplementation((args: { data: FakeRow }) => {
    if (fakeRow) return Promise.reject(Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }));
    fakeRow = { ...args.data };
    return Promise.resolve(undefined);
  });
  // Reflects the real row the way a real `findFirst` would — syncSubscription's
  // post-miss read relies on this to tell a redelivery of the row's own event
  // from a genuine same-second conflict (issue #573).
  mockFindFirstSubscription.mockImplementation(() =>
    Promise.resolve(
      fakeRow
        ? {
            plan: fakeRow.plan ?? null,
            status: fakeRow.status,
            currentPeriodEnd: fakeRow.currentPeriodEnd ?? null,
            cancelAtPeriodEnd: fakeRow.cancelAtPeriodEnd ?? false,
            lastEventAt: fakeRow.lastEventAt,
          }
        : null
    )
  );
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
  it('creates the row from the subscription object it is handed, recording the event timestamp', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    await syncSubscription(stripeSubscription(), T1, ENV);
    expect(mockCreateSubscription).toHaveBeenCalledWith({
      data: {
        did: 'did:plc:alice',
        provider: 'stripe',
        externalId: 'sub_1',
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
    expect(mockCreateSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ plan: 'pro' }) })
    );
  });

  it('records cancel-at-period-end', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    await syncSubscription(stripeSubscription({ cancel_at_period_end: true }), T1, ENV);
    expect(mockCreateSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ cancelAtPeriodEnd: true }) })
    );
  });

  it('records a subscription Stripe has cancelled outright', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    await syncSubscription(stripeSubscription({ status: 'canceled' }), T1, ENV);
    expect(mockCreateSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'canceled' }) })
    );
  });

  it('applies a newer event over an existing row (a past_due renewal failure, then recovering back to active)', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    await syncSubscription(stripeSubscription({ status: 'past_due' }), T1, ENV);
    expect(mockCreateSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'past_due' }) })
    );
    await syncSubscription(stripeSubscription({ status: 'active' }), T2, ENV);
    expect(mockUpdateManySubscription).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'active' }) })
    );
    expect(fakeRow).toEqual(expect.objectContaining({ status: 'active' }));
  });

  it('skips a stale event older than the one already applied to the row', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    fakeRow = { status: 'active', lastEventAt: T2 };
    await syncSubscription(stripeSubscription({ status: 'active' }), T1, ENV);
    expect(fakeRow).toEqual({ status: 'active', lastEventAt: T2 });
  });

  it("applies a terminal payload even when its own timestamp is older than the row's last-applied event", async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    fakeRow = { status: 'active', lastEventAt: T2 };
    await syncSubscription(stripeSubscription({ status: 'canceled' }), T1, ENV);
    expect(mockUpdateManySubscription).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'canceled' }) })
    );
    expect(fakeRow).toEqual(expect.objectContaining({ status: 'canceled' }));
  });

  it('never moves a row out of a terminal status, even for a newer-timestamped event', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    fakeRow = { status: 'canceled', lastEventAt: T0 };
    await syncSubscription(stripeSubscription({ status: 'active' }), T2, ENV);
    expect(fakeRow).toEqual({ status: 'canceled', lastEventAt: T0 });
  });

  it('never lets a non-terminal write through once the row has gone terminal, even racing a create', async () => {
    // Two isolates: one already wrote `canceled` (fakeRow is terminal); a
    // second, older `active` delivery's updateMany misses (terminal excludes
    // it), tries `create` next (loses the unique-constraint race since the
    // row already exists), and must not resurrect the row on retry either.
    const { syncSubscription } = await import('@/lib/subscriptions');
    fakeRow = { status: 'canceled', lastEventAt: T1 };
    await syncSubscription(stripeSubscription({ status: 'active' }), T2, ENV);
    expect(mockUpdateManySubscription).toHaveBeenCalledTimes(2); // initial attempt, then the retry after create's P2002
    expect(mockCreateSubscription).toHaveBeenCalledTimes(1);
    expect(fakeRow).toEqual({ status: 'canceled', lastEventAt: T1 });
  });

  it('resolves two same-second events racing to create the first row by a Stripe read, not by dropping the loser (issue #690)', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    // Both deliveries read "no row" before either creates: simulated here by
    // having this delivery's own `create` observe, at the moment it runs,
    // that the other same-second delivery (a Pro) already won the race and
    // created the row first — a genuine same-second tie, not staleness.
    mockCreateSubscription.mockImplementationOnce(() => {
      fakeRow = { plan: 'pro', status: 'active', currentPeriodEnd: null, cancelAtPeriodEnd: false, lastEventAt: T1 };
      return Promise.reject(Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }));
    });
    mockSubscriptionsRetrieve.mockResolvedValue(stripeSubscription({ status: 'active' })); // Stripe's state: Plus
    await syncSubscription(stripeSubscription({ status: 'active' }), T1, ENV); // the newest delivery, Plus
    expect(mockCreateSubscription).toHaveBeenCalledTimes(1); // never retried as a blind `create`
    expect(mockSubscriptionsRetrieve).toHaveBeenCalledTimes(1);
    expect(fakeRow).toEqual(
      expect.objectContaining({ plan: 'plus', status: 'active', lastEventAt: T1 })
    );
  });

  it('treats a row left by an older concurrent create as the ordinary update it is, not a same-second redelivery (issue #690 follow-up, issue #694)', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    // An older delivery's (T0) create lands between this T2 delivery's own
    // "no row" read and its own `create` -- simulated here by having
    // `create` itself observe that race losing. T0's row and T2's own
    // payload have identical content (both Plus), which is exactly what let
    // the old code misread an earlier-second row as a same-second
    // redelivery and leave `lastEventAt` at T0 instead of T2.
    mockCreateSubscription.mockImplementationOnce(() => {
      fakeRow = { plan: 'plus', status: 'active', currentPeriodEnd: null, cancelAtPeriodEnd: false, lastEventAt: T0 };
      return Promise.reject(Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }));
    });
    await syncSubscription(stripeSubscription({ status: 'active' }), T2, ENV); // Plus, same content as T0's row
    expect(mockSubscriptionsRetrieve).not.toHaveBeenCalled(); // an earlier-second row is an ordinary update, not a tie
    expect(fakeRow).toEqual(expect.objectContaining({ plan: 'plus', status: 'active', lastEventAt: T2 }));

    // A Pro delivery from the second in between (T1) is now unambiguously
    // stale against the row's real lastEventAt (T2) and must not win.
    await syncSubscription(
      stripeSubscription({ items: { data: [{ id: 'si_1', price: { id: 'price_pro' }, current_period_end: 1 }] } }),
      T1,
      ENV
    );
    expect(fakeRow).toEqual(expect.objectContaining({ plan: 'plus', status: 'active', lastEventAt: T2 }));
  });

  it('is idempotent: redelivering the same event (same timestamp) writes the same state again', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    await syncSubscription(stripeSubscription(), T1, ENV);
    await syncSubscription(stripeSubscription(), T1, ENV);
    expect(mockCreateSubscription).toHaveBeenCalledTimes(1);
    expect(mockUpdateManySubscription).toHaveBeenCalledTimes(2); // both calls attempt the guarded update first
    expect(mockUpdateManySubscription.mock.calls[1][0]).toEqual(mockUpdateManySubscription.mock.calls[0][0]);
    expect(fakeRow).toEqual(expect.objectContaining({ status: 'active', lastEventAt: T1 }));
  });

  it('skips a subscription with no did in its metadata', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    await syncSubscription(stripeSubscription({ metadata: {} }), T1, ENV);
    expect(mockUpdateManySubscription).not.toHaveBeenCalled();
    expect(mockCreateSubscription).not.toHaveBeenCalled();
  });

  it('skips a subscription on a price with no known plan', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    await syncSubscription(
      stripeSubscription({ items: { data: [{ id: 'si_1', price: { id: 'price_unknown' }, current_period_end: 1 }] } }),
      T1,
      ENV
    );
    expect(mockUpdateManySubscription).not.toHaveBeenCalled();
    expect(mockCreateSubscription).not.toHaveBeenCalled();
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
        OR: [
          {
            status: { in: ['active', 'trialing', 'past_due', 'grace_period'] },
            currentPeriodEnd: { gte: new Date(T1.getTime() - 3 * 24 * 60 * 60 * 1000) },
          },
          {
            status: 'billing_retry',
            currentPeriodEnd: { gte: new Date(T1.getTime() - 60 * 24 * 60 * 60 * 1000) },
          },
        ],
      },
    });
  });
});

describe('activePlanWhere', () => {
  it('does not match a row with no known period end (issue #534: fail closed, not open-ended)', async () => {
    const { activePlanWhere } = await import('@/lib/subscriptions');
    expect(activePlanWhere(T1)).toEqual({
      OR: [
        {
          status: { in: ['active', 'trialing', 'past_due', 'grace_period'] },
          currentPeriodEnd: { gte: new Date(T1.getTime() - 3 * 24 * 60 * 60 * 1000) },
        },
        {
          status: 'billing_retry',
          currentPeriodEnd: { gte: new Date(T1.getTime() - 60 * 24 * 60 * 60 * 1000) },
        },
      ],
    });
  });

  it('grants the plan for an App Store row in billing_retry past the 3-day Stripe-webhook grace window but inside Apple\'s own retry window (issue #483 review)', async () => {
    const { activePlanWhere } = await import('@/lib/subscriptions');
    const where = activePlanWhere(T1);
    const fourDaysPastExpiry = new Date(T1.getTime() - 4 * 24 * 60 * 60 * 1000);
    const billingRetryBranch = where.OR.find((branch) => branch.status === 'billing_retry');
    expect(billingRetryBranch?.currentPeriodEnd.gte.getTime()).toBeLessThan(fourDaysPastExpiry.getTime());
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
