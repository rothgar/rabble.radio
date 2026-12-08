// tests/api/subscriptions-app-store-verify.test.ts — POST /api/subscriptions/app-store/verify
//
// src/lib/app-store(-api) is mocked so this exercises only the route's own
// did-attribution and dispatch logic (JWS verification itself is covered
// by tests/lib/app-store.test.ts, the App Store Server API client by
// tests/lib/app-store-api.test.ts).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => {
  class AppStoreVerificationError extends Error {}
  return {
    getCurrentUser: vi.fn(),
    verifyAppleSignedPayload: vi.fn(),
    planForAppStoreProductId: vi.fn(),
    deriveAppStoreStatus: vi.fn(),
    syncAppStoreSubscription: vi.fn(async () => undefined),
    resolveAppStoreDid: vi.fn(),
    assertAppStoreAttribution: vi.fn(),
    appStoreServerApiEnabled: vi.fn(),
    getAllSubscriptionStatuses: vi.fn(),
    AppStoreVerificationError,
  };
});

vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/app-store', () => ({
  verifyAppleSignedPayload: m.verifyAppleSignedPayload,
  planForAppStoreProductId: m.planForAppStoreProductId,
  deriveAppStoreStatus: m.deriveAppStoreStatus,
  syncAppStoreSubscription: m.syncAppStoreSubscription,
  resolveAppStoreDid: m.resolveAppStoreDid,
  assertAppStoreAttribution: m.assertAppStoreAttribution,
  AppStoreVerificationError: m.AppStoreVerificationError,
}));
vi.mock('@/lib/app-store-api', () => ({
  getAllSubscriptionStatuses: m.getAllSubscriptionStatuses,
  appStoreServerApiEnabled: m.appStoreServerApiEnabled,
}));

import { POST } from '@/app/api/subscriptions/app-store/verify/route';

const VIEWER = { did: 'did:plc:alice', handle: 'alice.test', displayName: 'Alice' };

const TRANSACTION = {
  originalTransactionId: 'otx_1',
  transactionId: 'tx_1',
  productId: 'plus.monthly',
  bundleId: 'radio.rabble.ios',
  appAccountToken: 'tok_1',
  expiresDate: Date.now() + 86_400_000,
  signedDate: Date.now(),
  environment: 'Production' as const,
};

const DERIVED = { status: 'active', currentPeriodEnd: new Date(), cancelAtPeriodEnd: false };

function post(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/subscriptions/app-store/verify', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.getCurrentUser.mockResolvedValue(VIEWER);
  m.verifyAppleSignedPayload.mockResolvedValue(TRANSACTION);
  m.resolveAppStoreDid.mockResolvedValue('did:plc:alice');
  m.planForAppStoreProductId.mockReturnValue('plus');
  m.deriveAppStoreStatus.mockReturnValue(DERIVED);
  m.appStoreServerApiEnabled.mockReturnValue(false);
  m.assertAppStoreAttribution.mockReturnValue(undefined);
});

