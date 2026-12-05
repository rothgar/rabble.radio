// tests/lib/subscriptions-stale-events.test.ts
//
// Reproduction tests for issue #534: the three remaining stale-event gaps in
// syncSubscription (src/lib/subscriptions.ts). Each test names the behaviour
// the fix must have; all three FAIL against the current code.
//
// 1. A newer `deleted` event must not be clobbered by an older `updated`
//    event that lands last (check-then-write is not atomic).
// 2. A `deleted` event in the same second as an in-place plan change stamped
//    with millisecond precision must not be skipped as "stale".
// 3. A subscription-level `current_period_end` (older Stripe API shape) must
//    be stored when the item carries none.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';

const {
  mockUpsertSubscription,
  mockUpdateManyUser,
  mockFindUniqueUser,
  mockFindUniqueSubscription,
} = vi.hoisted(() => ({
  mockUpsertSubscription: vi.fn(),
  mockUpdateManyUser: vi.fn(async () => ({ count: 1 })),
  mockFindUniqueUser: vi.fn(),
  mockFindUniqueSubscription: vi.fn(),
}));

vi.mock('stripe', () => {
  class MockStripe {
    checkout = { sessions: { create: vi.fn() } };
    subscriptions = { retrieve: vi.fn(), update: vi.fn() };
    billingPortal = { sessions: { create: vi.fn() } };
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
      findFirst: vi.fn(),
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
          current_period_end: Math.floor(Date.parse('2027-01-04T12:00:00Z') / 1000),
        },
      ],
    },
    ...overrides,
  } as unknown as Stripe.Subscription;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.resetModules();
});

describe('issue #534: concurrent deliveries', () => {
  it('a newer deleted event is not clobbered by an older updated event that lands last', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');

    const T0 = new Date('2026-12-01T00:00:00.000Z'); // the row as both deliveries read it
    const T1 = new Date('2026-12-01T00:00:01.000Z'); // older event: customer.subscription.updated
    const T2 = new Date('2026-12-01T00:00:02.000Z'); // newer event: customer.subscription.deleted
    let row = { status: 'active', lastEventAt: T0 };

    // Both deliveries read the row before either writes (the race window).
    let releaseDeleted: () => void;
    let releaseUpdated: () => void;
    const deletedGate = new Promise<void>(r => (releaseDeleted = r));
    const updatedGate = new Promise<void>(r => (releaseUpdated = r));
    mockFindUniqueSubscription
      .mockImplementationOnce(() => {
        const snapshot = { ...row };
        return deletedGate.then(() => snapshot);
      })
      .mockImplementationOnce(() => {
        const snapshot = { ...row };
        return updatedGate.then(() => snapshot);
      });
    mockUpsertSubscription.mockImplementation(
      async (args: { update: { status: string; lastEventAt: Date } }) => {
        row = { status: args.update.status, lastEventAt: args.update.lastEventAt };
      }
    );

    const deletedDelivery = syncSubscription(stripeSubscription({ status: 'canceled' }), T2, ENV);
    const updatedDelivery = syncSubscription(stripeSubscription({ status: 'active' }), T1, ENV);

    releaseDeleted!(); // the newer (deleted) event writes first
    await Promise.resolve();
    releaseUpdated!(); // the older (updated) event writes last
    await Promise.allSettled([deletedDelivery, updatedDelivery]);

    // The row must end canceled: the newer event wins, whatever the write order.
    expect(row.status).toBe('canceled');
  });
});

describe('issue #534: second-precision event timestamps', () => {
  it('applies a deleted event in the same second as a millisecond-stamped in-place change', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    // The checkout route stamps an in-place plan change with new Date()
    // (millisecond precision); Stripe event timestamps are whole seconds.
    mockFindUniqueSubscription.mockResolvedValue({
      status: 'active',
      lastEventAt: new Date('2026-12-01T00:00:00.500Z'),
    });
    const sameSecond = new Date('2026-12-01T00:00:00.000Z');
    await syncSubscription(stripeSubscription({ status: 'canceled' }), sameSecond, ENV);
    expect(mockUpsertSubscription).toHaveBeenCalledTimes(1);
    expect(mockUpsertSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ status: 'canceled' }),
      })
    );
  });
});

describe('issue #534: period-end fallback', () => {
  it('stores the subscription-level current_period_end when the item has none', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    mockFindUniqueSubscription.mockResolvedValueOnce(null);
    const periodEnd = 1_800_000_000; // whole seconds
    await syncSubscription(
      stripeSubscription({
        items: { data: [{ id: 'si_1', price: { id: 'price_plus' } }] }, // no item-level period end
        current_period_end: periodEnd, // older Stripe API versions carry it here
      }),
      new Date('2026-12-01T00:00:00.000Z'),
      ENV
    );
    expect(mockUpsertSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ currentPeriodEnd: new Date(periodEnd * 1000) }),
      })
    );
  });
});
