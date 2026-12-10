// tests/api/subscriptions-play-verify-fresh-fleet.test.ts — POST /api/subscriptions/play/verify
//
// Regression for #907. A fleet of fresh accounts — each with no refusal on
// record yet — used to draw the full (buyer-reserved) share of the
// deployment-wide ceiling on every one of its calls, so a burst of them could
// spend the whole ceiling before a single refusal was on record and starve an
// honest buyer out of verification. Now only an account's first call in the
// back-off window may draw the full ceiling; every later call draws from the
// reduced share. A burst of fresh accounts can therefore draw the
// buyer-reserved share at most once per account, so it can no longer spend the
// whole ceiling and an honest buyer still gets through.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { m, GooglePlayConfigError, GooglePlayApiError, state } = vi.hoisted(() => {
  class GooglePlayConfigError extends Error {}
  class GooglePlayApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  }
  return {
    m: {
      getCurrentUser: vi.fn(),
      playConfigured: vi.fn(),
      getSubscriptionV2: vi.fn(),
      acknowledgeSubscription: vi.fn(async () => undefined),
      planForProductId: vi.fn(),
      syncPlaySubscription: vi.fn(async () => undefined),
      getOrCreatePlayAccountId: vi.fn(),
      testPurchasesAllowed: vi.fn(),
    },
    GooglePlayConfigError,
    GooglePlayApiError,
    state: {
      callsByDid: {} as Record<string, number>,
    },
  };
});

vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/google-play', () => ({
  playConfigured: m.playConfigured,
  getSubscriptionV2: m.getSubscriptionV2,
  acknowledgeSubscription: m.acknowledgeSubscription,
  planForProductId: m.planForProductId,
  testPurchasesAllowed: m.testPurchasesAllowed,
  GooglePlayConfigError,
  GooglePlayApiError,
}));
vi.mock('@/lib/subscriptions', () => ({
  syncPlaySubscription: m.syncPlaySubscription,
  getOrCreatePlayAccountId: m.getOrCreatePlayAccountId,
}));
vi.mock('@/lib/db', () => ({
  toSqliteIso: (d: Date) => d.toISOString().replace('Z', '+00:00'),
  prisma: {
    playVerifyFailure: {
      count: vi.fn(async () => 0), // no refusals on record yet
      create: vi.fn(async () => ({})),
    },
    $executeRaw: vi.fn(async (_s: TemplateStringsArray, ...args: unknown[]) => {
      // Emulate the atomic INSERT ... SELECT ... WHERE. The bound numbers are
      // the per-account limit, the full ceiling, and the reduced ceiling; the
      // SQL's CASE picks the full ceiling only for a clean account (no prior
      // call, no refusal). Refusals are always 0 here, so cleanliness is just
      // "no prior call in the window".
      const did = args[1] as string;
      const [perAccountLimit, fullCeiling, reducedCeiling] = args.filter((a) => typeof a === 'number') as [number, number, number];
      const priorCalls = state.callsByDid[did] ?? 0;
      const ceiling = priorCalls === 0 ? fullCeiling : reducedCeiling;
      if (priorCalls >= perAccountLimit) return 0;
      const total = Object.values(state.callsByDid).reduce((a, b) => a + b, 0);
      if (total >= ceiling) return 0;
      state.callsByDid[did] = priorCalls + 1;
      return 1;
    }),
  },
}));

import { POST } from '@/app/api/subscriptions/play/verify/route';
import { MAX_GOOGLE_CALLS_PER_MINUTE } from '@/lib/play-verify-limit';

function post(purchaseToken: string): NextRequest {
  return new NextRequest('http://localhost/api/subscriptions/play/verify', {
    method: 'POST',
    body: JSON.stringify({ purchaseToken }),
    headers: { 'content-type': 'application/json' },
  });
}

function subscription() {
  return {
    subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE',
    lineItems: [{ productId: 'plus', expiryTime: '2027-01-04T12:00:00Z' }],
    acknowledgementState: 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
    externalAccountIdentifiers: { obfuscatedExternalAccountId: 'account-1' },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.callsByDid = {};
  m.playConfigured.mockReturnValue(true);
  m.getOrCreatePlayAccountId.mockResolvedValue('account-1');
  m.planForProductId.mockReturnValue('plus');
  m.testPurchasesAllowed.mockReturnValue(false);
  m.getSubscriptionV2.mockResolvedValue(subscription());
});

describe('POST /api/subscriptions/play/verify fresh-fleet burst', () => {
  it('a burst of fresh accounts cannot consume the buyer-reserved share', async () => {
    // Sixty fresh accounts, each with no refusal on record, each firing five
    // verifications. Only the first call of each may draw the full ceiling; the
    // rest draw the reduced share, so the fleet cannot fill the whole ceiling.
    const FLEET = 60;
    for (let a = 0; a < FLEET; a++) {
      const did = `did:plc:attacker-${a}`;
      m.getCurrentUser.mockResolvedValue({ did, handle: `a${a}.test`, displayName: 'A' });
      for (let i = 0; i < 5; i++) {
        await POST(post(`tok-${a}-${i}`));
      }
    }

    // An honest buyer arrives while the window is (nearly) full. The
    // buyer-reserved share must still let them through.
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:buyer', handle: 'buyer.test', displayName: 'B' });
    const res = await POST(post('tok-buyer'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, plan: 'plus' });

    // The fleet could not have spent the whole ceiling: the total admitted
    // stays under the deployment-wide bound, leaving the reserved share free.
    const totalAdmitted = Object.values(state.callsByDid).reduce((a, b) => a + b, 0);
    expect(totalAdmitted).toBeLessThan(MAX_GOOGLE_CALLS_PER_MINUTE);
  });
});
