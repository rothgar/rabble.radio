// tests/api/subscriptions-play-verify.test.ts — POST /api/subscriptions/play/verify

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { m, GooglePlayConfigError, GooglePlayApiError, verifyCalls } = vi.hoisted(() => {
  class GooglePlayConfigError extends Error {}
  class GooglePlayApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.name = 'GooglePlayApiError';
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
      playVerifyFailureCreate: vi.fn(async () => ({})),
    },
    GooglePlayConfigError,
    GooglePlayApiError,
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
      count: vi.fn(async () => 0), // no recorded failures: no back-off, no junk ceiling
      create: m.playVerifyFailureCreate,
    },
    $executeRaw: vi.fn(async (_strings: TemplateStringsArray, ...args: unknown[]) => {
      // Emulate the atomic INSERT ... SELECT ... WHERE. The bound numbers are
      // the per-account limit, the full ceiling, and the reduced ceiling; the
      // SQL's CASE picks the full ceiling only for a clean account (no prior
      // call, no refusal). Refusals are always 0 here, so cleanliness is just
      // "no prior call".
      const did = args[1] as string;
      const [perAccountLimit, fullCeiling, reducedCeiling] = args.filter((a) => typeof a === 'number') as [number, number, number];
      const priorCalls = verifyCalls.filter((c) => c.did === did).length;
      const ceiling = priorCalls === 0 ? fullCeiling : reducedCeiling;
      if (priorCalls >= perAccountLimit) return 0;
      if (verifyCalls.length >= ceiling) return 0;
      verifyCalls.push({ did });
      return 1;
    }),
  },
}));

import { POST } from '@/app/api/subscriptions/play/verify/route';

const VIEWER = { did: 'did:plc:alice', handle: 'alice.test', displayName: 'Alice' };

