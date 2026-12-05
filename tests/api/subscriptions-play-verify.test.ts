// tests/api/subscriptions-play-verify.test.ts — POST /api/subscriptions/play/verify

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { m, GooglePlayConfigError } = vi.hoisted(() => {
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
    },
    GooglePlayConfigError,
  };
});

vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/google-play', () => ({
  playConfigured: m.playConfigured,
  getSubscriptionV2: m.getSubscriptionV2,
  acknowledgeSubscription: m.acknowledgeSubscription,
  planForProductId: m.planForProductId,
  GooglePlayConfigError,
}));
vi.mock('@/lib/subscriptions', () => ({
  syncPlaySubscription: m.syncPlaySubscription,
  getOrCreatePlayAccountId: m.getOrCreatePlayAccountId,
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
  m.playConfigured.mockReturnValue(true);
  m.getCurrentUser.mockResolvedValue(VIEWER);
  m.getOrCreatePlayAccountId.mockResolvedValue('account-1');
  m.planForProductId.mockReturnValue('plus');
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
  });

  it('400s on a purchase for an unknown product', async () => {
    m.getSubscriptionV2.mockResolvedValue(subscription());
    m.planForProductId.mockReturnValue(null);
    const res = await POST(post({ purchaseToken: 'tok' }));
    expect(res.status).toBe(400);
    expect(m.syncPlaySubscription).not.toHaveBeenCalled();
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
});
