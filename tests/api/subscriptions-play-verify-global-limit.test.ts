// tests/api/subscriptions-play-verify-global-limit.test.ts — POST /api/subscriptions/play/verify
//
// Guards the deployment-wide ceiling on verify calls: no matter how many
// accounts take part, the calls that can reach Google in a minute stay bounded
// by MAX_GOOGLE_CALLS_PER_MINUTE, so a fleet of throwaway accounts cannot
// spend the shared Android Publisher quota.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { m, GooglePlayConfigError, verifyCalls } = vi.hoisted(() => {
  class GooglePlayConfigError extends Error {}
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
    verifyCalls: [] as { did: string }[],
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
}));
vi.mock('@/lib/subscriptions', () => ({
  syncPlaySubscription: m.syncPlaySubscription,
  getOrCreatePlayAccountId: m.getOrCreatePlayAccountId,
}));
vi.mock('@/lib/db', () => ({
  toSqliteIso: (d: Date) => d.toISOString().replace('Z', '+00:00'),
  prisma: {
    $executeRaw: vi.fn(async (_strings: TemplateStringsArray, ...args: unknown[]) => {
      // The two bound numbers are the per-account and the deployment-wide
      // per-minute limits; the did is the second bound value. Emulate the
      // INSERT ... SELECT ... WHERE count < limit the statement stands in for.
      const did = args[1] as string;
      const [perAccountLimit, globalLimit] = args.filter((a) => typeof a === 'number') as [number, number];
      if (verifyCalls.filter((c) => c.did === did).length >= perAccountLimit) return 0;
      if (verifyCalls.length >= globalLimit) return 0;
      verifyCalls.push({ did });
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
  verifyCalls.length = 0;
  m.playConfigured.mockReturnValue(true);
  m.getOrCreatePlayAccountId.mockResolvedValue('account-1');
  m.planForProductId.mockReturnValue('plus');
  m.testPurchasesAllowed.mockReturnValue(false);
  m.getSubscriptionV2.mockResolvedValue(subscription());
});

// Drive `accounts` distinct accounts, each firing its full per-account
// allowance of verify calls, and return how many of the attempts actually
// reached Google (i.e. cleared the limit and would call the Publisher API).
async function spend(accounts: number): Promise<number> {
  for (let a = 0; a < accounts; a++) {
    const did = `did:plc:attacker-${a}`;
    m.getCurrentUser.mockResolvedValue({ did, handle: `attacker${a}.test`, displayName: 'Attacker' });
    for (let i = 0; i < 5; i++) {
      await POST(post(`tok-${a}-${i}`));
    }
  }
  return m.getSubscriptionV2.mock.calls.length;
}

describe('POST /api/subscriptions/play/verify global limit', () => {
  it('bounds the calls reaching Google however many accounts take part', async () => {
    // 1000 distinct accounts x 5 calls each = 5000 attempts in one minute.
    const reached = await spend(1000);
    expect(reached).toBeLessThan(5000);
    expect(reached).toBeLessThanOrEqual(MAX_GOOGLE_CALLS_PER_MINUTE);
  });
});