function post(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/subscriptions/play/verify', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

function subscription(overrides: Record<string, unknown> = {}) {
  return {
    subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE',
    lineItems: [{ productId: 'plus', expiryTime: '2027-01-04T12:00:00Z' }],
    acknowledgementState: 'ACKNOWLEDGEMENT_STATE_PENDING',
    externalAccountIdentifiers: { obfuscatedExternalAccountId: 'account-1' },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  verifyCalls.length = 0;
  m.playConfigured.mockReturnValue(true);
  m.getCurrentUser.mockResolvedValue(VIEWER);
  m.getOrCreatePlayAccountId.mockResolvedValue('account-1');
  m.planForProductId.mockReturnValue('plus');
  // Fail closed by default: a deployment that has not opted in refuses test
  // purchases. Individual tests opt in explicitly where they need to.
  m.testPurchasesAllowed.mockReturnValue(false);
});

describe('POST /api/subscriptions/play/verify', () => {
  it('503s while Google Play is not configured', async () => {
    m.playConfigured.mockReturnValue(false);
    const res = await POST(post({ purchaseToken: 'tok' }));
    expect(res.status).toBe(503);
    expect(m.getSubscriptionV2).not.toHaveBeenCalled();
  });

  it('401s when signed out', async () => {
    m.getCurrentUser.mockResolvedValue(null);
    const res = await POST(post({ purchaseToken: 'tok' }));
    expect(res.status).toBe(401);
  });

  it('400s without a purchaseToken', async () => {
    const res = await POST(post({}));
    expect(res.status).toBe(400);
  });

  it('502s when Play verification fails transiently', async () => {
    m.getSubscriptionV2.mockRejectedValue(new Error('network error'));
    const res = await POST(post({ purchaseToken: 'tok' }));
    expect(res.status).toBe(502);
  });

  it.each([400, 404, 410])(
    'records a failure when Google says the token is not a purchase (%i)',
    async (status) => {
      m.getSubscriptionV2.mockRejectedValue(new GooglePlayApiError('not a purchase', status));
      const res = await POST(post({ purchaseToken: 'tok' }));
      expect(res.status).toBe(502);
      expect(m.playVerifyFailureCreate).toHaveBeenCalledTimes(1);
    }
  );

  it.each([401, 403, 429])(
    'does not record a failure on a Google-side %i (not the buyer\'s fault)',
    async (status) => {
      m.getSubscriptionV2.mockRejectedValue(new GooglePlayApiError('google hiccup', status));
      const res = await POST(post({ purchaseToken: 'tok' }));
      expect(res.status).toBe(502);
      expect(m.playVerifyFailureCreate).not.toHaveBeenCalled();
    }
  );

  it('does not record a failure on a Google 5xx (not the buyer\'s fault)', async () => {
    m.getSubscriptionV2.mockRejectedValue(new GooglePlayApiError('server error', 500));
    const res = await POST(post({ purchaseToken: 'tok' }));
    expect(res.status).toBe(502);
    expect(m.playVerifyFailureCreate).not.toHaveBeenCalled();
  });

  it('does not record a failure on a network/infra error', async () => {
    m.getSubscriptionV2.mockRejectedValue(new Error('network error'));
    await POST(post({ purchaseToken: 'tok' }));
    expect(m.playVerifyFailureCreate).not.toHaveBeenCalled();
  });

  it('records a failure when the token cannot be encoded (thrown before the request is sent)', async () => {
    // A token that cannot be encoded (e.g. a lone surrogate) throws a
    // URIError from encodeURIComponent before any request reaches Google.
    // That is the buyer's responsibility, so it is recorded and backs the
    // account off — unlike a network/infra error, which is not.
    m.getSubscriptionV2.mockRejectedValue(new URIError('URI malformed'));
    const res = await POST(post({ purchaseToken: 'tok' }));
    expect(res.status).toBe(502);
    expect(m.playVerifyFailureCreate).toHaveBeenCalledTimes(1);
  });

  it('503s when verification throws GooglePlayConfigError', async () => {
    m.getSubscriptionV2.mockRejectedValue(new GooglePlayConfigError('no key'));
    const res = await POST(post({ purchaseToken: 'tok' }));
    expect(res.status).toBe(503);
  });

  it("403s when the purchase's account id does not match the signed-in user's", async () => {
    m.getSubscriptionV2.mockResolvedValue(subscription({ externalAccountIdentifiers: { obfuscatedExternalAccountId: 'someone-else' } }));
    const res = await POST(post({ purchaseToken: 'tok' }));
    expect(res.status).toBe(403);
    expect(m.syncPlaySubscription).not.toHaveBeenCalled();
    // A token Google accepted but that is not this account's is still junk: a
    // fleet sharing one token would otherwise never be counted.
    expect(m.playVerifyFailureCreate).toHaveBeenCalledTimes(1);
  });

  it('400s on a purchase for an unknown product', async () => {
    m.getSubscriptionV2.mockResolvedValue(subscription());
    m.planForProductId.mockReturnValue(null);
    const res = await POST(post({ purchaseToken: 'tok' }));
    expect(res.status).toBe(400);
    expect(m.syncPlaySubscription).not.toHaveBeenCalled();
    expect(m.playVerifyFailureCreate).toHaveBeenCalledTimes(1);
  });

  it('429s an account that exceeds the per-minute limit, before calling Google', async () => {
    m.getSubscriptionV2.mockResolvedValue(subscription());
    // 30 calls in one minute: well above any sane per-minute limit, so at
    // least some of them must be refused before reaching Google.
    const statuses: number[] = [];
    for (let i = 0; i < 30; i++) {
      const res = await POST(post({ purchaseToken: `tok-${i}` }));
      statuses.push(res.status);
    }
    expect(statuses).toContain(429);
    expect(m.getSubscriptionV2.mock.calls.length).toBeLessThan(30);
  });

  it('syncs, acknowledges a pending purchase, and returns the plan', async () => {
    m.getSubscriptionV2.mockResolvedValue(subscription());
    const res = await POST(post({ purchaseToken: 'tok' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, plan: 'plus' });
    expect(m.syncPlaySubscription).toHaveBeenCalledWith('did:plc:alice', 'tok', expect.objectContaining({ subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE' }), expect.any(Date));
    expect(m.acknowledgeSubscription).toHaveBeenCalledWith('tok', 'plus', process.env);
  });

  it('does not re-acknowledge an already-acknowledged purchase', async () => {
    m.getSubscriptionV2.mockResolvedValue(subscription({ acknowledgementState: 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED' }));
    const res = await POST(post({ purchaseToken: 'tok' }));
    expect(res.status).toBe(200);
    expect(m.acknowledgeSubscription).not.toHaveBeenCalled();
  });

  it('403s a licence-tester test purchase where the deployment has not opted in', async () => {
    m.testPurchasesAllowed.mockReturnValue(false);
    m.getSubscriptionV2.mockResolvedValue(subscription({ testPurchase: {} }));
    const res = await POST(post({ purchaseToken: 'tok' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: 'test_purchase_not_accepted' });
    expect(m.syncPlaySubscription).not.toHaveBeenCalled();
    expect(m.playVerifyFailureCreate).toHaveBeenCalledTimes(1);
  });

  it('accepts a licence-tester test purchase where the deployment has opted in', async () => {
    m.testPurchasesAllowed.mockReturnValue(true);
    m.getSubscriptionV2.mockResolvedValue(subscription({ testPurchase: {} }));
    const res = await POST(post({ purchaseToken: 'tok' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, plan: 'plus' });
    expect(m.syncPlaySubscription).toHaveBeenCalled();
  });
});
