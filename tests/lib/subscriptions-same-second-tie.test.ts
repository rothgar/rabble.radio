// tests/lib/subscriptions-same-second-tie.test.ts
//
// Reproduction for issue #573: the same-second tie check in
// syncSubscription is a read (findFirst) taken *before* the guarded
// updateMany, so a stale delivery that read before a newer state was
// written still writes after it — its updateMany's guard
// (lastEventAt <= end of the event's second) matches the row the newer
// delivery just wrote, and the older plan wins.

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
  plan: string;
  lastEventAt: Date | null;
}

interface GuardedWhere {
  status: { notIn: string[] };
  OR?: Array<{ lastEventAt: null } | { lastEventAt: { lte: Date } }>;
}

/** Evaluates a syncSubscription `updateMany` where-fragment against the row
 * the way D1 would at the moment the statement actually runs — not a read
 * taken earlier. */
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

describe('issue #573: the same-second tie check is a read before the write', () => {
  it('a stale same-second delivery that read before a newer write still overwrites it', async () => {
    const { syncSubscription } = await import('@/lib/subscriptions');

    const T = new Date('2026-12-01T00:00:00.000Z');
    // The row holds the Pro state from an in-place upgrade stamped T+100ms
    // (changeSubscriptionPlan stamps with millisecond precision).
    let row: FakeRow = { status: 'active', plan: 'pro', lastEventAt: new Date(T.getTime() + 100) };
    mockFindFirstSubscription.mockImplementation(() => Promise.resolve(row));

    // Stripe's current truth: the subscription is (back on) Plus.
    mockSubscriptionsRetrieve.mockResolvedValue(stripeSubscription());

    // A's (the stale Pro delivery's) updateMany is held until B has written,
    // so A's statement runs last against whatever B left behind — the
    // interleaving the issue describes.
    let releaseA: () => void;
    const aGate = new Promise<void>(r => (releaseA = r));
    mockUpdateManySubscription.mockImplementation(
      (args: { where: GuardedWhere; data: { status: string; plan: string; lastEventAt: Date } }) => {
        const apply = () => {
          if (matchesGuard(row, args.where)) {
            row = {
              status: args.data.status,
              plan: args.data.plan,
              lastEventAt: args.data.lastEventAt,
            };
            return { count: 1 };
          }
          return { count: 0 };
        };
        if (args.data.plan === 'pro') {
          // A: the older `updated` carrying Pro — hold its statement.
          return aGate.then(() => apply());
        }
        // B: the newer `updated` carrying Plus — write now, then let A's
        // statement run against what B just wrote.
        const r = apply();
        releaseA!();
        return Promise.resolve(r);
      }
    );

    // A: the older `updated`, carrying Pro, created in the same second.
    const a = syncSubscription(
      stripeSubscription({
        items: { data: [{ id: 'si_1', price: { id: 'price_pro' }, current_period_end: 1_893_456_000 }] },
      }),
      T,
      ENV
    );
    // B: the newer `updated`, carrying Plus, created in the same second.
    const b = syncSubscription(stripeSubscription(), T, ENV);
    await Promise.allSettled([a, b]);

    // Stripe's truth is Plus; the row must end on it, not on the stale Pro
    // state carried by the older delivery that wrote last.
    expect(row.plan).toBe('plus');
    expect(row.status).toBe('active');
  });
});
