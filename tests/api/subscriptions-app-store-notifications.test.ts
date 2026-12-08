// tests/api/subscriptions-app-store-notifications.test.ts
// POST /api/subscriptions/app-store/notifications — Apple's App Store
// Server Notifications V2 (issue #483). src/lib/app-store is mocked so
// this exercises only the route's own dispatch (JWS verification itself
// is covered by tests/lib/app-store.test.ts), across every notification
// kind the issue's done-when criteria names: purchase, renew, upgrade,
// expire, refund, duplicate.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => {
  class AppStoreVerificationError extends Error {}
  return {
    verifyAppleSignedPayload: vi.fn(),
    planForAppStoreProductId: vi.fn(),
    deriveAppStoreStatus: vi.fn(),
    syncAppStoreSubscription: vi.fn(async () => undefined),
    resolveAppStoreDid: vi.fn(),
    assertAppStoreAttribution: vi.fn(),
    AppStoreVerificationError,
  };
});

vi.mock('@/lib/app-store', () => ({
  verifyAppleSignedPayload: m.verifyAppleSignedPayload,
  planForAppStoreProductId: m.planForAppStoreProductId,
  deriveAppStoreStatus: m.deriveAppStoreStatus,
  syncAppStoreSubscription: m.syncAppStoreSubscription,
  resolveAppStoreDid: m.resolveAppStoreDid,
  assertAppStoreAttribution: m.assertAppStoreAttribution,
  AppStoreVerificationError: m.AppStoreVerificationError,
}));

import { POST } from '@/app/api/subscriptions/app-store/notifications/route';

const SIGNED_DATE = Date.now();

function notification(
  overrides: Partial<{ notificationType: string; subtype: string; signedRenewalInfo: string | null }> = {}
) {
  const signedRenewalInfo = 'signedRenewalInfo' in overrides ? overrides.signedRenewalInfo : 'sri';
  return {
    notificationType: overrides.notificationType ?? 'DID_RENEW',
    subtype: overrides.subtype,
    notificationUUID: 'uuid-1',
    signedDate: SIGNED_DATE,
    data: {
      bundleId: 'radio.rabble.ios',
      environment: 'Production' as const,
      signedTransactionInfo: 'sti',
      ...(signedRenewalInfo === null ? {} : { signedRenewalInfo }),
    },
  };
}

const TRANSACTION = {
  originalTransactionId: 'otx_1',
  transactionId: 'tx_1',
  productId: 'plus.monthly',
  bundleId: 'radio.rabble.ios',
  appAccountToken: 'tok_1',
  expiresDate: Date.now() + 86_400_000,
  signedDate: SIGNED_DATE,
  environment: 'Production' as const,
};
const RENEWAL = { originalTransactionId: 'otx_1', autoRenewStatus: 1 as const };
const DERIVED = { status: 'active', currentPeriodEnd: new Date(TRANSACTION.expiresDate), cancelAtPeriodEnd: false };

function post(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/subscriptions/app-store/notifications', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.verifyAppleSignedPayload.mockImplementation(async (jws: string) => {
    if (jws === 'sri') return RENEWAL;
    if (jws === 'sti') return TRANSACTION;
    return notification();
  });
  m.planForAppStoreProductId.mockReturnValue('plus');
  m.deriveAppStoreStatus.mockReturnValue(DERIVED);
  m.resolveAppStoreDid.mockResolvedValue('did:plc:alice');
  m.assertAppStoreAttribution.mockReturnValue(undefined);
});