describe('POST /api/subscriptions/app-store/verify', () => {
  it('401s when signed out', async () => {
    m.getCurrentUser.mockResolvedValue(null);
    const res = await POST(post({ signedTransaction: 'jws' }));
    expect(res.status).toBe(401);
  });

  it('400s when signedTransaction is missing', async () => {
    const res = await POST(post({}));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('validation_error');
  });

  it('400s when the JWS fails verification', async () => {
    m.verifyAppleSignedPayload.mockRejectedValue(new m.AppStoreVerificationError('bad chain'));
    const res = await POST(post({ signedTransaction: 'jws' }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_transaction');
  });

  it('400s when the transaction fails app/environment attribution (e.g. a different bundle id)', async () => {
    m.assertAppStoreAttribution.mockImplementation(() => {
      throw new m.AppStoreVerificationError('Transaction does not belong to this app.');
    });
    const res = await POST(post({ signedTransaction: 'jws' }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_transaction');
    expect(m.resolveAppStoreDid).not.toHaveBeenCalled();
    expect(m.syncAppStoreSubscription).not.toHaveBeenCalled();
  });

  it('passes the viewer did to assertAppStoreAttribution, for the Sandbox/App-Review allowlist', async () => {
    await POST(post({ signedTransaction: 'jws' }));
    expect(m.assertAppStoreAttribution).toHaveBeenCalledWith(
      { bundleId: TRANSACTION.bundleId, environment: TRANSACTION.environment },
      VIEWER.did
    );
  });

  it("403s when the transaction's appAccountToken was not issued to this account", async () => {
    m.resolveAppStoreDid.mockResolvedValue('did:plc:someone-else');
    const res = await POST(post({ signedTransaction: 'jws' }));
    expect(res.status).toBe(403);
    expect(m.syncAppStoreSubscription).not.toHaveBeenCalled();
  });

  it('403s when the token cannot be resolved to any account', async () => {
    m.resolveAppStoreDid.mockResolvedValue(null);
    const res = await POST(post({ signedTransaction: 'jws' }));
    expect(res.status).toBe(403);
  });

  it('purchase: verifies, derives status and syncs, falling back to the client transaction when the App Store Server API is not configured', async () => {
    const res = await POST(post({ signedTransaction: 'jws' }));
    expect(res.status).toBe(200);
    expect(m.getAllSubscriptionStatuses).not.toHaveBeenCalled();
    expect(m.deriveAppStoreStatus).toHaveBeenCalledWith(TRANSACTION, null);
    expect(m.syncAppStoreSubscription).toHaveBeenCalledWith({
      did: 'did:plc:alice',
      originalTransactionId: 'otx_1',
      transactionId: TRANSACTION.transactionId,
      plan: 'plus',
      status: DERIVED.status,
      currentPeriodEnd: DERIVED.currentPeriodEnd,
      cancelAtPeriodEnd: DERIVED.cancelAtPeriodEnd,
      eventAt: new Date(TRANSACTION.signedDate),
      // The App Store Server API is not configured here, so this is the
      // client's own transaction, not an authoritative source (issue #792).
      authoritative: false,
    });
  });

  it('unknown product: skips syncing but still 200s', async () => {
    m.planForAppStoreProductId.mockReturnValue(null);
    const res = await POST(post({ signedTransaction: 'jws' }));
    expect(res.status).toBe(200);
    expect(m.syncAppStoreSubscription).not.toHaveBeenCalled();
  });

  it('renew/upgrade: re-fetches the authoritative subscription group status and syncs every verified entry', async () => {
    m.appStoreServerApiEnabled.mockReturnValue(true);
    const renewedTransaction = { ...TRANSACTION, productId: 'pro.monthly', transactionId: 'tx_2' };
    m.getAllSubscriptionStatuses.mockResolvedValue([
      {
        subscriptionGroupIdentifier: 'g1',
        lastTransactions: [{ originalTransactionId: 'otx_1', status: 1, signedTransactionInfo: 'sti', signedRenewalInfo: 'sri' }],
      },
    ]);
    const renewalInfo = { originalTransactionId: 'otx_1', autoRenewStatus: 1 as const };
    m.planForAppStoreProductId.mockImplementation((productId: string) => (productId === 'pro.monthly' ? 'pro' : 'plus'));
    m.verifyAppleSignedPayload.mockImplementation(async (jws: string) => {
      if (jws === 'jws') return TRANSACTION;
      if (jws === 'sti') return renewedTransaction;
      if (jws === 'sri') return renewalInfo;
      throw new Error(`unexpected jws ${jws}`);
    });

    const res = await POST(post({ signedTransaction: 'jws' }));
    expect(res.status).toBe(200);
    expect(m.getAllSubscriptionStatuses).toHaveBeenCalledWith('otx_1', 'Production');
    expect(m.deriveAppStoreStatus).toHaveBeenCalledWith(renewedTransaction, renewalInfo);
    expect(m.syncAppStoreSubscription).toHaveBeenCalledTimes(1);
    expect(m.syncAppStoreSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ did: 'did:plc:alice', originalTransactionId: 'otx_1', plan: 'pro' })
    );
  });

  it('rejects (503) rather than falling back to the client transaction when the status lookup fails once the Server API is configured', async () => {
    m.appStoreServerApiEnabled.mockReturnValue(true);
    m.getAllSubscriptionStatuses.mockRejectedValue(new Error('network error'));
    const res = await POST(post({ signedTransaction: 'jws' }));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('app_store_lookup_failed');
    expect(m.syncAppStoreSubscription).not.toHaveBeenCalled();
  });

  it('rejects (503) when the Server API is configured but reports no entries for this transaction', async () => {
    m.appStoreServerApiEnabled.mockReturnValue(true);
    m.getAllSubscriptionStatuses.mockResolvedValue([]);
    const res = await POST(post({ signedTransaction: 'jws' }));
    expect(res.status).toBe(503);
    expect(m.syncAppStoreSubscription).not.toHaveBeenCalled();
  });

  it('duplicate: verifying the same transaction again is a harmless repeat sync', async () => {
    await POST(post({ signedTransaction: 'jws' }));
    await POST(post({ signedTransaction: 'jws' }));
    expect(m.syncAppStoreSubscription).toHaveBeenCalledTimes(2);
    expect(m.syncAppStoreSubscription.mock.calls[0]).toEqual(m.syncAppStoreSubscription.mock.calls[1]);
  });

  it("never syncs a sibling entry belonging to a different account's did", async () => {
    m.appStoreServerApiEnabled.mockReturnValue(true);
    const otherTransaction = { ...TRANSACTION, originalTransactionId: 'otx_other', transactionId: 'tx_other' };
    m.getAllSubscriptionStatuses.mockResolvedValue([
      {
        subscriptionGroupIdentifier: 'g1',
        lastTransactions: [{ originalTransactionId: 'otx_other', status: 1, signedTransactionInfo: 'sti_other' }],
      },
    ]);
    m.verifyAppleSignedPayload.mockImplementation(async (jws: string) => {
      if (jws === 'jws') return TRANSACTION;
      if (jws === 'sti_other') return otherTransaction;
      throw new Error(`unexpected jws ${jws}`);
    });
    m.resolveAppStoreDid.mockImplementation(async (originalTransactionId: string) =>
      originalTransactionId === 'otx_1' ? 'did:plc:alice' : 'did:plc:someone-else'
    );

    const res = await POST(post({ signedTransaction: 'jws' }));
    expect(res.status).toBe(200);
    expect(m.syncAppStoreSubscription).not.toHaveBeenCalled();
  });
});
