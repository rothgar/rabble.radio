// tests/lib/subscriptions-stale-events.test.ts
//
// Reproduction tests for issue #534: the three remaining stale-event gaps in
// syncSubscription (src/lib/subscriptions.ts), plus the cross-isolate gap a
// security audit found in this issue's own first fix (a per-isolate
// in-process lock, which orders calls within one Worker isolate but does
// nothing for two isolates handling two deliveries at once).
//
// 1. A newer `deleted` event must not be clobbered by an older `updated`
//    event that lands last, even when the two deliveries are two isolates
//    racing a single atomic `updateMany` rather than two calls serialized by
//    an in-process lock (check-then-write must be atomic at the database,
//    not just ordered in one process).
// 2. A `deleted` event in the same second as an in-place plan change stamped
//    with millisecond precision must not be skipped as "stale".
// 3. A subscription-level `current_period_end` (older Stripe API shape) must
//    be stored when the item carries none.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';

const {
  mockUpdateManySubscription,
  mockCreateSubscription,
  mockFindFirstSubscription,
  mockSubscriptionsRetrieve,
  mockUpdateManyUser,
  mockFindUniqueUser,
} = vi.hoisted(() => ({
  mockUpdateManySubscription: vi.fn(),
  mockCreateSubscription: vi.fn(),
  mockFindFirstSubscription: vi.fn(),
  mockSubscriptionsRetrieve: vi.fn(),
  mockUpdateManyUser: vi.fn(async () => ({ count: 1 })),
  mockFindUniqueUser: vi.fn(),
}));

vi.mock('stripe', () => {
  class MockStripe {
    checkout = { sessions: { create: vi.fn() } };
    subscriptions = { retrieve: mockSubscriptionsRetrieve, update: vi.fn() };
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
}

interface GuardedWhere {
  status: { notIn: string[] };
  OR?: Array<{ lastEventAt: null } | { lastEventAt: { lte: Date } }>;
}

/** Evaluates a syncSubscription `updateMany` where-fragment against a row,
 * the way D1 would at the moment the statement actually runs — not a read
 * taken earlier. This is what makes the concurrency test below a genuine
 * test of the atomic-write guard rather than of a shared in-process gate. */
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

describe('issue #534: concurrent deliveries (atomic write, not an in-process lock)', () => {
  it('a newer deleted event is not clobbered by an older updated event that lands last, across two isolates', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');

    const T0 = new Date('2026-12-01T00:00:00.000Z'); // the row before either delivery
    const T1 = new Date('2026-12-01T00:00:01.000Z'); // older event: customer.subscription.updated
    const T2 = new Date('2026-12-01T00:00:02.000Z'); // newer event: customer.subscription.deleted
    let row: FakeRow | null = { status: 'active', lastEventAt: T0 };

    // No shared lock between the two deliveries: each `updateMany` call is
    // gated independently and, when it finally runs, evaluates its `where`
    // against whatever `row` actually is *then* — modeling two isolates
    // each issuing one real atomic UPDATE statement against the same table.
    let releaseDeleted: () => void;
    let releaseUpdated: () => void;
    const deletedGate = new Promise<void>(r => (releaseDeleted = r));
    const updatedGate = new Promise<void>(r => (releaseUpdated = r));
    let calls = 0;
    mockUpdateManySubscription.mockImplementation((args: { where: GuardedWhere; data: FakeRow }) => {
      calls += 1;
      const gate = calls === 1 ? deletedGate : updatedGate;
      return gate.then(() => {
        if (matchesGuard(row, args.where)) {
          row = { status: args.data.status, lastEventAt: args.data.lastEventAt };
          return { count: 1 };
        }
        return { count: 0 };
      });
    });

    const deletedDelivery = syncSubscription(stripeSubscription({ status: 'canceled' }), T2, ENV);
    const updatedDelivery = syncSubscription(stripeSubscription({ status: 'active' }), T1, ENV);

    releaseDeleted!(); // the newer (deleted) delivery's statement commits first
    await Promise.resolve();
    releaseUpdated!(); // the older (updated) delivery's statement runs last, against the now-canceled row
    await Promise.allSettled([deletedDelivery, updatedDelivery]);

    // The row must end canceled: the newer event wins, whatever the write order —
    // because the older delivery's own statement re-checks the live row, not a stale read.
    expect(row?.status).toBe('canceled');
  });
});

describe('issue #534: second-precision event timestamps', () => {
  it('applies a deleted event in the same second as a millisecond-stamped in-place change', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    // The checkout route stamps an in-place plan change with new Date()
    // (millisecond precision); Stripe event timestamps are whole seconds.
    const row: FakeRow = { status: 'active', lastEventAt: new Date('2026-12-01T00:00:00.500Z') };
    mockUpdateManySubscription.mockImplementation((args: { where: GuardedWhere }) =>
      Promise.resolve(matchesGuard(row, args.where) ? { count: 1 } : { count: 0 })
    );
    const sameSecond = new Date('2026-12-01T00:00:00.000Z');
    await syncSubscription(stripeSubscription({ status: 'canceled' }), sameSecond, ENV);
    expect(mockUpdateManySubscription).toHaveBeenCalledTimes(1);
    expect(mockUpdateManySubscription).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'canceled' }) })
    );
    expect(mockCreateSubscription).not.toHaveBeenCalled();
  });
});