describe('POST /api/subscriptions/app-store/notifications', () => {
  it('400s on a non-JSON body', async () => {
    const req = new NextRequest('http://localhost/api/subscriptions/app-store/notifications', {
      method: 'POST',
      body: 'not json',
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it('400s when signedPayload is missing', async () => {
    const res = await POST(post({}));
    expect(res.status).toBe(400);
  });

  it('401s when the outer signed payload fails verification', async () => {
    m.verifyAppleSignedPayload.mockRejectedValueOnce(new m.AppStoreVerificationError('bad chain'));
    const res = await POST(post({ signedPayload: 'bad' }));
    expect(res.status).toBe(401);
    expect(m.syncAppStoreSubscription).not.toHaveBeenCalled();
  });

  it('purchase (SUBSCRIBED/INITIAL_BUY): verifies, resolves did and syncs', async () => {
    m.verifyAppleSignedPayload.mockImplementation(async (jws: string) => {
      if (jws === 'payload') return notification({ notificationType: 'SUBSCRIBED', subtype: 'INITIAL_BUY' });
      if (jws === 'sti') return TRANSACTION;
      if (jws === 'sri') return RENEWAL;
      throw new Error('unexpected');
    });
    const res = await POST(post({ signedPayload: 'payload' }));
    expect(res.status).toBe(200);
    expect(m.deriveAppStoreStatus).toHaveBeenCalledWith(TRANSACTION, RENEWAL, new Date(SIGNED_DATE));
    expect(m.syncAppStoreSubscription).toHaveBeenCalledWith({
      did: 'did:plc:alice',
      originalTransactionId: 'otx_1',
      transactionId: TRANSACTION.transactionId,
      plan: 'plus',
      status: DERIVED.status,
      currentPeriodEnd: DERIVED.currentPeriodEnd,
      cancelAtPeriodEnd: DERIVED.cancelAtPeriodEnd,
      eventAt: new Date(SIGNED_DATE),
      // A Server Notification always comes from Apple's own servers, so it is
      // authoritative (issue #792).
      authoritative: true,
    });
  });

  it('renew (DID_RENEW): same shape, same sync call', async () => {
    m.verifyAppleSignedPayload.mockImplementation(async (jws: string) => {
      if (jws === 'payload') return notification({ notificationType: 'DID_RENEW' });
      if (jws === 'sti') return TRANSACTION;
      if (jws === 'sri') return RENEWAL;
      throw new Error('unexpected');
    });
    const res = await POST(post({ signedPayload: 'payload' }));
    expect(res.status).toBe(200);
    expect(m.syncAppStoreSubscription).toHaveBeenCalledTimes(1);
  });

  it('upgrade (DID_CHANGE_RENEWAL_PREF/UPGRADE): the new productId maps to the new plan', async () => {
    const upgraded = { ...TRANSACTION, productId: 'pro.monthly' };
    m.planForAppStoreProductId.mockImplementation((productId: string) => (productId === 'pro.monthly' ? 'pro' : 'plus'));
    m.verifyAppleSignedPayload.mockImplementation(async (jws: string) => {
      if (jws === 'payload') return notification({ notificationType: 'DID_CHANGE_RENEWAL_PREF', subtype: 'UPGRADE' });
      if (jws === 'sti') return upgraded;
      if (jws === 'sri') return RENEWAL;
      throw new Error('unexpected');
    });
    const res = await POST(post({ signedPayload: 'payload' }));
    expect(res.status).toBe(200);
    expect(m.syncAppStoreSubscription).toHaveBeenCalledWith(expect.objectContaining({ plan: 'pro' }));
  });

  it('expire (EXPIRED): derives from the transaction/renewal payloads, still syncs', async () => {
    const expired = { status: 'expired' as const, currentPeriodEnd: new Date(TRANSACTION.expiresDate), cancelAtPeriodEnd: false };
    m.deriveAppStoreStatus.mockReturnValue(expired);
    m.verifyAppleSignedPayload.mockImplementation(async (jws: string) => {
      if (jws === 'payload') return notification({ notificationType: 'EXPIRED', subtype: 'VOLUNTARY' });
      if (jws === 'sti') return TRANSACTION;
      if (jws === 'sri') return RENEWAL;
      throw new Error('unexpected');
    });
    const res = await POST(post({ signedPayload: 'payload' }));
    expect(res.status).toBe(200);
    expect(m.syncAppStoreSubscription).toHaveBeenCalledWith(expect.objectContaining({ status: 'expired' }));
  });

  it('refund (REFUND): has no renewal info, revoked status', async () => {
    const revoked = { status: 'revoked' as const, currentPeriodEnd: null, cancelAtPeriodEnd: false };
    const revokedTransaction = { ...TRANSACTION, revocationDate: Date.now() };
    m.deriveAppStoreStatus.mockReturnValue(revoked);
    m.verifyAppleSignedPayload.mockImplementation(async (jws: string) => {
      if (jws === 'payload') return notification({ notificationType: 'REFUND', signedRenewalInfo: null });
      if (jws === 'sti') return revokedTransaction;
      throw new Error('unexpected jws: sri should not be verified when absent');
    });
    const res = await POST(post({ signedPayload: 'payload' }));
    expect(res.status).toBe(200);
    expect(m.deriveAppStoreStatus).toHaveBeenCalledWith(revokedTransaction, null, new Date(SIGNED_DATE));
    expect(m.syncAppStoreSubscription).toHaveBeenCalledWith(expect.objectContaining({ status: 'revoked' }));
  });

  it('duplicate: redelivering the same notification syncs again, harmlessly (syncAppStoreSubscription itself is the idempotent upsert)', async () => {
    m.verifyAppleSignedPayload.mockImplementation(async (jws: string) => {
      if (jws === 'payload') return notification();
      if (jws === 'sti') return TRANSACTION;
      if (jws === 'sri') return RENEWAL;
      throw new Error('unexpected');
    });
    await POST(post({ signedPayload: 'payload' }));
    await POST(post({ signedPayload: 'payload' }));
    expect(m.syncAppStoreSubscription).toHaveBeenCalledTimes(2);
    expect(m.syncAppStoreSubscription.mock.calls[0]).toEqual(m.syncAppStoreSubscription.mock.calls[1]);
  });

  it('ignores (200s without syncing) an unrecognized product id', async () => {
    m.planForAppStoreProductId.mockReturnValue(null);
    const res = await POST(post({ signedPayload: 'payload' }));
    expect(res.status).toBe(200);
    expect(m.syncAppStoreSubscription).not.toHaveBeenCalled();
  });

  it('ignores (200s without syncing) a transaction with no resolvable did', async () => {
    m.resolveAppStoreDid.mockResolvedValue(null);
    const res = await POST(post({ signedPayload: 'payload' }));
    expect(res.status).toBe(200);
    expect(m.syncAppStoreSubscription).not.toHaveBeenCalled();
  });

  it('ignores (200s without syncing) a notification that fails app/environment attribution', async () => {
    m.assertAppStoreAttribution.mockImplementation(() => {
      throw new m.AppStoreVerificationError('Transaction does not belong to this app.');
    });
    const res = await POST(post({ signedPayload: 'payload' }));
    expect(res.status).toBe(200);
    expect((await res.json()).ignored).toBe('attribution_mismatch');
    expect(m.syncAppStoreSubscription).not.toHaveBeenCalled();
  });

  it("checks attribution against the notification envelope's own bundleId/environment, not the inner transaction's", async () => {
    m.verifyAppleSignedPayload.mockImplementation(async (jws: string) => {
      if (jws === 'payload') return notification();
      if (jws === 'sti') return TRANSACTION;
      if (jws === 'sri') return RENEWAL;
      throw new Error('unexpected');
    });
    await POST(post({ signedPayload: 'payload' }));
    expect(m.assertAppStoreAttribution).toHaveBeenCalledWith(
      { bundleId: notification().data.bundleId, environment: notification().data.environment },
      'did:plc:alice'
    );
  });

  it('200s and ignores an envelope with no data (e.g. RENEWAL_EXTENSION)', async () => {
    m.verifyAppleSignedPayload.mockImplementation(async () => ({
      notificationType: 'RENEWAL_EXTENSION',
      notificationUUID: 'uuid-1',
      signedDate: SIGNED_DATE,
    }));
    const res = await POST(post({ signedPayload: 'payload' }));
    expect(res.status).toBe(200);
    expect(m.syncAppStoreSubscription).not.toHaveBeenCalled();
  });

  it('200s and ignores an envelope whose data has no signedTransactionInfo (renewal-info-only)', async () => {
    m.verifyAppleSignedPayload.mockImplementation(async () => ({
      notificationType: 'DID_RENEW',
      notificationUUID: 'uuid-1',
      signedDate: SIGNED_DATE,
      data: {
        bundleId: 'radio.rabble.ios',
        environment: 'Production' as const,
        signedRenewalInfo: 'sri',
      },
    }));
    const res = await POST(post({ signedPayload: 'payload' }));
    expect(res.status).toBe(200);
    expect(m.syncAppStoreSubscription).not.toHaveBeenCalled();
  });

  it('4xxs (not 500) when the inner signedTransactionInfo fails verification', async () => {
    m.verifyAppleSignedPayload.mockImplementation(async (jws: string) => {
      if (jws === 'payload') return notification();
      throw new m.AppStoreVerificationError('inner payload failed verification');
    });
    const res = await POST(post({ signedPayload: 'payload' }));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(m.syncAppStoreSubscription).not.toHaveBeenCalled();
  });
});
