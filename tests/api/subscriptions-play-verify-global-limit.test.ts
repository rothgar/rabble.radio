// tests/api/subscriptions-play-verify-global-limit.test.ts — POST /api/subscriptions/play/verify
//
// Guards the deployment-wide junk ceiling. The ceiling is filled only by
// attempts Google rejected (junk), so a fleet of looping accounts can spend
// the shared Android Publisher quota without ever locking an honest buyer out
// of verification (issue #901): a real buyer's token verifies, so it is never
// counted against the pool.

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
    // Shared, mutable state emulating the PlayVerifyFailure table.
    state: {
      globalJunk: 0,
      perAccountFailures: {} as Record<string, number>,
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
      count: vi.fn(async (arg: { where: { did?: string } }) => {
        const did = arg.where.did;
        if (did) return state.perAccountFailures[did] ?? 0;
        return state.globalJunk;
      }),
      create: vi.fn(async ({ data }: { data: { did: string } }) => {
        state.globalJunk += 1;
        state.perAccountFailures[data.did] = (state.perAccountFailures[data.did] ?? 0) + 1;
        return {};
      }),
    },
    $executeRaw: vi.fn(async (_s: TemplateStringsArray, ...args: unknown[]) => {
      const did = args[1] as string;
      const perAccountLimit = (args.filter((a) => typeof a === 'number') as number[])[0];
      if ((state.callsByDid[did] ?? 0) >= perAccountLimit) return 0;
      state.callsByDid[did] = (state.callsByDid[did] ?? 0) + 1;
      return 1;
    }),
  },
}));

import { POST } from '@/app/api/subscriptions/play/verify/route';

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
  state.globalJunk = 0;
  state.perAccountFailures = {};
  state.callsByDid = {};
  m.playConfigured.mockReturnValue(true);
  m.getOrCreatePlayAccountId.mockResolvedValue('account-1');
  m.planForProductId.mockReturnValue('plus');
  m.testPurchasesAllowed.mockReturnValue(false);
});

describe('POST /api/subscriptions/play/verify global limit', () => {
  it('bounds the junk reaching Google, however many accounts take part', async () => {
    // Every token the fleet presents is junk: Google rejects it every time
    // with a 4xx, which is what gets recorded as junk.
    m.getSubscriptionV2.mockRejectedValue(new GooglePlayApiError('rejected by Google', 404));

    const accounts = 60;
    for (let a = 0; a < accounts; a++) {
      const did = `did:plc:attacker-${a}`;
      m.getCurrentUser.mockResolvedValue({ did, handle: `a${a}.test`, displayName: 'A' });
      for (let i = 0; i < 5; i++) {
        await POST(post(`tok-${a}-${i}`));
      }
    }

    // Far below the uncapped N*5: the per-account back-off and the deployment
    // junk ceiling keep the junk reaching Google bounded.
    const junkReached = m.getSubscriptionV2.mock.calls.length;
    expect(junkReached).toBeLessThan(accounts * 5);
    expect(junkReached).toBeGreaterThan(0);
  });

  it('never locks an honest buyer out, even after a fleet has run', async () => {
    // A fleet of looping accounts fills the junk pool first.
    m.getSubscriptionV2.mockRejectedValue(new GooglePlayApiError('rejected by Google', 404));
    for (let a = 0; a < 60; a++) {
      const did = `did:plc:attacker-${a}`;
      m.getCurrentUser.mockResolvedValue({ did, handle: `a${a}.test`, displayName: 'A' });
      for (let i = 0; i < 5; i++) {
        await POST(post(`tok-${a}-${i}`));
      }
    }

    // Now an honest buyer arrives. Their token verifies, so they have no
    // recorded failures and are never counted against the junk pool.
    m.getSubscriptionV2.mockResolvedValue(subscription());
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:buyer', handle: 'buyer.test', displayName: 'B' });
    const res = await POST(post('tok-buyer'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, plan: 'plus' });
  });
});
