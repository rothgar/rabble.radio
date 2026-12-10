// tests/api/subscriptions-play-rtdn.test.ts — POST /api/subscriptions/play/rtdn
//
// Google Play's Real-time Developer Notifications, delivered as a Pub/Sub
// push message (issue #484): auth via the URL token, decoding the
// base64-encoded DeveloperNotification, re-fetching and syncing the
// subscription's current state, and tolerating messages there's nothing to
// do with (no data, not a subscription notification, unresolvable account).

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { m, GooglePlayConfigError } = vi.hoisted(() => {
  class GooglePlayConfigError extends Error {}
  return {
    m: {
      playConfigured: vi.fn(),
      getSubscriptionV2: vi.fn(),
      acknowledgeSubscription: vi.fn(async () => undefined),
      syncPlaySubscription: vi.fn(async () => undefined),
      didForPlayAccountId: vi.fn(),
    },
    GooglePlayConfigError,
  };
});

vi.mock('@/lib/google-play', () => ({
  playConfigured: m.playConfigured,
  getSubscriptionV2: m.getSubscriptionV2,
  acknowledgeSubscription: m.acknowledgeSubscription,
  GooglePlayConfigError,
}));
vi.mock('@/lib/subscriptions', () => ({
  syncPlaySubscription: m.syncPlaySubscription,
  didForPlayAccountId: m.didForPlayAccountId,
}));

import { POST } from '@/app/api/subscriptions/play/rtdn/route';

const RTDN_TOKEN = 'rtdn-secret';
const originalEnv = process.env.GOOGLE_PLAY_RTDN_TOKEN;

function notificationBody(notification: Record<string, unknown>): unknown {
  return { message: { data: btoa(JSON.stringify(notification)), messageId: 'm1', publishTime: '2026-12-01T00:00:00Z' } };
}

function post(body: unknown, token = RTDN_TOKEN): NextRequest {
  const url = token ? `http://localhost/api/subscriptions/play/rtdn?token=${token}` : 'http://localhost/api/subscriptions/play/rtdn';
  return new NextRequest(url, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.GOOGLE_PLAY_RTDN_TOKEN = RTDN_TOKEN;
  m.playConfigured.mockReturnValue(true);
  m.didForPlayAccountId.mockResolvedValue('did:plc:alice');
  m.getSubscriptionV2.mockResolvedValue({
    subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE',
    lineItems: [{ productId: 'plus' }],
    externalAccountIdentifiers: { obfuscatedExternalAccountId: 'account-1' },
    acknowledgementState: 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
  });
});

afterAll(() => {
  if (originalEnv === undefined) delete process.env.GOOGLE_PLAY_RTDN_TOKEN;
  else process.env.GOOGLE_PLAY_RTDN_TOKEN = originalEnv;
});