describe('issue #534: period-end fallback', () => {
  it('stores the subscription-level current_period_end when the item has none', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');
    mockUpdateManySubscription.mockResolvedValueOnce({ count: 0 }); // no existing row
    mockCreateSubscription.mockResolvedValueOnce(undefined);
    const periodEnd = 1_800_000_000; // whole seconds
    await syncSubscription(
      stripeSubscription({
        items: { data: [{ id: 'si_1', price: { id: 'price_plus' } }] }, // no item-level period end
        current_period_end: periodEnd, // older Stripe API versions carry it here
      }),
      new Date('2026-12-01T00:00:00.000Z'),
      ENV
    );
    expect(mockCreateSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ currentPeriodEnd: new Date(periodEnd * 1000) }),
      })
    );
  });
});

describe('issue #563: same-second tie resolved by fact, not delivery order', () => {
  it('an older same-second event delivered last does not clobber the newer state', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');

    const T = new Date('2026-12-01T00:00:00.000Z');
    // The row holds the Plus state from an in-place downgrade stamped T+500ms.
    let row: { status: string; plan: string; lastEventAt: Date } = {
      status: 'active',
      plan: 'plus',
      lastEventAt: new Date(T.getTime() + 500),
    };
    mockFindFirstSubscription.mockImplementation(() => Promise.resolve(row));
    mockUpdateManySubscription.mockImplementation(
      (args: { where: GuardedWhere; data: { status: string; plan: string; lastEventAt: Date } }) => {
        if (matchesGuard(row, args.where)) {
          row = { status: args.data.status, plan: args.data.plan, lastEventAt: args.data.lastEventAt };
          return Promise.resolve({ count: 1 });
        }
        return Promise.resolve({ count: 0 });
      }
    );

    // Stripe's current truth: the subscription is (still) Plus.
    mockSubscriptionsRetrieve.mockResolvedValue(stripeSubscription());

    // An older `updated` event carrying the Pro state, created in the same
    // second, is delivered last.
    await syncSubscription(
      stripeSubscription({
        items: { data: [{ id: 'si_1', price: { id: 'price_pro' }, current_period_end: 1_893_456_000 }] },
      }),
      T,
      ENV
    );

    // The row must end on Stripe's current state (Plus), not on the stale Pro
    // state carried by the late-arriving event.
    expect(row.plan).toBe('plus');
    expect(row.status).toBe('active');
  });
});
