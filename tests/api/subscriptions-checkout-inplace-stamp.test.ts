// tests/api/subscriptions-checkout-inplace-stamp.test.ts
//
// Reproduction for issue #574: POST /api/subscriptions/checkout stamps its
// in-place plan change with the time the app RECEIVED Stripe's response
// (route.ts: `syncSubscription(updated, new Date())`), not the time Stripe
// committed the change. A Customer Portal change committed after the in-place
// change but before the app stamped its response therefore lands in an
// earlier second than the stamp, and its webhook event is dropped as stale —
// the row keeps the plan Stripe no longer bills.
//
// This file deliberately does NOT mock @/lib/subscriptions: the defect is the
// stamp the route hands to the real syncSubscription, so the route is tested
// against the real sync guard, with only the database and the Stripe SDK
// mocked.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type Stripe from 'stripe';

const {
  mGetCurrentUser,
  mFindUniqueUser,
  mFindFirstSubscription,
  mUpdateManySubscription,
  mCreateSubscription,
  mUpdateManyUser,
  mSubscriptionsRetrieve,
  mSubscriptionsUpdate,
} = vi.hoisted(() => ({
  mGetCurrentUser: vi.fn(),
  mFindUniqueUser: vi.fn(),
  mFindFirstSubscription: vi.fn(),
  mUpdateManySubscription: vi.fn(),
  mCreateSubscription: vi.fn(),
  mUpdateManyUser: vi.fn(async () => ({ count: 1 })),
  mSubscriptionsRetrieve: vi.fn(),
  mSubscriptionsUpdate: vi.fn(),
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: mGetCurrentUser }));
vi.mock('@/lib/db', () => ({
  prisma: {
    user: { findUnique: mFindUniqueUser, updateMany: mUpdateManyUser },
    subscription: {
      findFirst: mFindFirstSubscription,
      updateMany: mUpdateManySubscription,
      create: mCreateSubscription,
    },
  },
}));
vi.mock('@/lib/spaces', () => ({ originFromRequest: () => 'https://rabble.radio' }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock('stripe', () => {
  class MockStripe {
    checkout = { sessions: { create: vi.fn() } };
    subscriptions = { retrieve: mSubscriptionsRetrieve, update: mSubscriptionsUpdate };
    billingPortal = { sessions: { create: vi.fn() } };
    static createFetchHttpClient = vi.fn(() => ({ client: 'fetch' }));
    static createSubtleCryptoProvider = vi.fn(() => ({ provider: 'subtle' }));
    constructor(public key: string) {}
  }
  return { default: MockStripe };
});

import { POST } from '@/app/api/subscriptions/checkout/route';
import { syncSubscription } from '@/lib/subscriptions';

const T0 = Date.parse('2026-12-01T00:00:00.000Z');

function stripeSubscription(planPriceId: string): Stripe.Subscription {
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
          price: { id: planPriceId },
          current_period_end: Math.floor((T0 + 30 * 86_400_000) / 1000),
        },
      ],
    },
  } as unknown as Stripe.Subscription;
}

function post(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/subscriptions/checkout', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

interface FakeRow {
  plan: string;
  status: string;
  lastEventAt: Date;
}

interface GuardedWhere {
  status: { notIn: string[] };
  OR?: Array<{ lastEventAt: null } | { lastEventAt: { lte: Date } }>;
}

/** Evaluates a syncSubscription `updateMany` where-fragment against the row,
 * the way D1 would at the moment the statement actually runs. */
function matchesGuard(row: FakeRow, where: GuardedWhere): boolean {
  if (where.status.notIn.includes(row.status)) return false;
  if (where.OR) {
    return where.OR.some(clause => {
      if ('lastEventAt' in clause && clause.lastEventAt === null) return row.lastEventAt == null;
      const lte = (clause as { lastEventAt: { lte: Date } }).lastEventAt?.lte;
      return lte !== undefined && row.lastEventAt.getTime() <= lte.getTime();
    });
  }
  return true;
}

describe('POST /api/subscriptions/checkout: in-place change stamping', () => {
  let row: FakeRow;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_123');
    vi.stubEnv('STRIPE_PRICE_PLUS', 'price_plus');
    vi.stubEnv('STRIPE_PRICE_PRO', 'price_pro');

    // The row before the request: an active Plus subscription.
    row = { plan: 'plus', status: 'active', lastEventAt: new Date(T0) };

    mGetCurrentUser.mockResolvedValue({
      did: 'did:plc:alice',
      handle: 'alice.test',
      displayName: 'Alice',
      locale: 'en',
    });
    mFindUniqueUser.mockResolvedValue({ stripeCustomerId: 'cus_1' });
    mFindFirstSubscription.mockImplementation(() =>
      Promise.resolve({
        did: 'did:plc:alice',
        provider: 'stripe',
        externalId: 'sub_1',
        plan: row.plan,
        status: row.status,
        lastEventAt: row.lastEventAt,
        currentPeriodEnd: new Date(T0 + 30 * 86_400_000),
      })
    );
    mUpdateManySubscription.mockImplementation(
      (args: { where: GuardedWhere; data: { plan: string; status: string; lastEventAt: Date } }) => {
        if (matchesGuard(row, args.where)) {
          row = { plan: args.data.plan, status: args.data.status, lastEventAt: args.data.lastEventAt };
          return Promise.resolve({ count: 1 });
        }
        return Promise.resolve({ count: 0 });
      }
    );
    mCreateSubscription.mockRejectedValue({ code: 'P2002' }); // the row already exists

    // Stripe's side of the ledger: retrieve always returns the live state.
    let stripeState = stripeSubscription('price_plus');
    mSubscriptionsRetrieve.mockImplementation(() => Promise.resolve(stripeState));
    mSubscriptionsUpdate.mockImplementation(async () => {
      // The Stripe API call "takes" until T0+2.050s: the upgrade commits at
      // T0+1.950s, the portal switch at T0+1.980s, the response arrives at
      // T0+2.050s (issue #574's timeline).
      vi.setSystemTime(T0 + 2050);
      stripeState = stripeSubscription('price_pro');
      return stripeState;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('an in-place change must not stamp ahead of a newer portal event from the previous second', async () => {
    // The user upgrades Plus -> Pro in the app. The route changes the plan in
    // place and syncs it locally.
    const res = await POST(post({ plan: 'pro' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ updated: true, plan: 'pro' });
    expect(row.plan).toBe('pro');

    // Meanwhile (T0+1.98s) the user switched back to Plus in the Customer
    // Portal. Its webhook event carries Stripe's whole-second timestamp
    // T0+1s — after the in-place change committed (T0+1.95s) but in an
    // EARLIER second than the route's response-time stamp (T0+2.05s). Deliver
    // it exactly as the webhook route would.
    await syncSubscription(stripeSubscription('price_plus'), new Date(T0 + 1000));

    // The row must end on the portal event's state: Stripe bills Plus now.
    expect(row.plan).toBe('plus');
    expect(row.lastEventAt.getTime()).toBe(T0 + 1000);
  });
});