describe('POST /api/subscriptions/play/rtdn', () => {
  it('401s without the right token', async () => {
    const res = await POST(post(notificationBody({}), 'wrong'));
    expect(res.status).toBe(401);
    expect(m.getSubscriptionV2).not.toHaveBeenCalled();
  });

  it('401s with no token at all', async () => {
    const res = await POST(post(notificationBody({}), ''));
    expect(res.status).toBe(401);
  });

  it('500s when Play is not configured', async () => {
    m.playConfigured.mockReturnValue(false);
    const res = await POST(post(notificationBody({})));
    expect(res.status).toBe(500);
  });

  it('tolerates a push message with no data', async () => {
    const res = await POST(post({ message: {} }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, ignored: 'no_data' });
  });

  it('tolerates an unparseable payload', async () => {
    const res = await POST(post({ message: { data: 'not-base64-json' } }));
    expect(res.status).toBe(200);
  });

  it('ignores a notification that is not about a subscription', async () => {
    const res = await POST(post(notificationBody({ oneTimeProductNotification: {} })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, ignored: 'not_a_subscription_notification' });
    expect(m.getSubscriptionV2).not.toHaveBeenCalled();
  });

  it('purchase/renew: re-fetches and syncs from the current state', async () => {
    const res = await POST(
      post(
        notificationBody({
          eventTimeMillis: '1800000000000',
          subscriptionNotification: { notificationType: 4, purchaseToken: 'token-1', subscriptionId: 'plus' },
        })
      )
    );
    expect(res.status).toBe(200);
    expect(m.getSubscriptionV2).toHaveBeenCalledWith('token-1');
    expect(m.syncPlaySubscription).toHaveBeenCalledWith(
      'did:plc:alice',
      'token-1',
      expect.objectContaining({ subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE' }),
      new Date(1_800_000_000_000)
    );
  });

  it('cancel/expire/revoke: still re-fetches and syncs — the notification type itself never drives the write', async () => {
    m.getSubscriptionV2.mockResolvedValue({
      subscriptionState: 'SUBSCRIPTION_STATE_EXPIRED',
      lineItems: [{ productId: 'plus' }],
      externalAccountIdentifiers: { obfuscatedExternalAccountId: 'account-1' },
      acknowledgementState: 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
    });
    const res = await POST(
      post(notificationBody({ subscriptionNotification: { notificationType: 13, purchaseToken: 'token-1' } }))
    );
    expect(res.status).toBe(200);
    expect(m.syncPlaySubscription).toHaveBeenCalledWith('did:plc:alice', 'token-1', expect.objectContaining({ subscriptionState: 'SUBSCRIPTION_STATE_EXPIRED' }), expect.any(Date));
  });

  it('passes a licence-tester test purchase through to the sync (which applies the opt-in gate)', async () => {
    m.getSubscriptionV2.mockResolvedValue({
      subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE',
      lineItems: [{ productId: 'plus' }],
      externalAccountIdentifiers: { obfuscatedExternalAccountId: 'account-1' },
      acknowledgementState: 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
      testPurchase: true,
    });
    const res = await POST(
      post(notificationBody({ subscriptionNotification: { notificationType: 4, purchaseToken: 'token-1' } }))
    );
    expect(res.status).toBe(200);
    // The route forwards the subscription (testPurchase flag intact) to the
    // sync, which is where the opt-in gate decides whether it grants a plan.
    expect(m.syncPlaySubscription).toHaveBeenCalledWith('did:plc:alice', 'token-1', expect.objectContaining({ testPurchase: true }), expect.any(Date));
  });

  it('acknowledges a purchase Play still reports unacknowledged (a new subscription that reached RTDN before the app\'s own verify call)', async () => {
    m.getSubscriptionV2.mockResolvedValue({
      subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE',
      lineItems: [{ productId: 'plus' }],
      externalAccountIdentifiers: { obfuscatedExternalAccountId: 'account-1' },
      acknowledgementState: 'ACKNOWLEDGEMENT_STATE_PENDING',
    });
    const res = await POST(
      post(notificationBody({ subscriptionNotification: { notificationType: 4, purchaseToken: 'token-1' } }))
    );
    expect(res.status).toBe(200);
    expect(m.acknowledgeSubscription).toHaveBeenCalledWith('token-1', 'plus', process.env);
  });

  it('never acknowledges a renewal or cancellation — already acknowledged at the original purchase', async () => {
    const res = await POST(
      post(notificationBody({ subscriptionNotification: { notificationType: 2, purchaseToken: 'token-1' } }))
    );
    expect(res.status).toBe(200);
    expect(m.acknowledgeSubscription).not.toHaveBeenCalled();
  });

  it('502s when acknowledging fails (worth a Pub/Sub retry) — the sync has still already landed', async () => {
    m.getSubscriptionV2.mockResolvedValue({
      subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE',
      lineItems: [{ productId: 'plus' }],
      externalAccountIdentifiers: { obfuscatedExternalAccountId: 'account-1' },
      acknowledgementState: 'ACKNOWLEDGEMENT_STATE_PENDING',
    });
    m.acknowledgeSubscription.mockRejectedValueOnce(new Error('network error'));
    const res = await POST(
      post(notificationBody({ subscriptionNotification: { notificationType: 4, purchaseToken: 'token-1' } }))
    );
    expect(res.status).toBe(502);
    expect(m.syncPlaySubscription).toHaveBeenCalled();
  });

  it("ignores (200, no sync) when the purchase's account id resolves to no one", async () => {
    m.didForPlayAccountId.mockResolvedValue(null);
    const res = await POST(post(notificationBody({ subscriptionNotification: { notificationType: 2, purchaseToken: 'token-1' } })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, ignored: 'unresolved_account' });
    expect(m.syncPlaySubscription).not.toHaveBeenCalled();
  });

  it('duplicate delivery: redelivering the same notification re-fetches and syncs again, harmlessly', async () => {
    const body = notificationBody({ subscriptionNotification: { notificationType: 2, purchaseToken: 'token-1' } });
    await POST(post(body));
    await POST(post(body));
    expect(m.syncPlaySubscription).toHaveBeenCalledTimes(2);
  });

  it('502s when Play is unreachable (a transport failure worth a Pub/Sub retry)', async () => {
    m.getSubscriptionV2.mockRejectedValue(new Error('network error'));
    const res = await POST(post(notificationBody({ subscriptionNotification: { notificationType: 2, purchaseToken: 'token-1' } })));
    expect(res.status).toBe(502);
  });

  it('500s when Play rejects the fetch as misconfigured', async () => {
    m.getSubscriptionV2.mockRejectedValue(new GooglePlayConfigError('no key'));
    const res = await POST(post(notificationBody({ subscriptionNotification: { notificationType: 2, purchaseToken: 'token-1' } })));
    expect(res.status).toBe(500);
  });
});
