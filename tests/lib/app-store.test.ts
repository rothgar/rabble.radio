// tests/lib/app-store.test.ts
//
// src/lib/app-store.ts verifies Apple's signed payloads (StoreKit 2
// transactions, App Store Server Notifications V2) and keeps the shared
// Subscription table in sync. verifyAppleSignedPayload is exercised
// against a real, self-generated certificate chain and a real ES256
// signature (@peculiar/x509 + jose, never Apple's actual root — a
// locally-generated root is passed as `trustedRoots` the same way
// src/lib/payments.ts injects a test Stripe client), so the chain-building
// and signature-verification logic is genuinely checked, not mocked. The
// Prisma client is mocked for the plan-resolution and sync tests, the same
// style as tests/lib/subscriptions.test.ts.

import 'reflect-metadata';
import * as x509 from '@peculiar/x509';
import * as jose from 'jose';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  verifyAppleSignedPayload,
  AppStoreVerificationError,
  appStoreProductIdForPlan,
  planForAppStoreProductId,
  appStoreProductsConfigured,
  deriveAppStoreStatus,
  resolveAppStoreDid,
  syncAppStoreSubscription,
  type SyncAppStoreSubscriptionInput,
} from '@/lib/app-store';

const { mockUpdateManySubscription, mockCreateSubscription, mockFindFirstSubscription, mockFindUniqueToken } =
  vi.hoisted(() => ({
    mockUpdateManySubscription: vi.fn(),
    mockCreateSubscription: vi.fn(),
    mockFindFirstSubscription: vi.fn(),
    mockFindUniqueToken: vi.fn(),
  }));

vi.mock('@/lib/db', () => ({
  prisma: {
    subscription: {
      updateMany: mockUpdateManySubscription,
      create: mockCreateSubscription,
      findFirst: mockFindFirstSubscription,
    },
    appStoreAccountToken: { findUnique: mockFindUniqueToken },
  },
}));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

const ENV = { APPLE_PRODUCT_PLUS: 'plus.monthly', APPLE_PRODUCT_PRO: 'pro.monthly' };

interface Chain {
  root: x509.X509Certificate;
  leafKeys: CryptoKeyPair;
  x5c: string[];
}

/** A realistic 3-certificate chain (root -> intermediate -> leaf, like
 * Apple's own: leaf and intermediate travel in the JWS's `x5c`, the root is
 * the pinned trust anchor) signed with real ES256 keys generated on the
 * fly — never Apple's actual keys or certificates. */
async function buildChain(): Promise<Chain> {
  const alg = { name: 'ECDSA', hash: 'SHA-256' } as const;
  const rootKeys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const root = await x509.X509CertificateGenerator.createSelfSigned({
    name: 'CN=Test Root CA',
    keys: rootKeys,
    signingAlgorithm: alg,
    extensions: [new x509.BasicConstraintsExtension(true, undefined, true)],
  });
  const intermediateKeys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const intermediate = await x509.X509CertificateGenerator.create({
    subject: 'CN=Test Intermediate CA',
    issuer: root.subject,
    publicKey: intermediateKeys.publicKey,
    signingKey: rootKeys.privateKey,
    signingAlgorithm: alg,
    extensions: [new x509.BasicConstraintsExtension(true, 0, true)],
  });
  const leafKeys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const leaf = await x509.X509CertificateGenerator.create({
    subject: 'CN=Test Leaf',
    issuer: intermediate.subject,
    publicKey: leafKeys.publicKey,
    signingKey: intermediateKeys.privateKey,
    signingAlgorithm: alg,
    extensions: [new x509.BasicConstraintsExtension(false)],
  });
  return {
    root,
    leafKeys,
    x5c: [leaf, intermediate].map((c) => Buffer.from(c.rawData).toString('base64')),
  };
}

async function sign(chain: Chain, payload: Record<string, unknown>): Promise<string> {
  return new jose.CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: 'ES256', x5c: chain.x5c })
    .sign(chain.leafKeys.privateKey);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('verifyAppleSignedPayload', () => {
  it('verifies a payload signed by a chain that leads to the trusted root', async () => {
    const chain = await buildChain();
    const jws = await sign(chain, { hello: 'world' });
    const payload = await verifyAppleSignedPayload<{ hello: string }>(jws, [chain.root.toString('pem')]);
    expect(payload).toEqual({ hello: 'world' });
  });

  it('rejects a payload whose chain does not lead to the trusted root', async () => {
    const chain = await buildChain();
    const otherRoot = (await buildChain()).root;
    const jws = await sign(chain, { hello: 'world' });
    await expect(verifyAppleSignedPayload(jws, [otherRoot.toString('pem')])).rejects.toThrow(AppStoreVerificationError);
  });

  it('rejects a tampered payload (signature no longer matches)', async () => {
    const chain = await buildChain();
    const jws = await sign(chain, { hello: 'world' });
    const [h, , s] = jws.split('.');
    const tamperedPayload = Buffer.from(JSON.stringify({ hello: 'tampered' })).toString('base64url');
    const tampered = `${h}.${tamperedPayload}.${s}`;
    await expect(verifyAppleSignedPayload(tampered, [chain.root.toString('pem')])).rejects.toThrow(
      AppStoreVerificationError
    );
  });

  it('rejects a JWS with no certificate chain in its header', async () => {
    const chain = await buildChain();
    const jws = await new jose.CompactSign(new TextEncoder().encode(JSON.stringify({ hello: 'world' })))
      .setProtectedHeader({ alg: 'ES256' })
      .sign(chain.leafKeys.privateKey);
    await expect(verifyAppleSignedPayload(jws, [chain.root.toString('pem')])).rejects.toThrow(
      AppStoreVerificationError
    );
  });

  it('rejects a chain whose leaf certificate is not valid yet/anymore', async () => {
    const alg = { name: 'ECDSA', hash: 'SHA-256' } as const;
    const rootKeys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const root = await x509.X509CertificateGenerator.createSelfSigned({
      name: 'CN=Test Root CA',
      keys: rootKeys,
      signingAlgorithm: alg,
      extensions: [new x509.BasicConstraintsExtension(true, undefined, true)],
    });
    const leafKeys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const expiredLeaf = await x509.X509CertificateGenerator.create({
      subject: 'CN=Expired Leaf',
      issuer: root.subject,
      publicKey: leafKeys.publicKey,
      signingKey: rootKeys.privateKey,
      signingAlgorithm: alg,
      notBefore: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
      notAfter: new Date(Date.now() - 24 * 60 * 60 * 1000),
      extensions: [new x509.BasicConstraintsExtension(false)],
    });
    const jws = await new jose.CompactSign(new TextEncoder().encode(JSON.stringify({ hello: 'world' })))
      .setProtectedHeader({ alg: 'ES256', x5c: [Buffer.from(expiredLeaf.rawData).toString('base64')] })
      .sign(leafKeys.privateKey);
    await expect(verifyAppleSignedPayload(jws, [root.toString('pem')])).rejects.toThrow(AppStoreVerificationError);
  });
});

describe('appStoreProductIdForPlan / planForAppStoreProductId / appStoreProductsConfigured', () => {
  it('maps plans to configured product ids and back', async () => {
    expect(appStoreProductIdForPlan('plus', ENV)).toBe('plus.monthly');
    expect(appStoreProductIdForPlan('pro', ENV)).toBe('pro.monthly');
    expect(planForAppStoreProductId('plus.monthly', ENV)).toBe('plus');
    expect(planForAppStoreProductId('pro.monthly', ENV)).toBe('pro');
    expect(planForAppStoreProductId('unknown.product', ENV)).toBeNull();
  });

  it('is enabled only once both product ids are set', async () => {
    expect(appStoreProductsConfigured({})).toBe(false);
    expect(appStoreProductsConfigured({ APPLE_PRODUCT_PLUS: 'plus.monthly' })).toBe(false);
    expect(appStoreProductsConfigured(ENV)).toBe(true);
  });
});

describe('deriveAppStoreStatus', () => {
  const now = new Date('2026-01-15T00:00:00Z');
  const base = {
    originalTransactionId: 'otx_1',
    transactionId: 'tx_1',
    productId: 'plus.monthly',
    signedDate: now.getTime(),
    environment: 'Production' as const,
  };

  it('active: not expired, auto-renew on', () => {
    const result = deriveAppStoreStatus(
      { ...base, expiresDate: now.getTime() + 86_400_000 },
      { originalTransactionId: 'otx_1', autoRenewStatus: 1 },
      now
    );
    expect(result).toEqual({ status: 'active', currentPeriodEnd: new Date(now.getTime() + 86_400_000), cancelAtPeriodEnd: false });
  });

  it('active with auto-renew off still grants the plan until period end (cancelAtPeriodEnd)', () => {
    const result = deriveAppStoreStatus(
      { ...base, expiresDate: now.getTime() + 86_400_000 },
      { originalTransactionId: 'otx_1', autoRenewStatus: 0 },
      now
    );
    expect(result.status).toBe('active');
    expect(result.cancelAtPeriodEnd).toBe(true);
  });

  it('billing_retry: renewal info says in billing retry', () => {
    const result = deriveAppStoreStatus(
      { ...base, expiresDate: now.getTime() - 1000 },
      { originalTransactionId: 'otx_1', autoRenewStatus: 1, isInBillingRetryPeriod: true },
      now
    );
    expect(result.status).toBe('billing_retry');
  });

  it('grace_period: expired but within the renewal info grace window', () => {
    const result = deriveAppStoreStatus(
      { ...base, expiresDate: now.getTime() - 1000 },
      { originalTransactionId: 'otx_1', autoRenewStatus: 1, gracePeriodExpiresDate: now.getTime() + 86_400_000 },
      now
    );
    expect(result.status).toBe('grace_period');
    expect(result.currentPeriodEnd).toEqual(new Date(now.getTime() + 86_400_000));
  });

  it('expired: past expiresDate with no renewal info (App Store Server API unavailable)', () => {
    const result = deriveAppStoreStatus({ ...base, expiresDate: now.getTime() - 1000 }, null, now);
    expect(result).toEqual({ status: 'expired', currentPeriodEnd: new Date(now.getTime() - 1000), cancelAtPeriodEnd: false });
  });

  it('revoked: a revocationDate always wins, whatever the renewal info says', () => {
    const result = deriveAppStoreStatus(
      { ...base, expiresDate: now.getTime() + 86_400_000, revocationDate: now.getTime() - 1000 },
      { originalTransactionId: 'otx_1', autoRenewStatus: 1 },
      now
    );
    expect(result.status).toBe('revoked');
  });
});

describe('resolveAppStoreDid', () => {
  it("prefers an existing row's did over the token, so a row's owner can't be reassigned", async () => {
    mockFindFirstSubscription.mockResolvedValue({ did: 'did:plc:owner' });
    const did = await resolveAppStoreDid('otx_1', 'some-token');
    expect(did).toBe('did:plc:owner');
    expect(mockFindUniqueToken).not.toHaveBeenCalled();
  });

  it('falls back to the appAccountToken mapping for a new subscription', async () => {
    mockFindFirstSubscription.mockResolvedValue(null);
    mockFindUniqueToken.mockResolvedValue({ token: 'tok_1', did: 'did:plc:alice' });
    const did = await resolveAppStoreDid('otx_2', 'tok_1');
    expect(did).toBe('did:plc:alice');
    expect(mockFindUniqueToken).toHaveBeenCalledWith({ where: { token: 'tok_1' } });
  });

  it('returns null with no existing row and no token', async () => {
    mockFindFirstSubscription.mockResolvedValue(null);
    expect(await resolveAppStoreDid('otx_3', null)).toBeNull();
    expect(mockFindUniqueToken).not.toHaveBeenCalled();
  });

  it('returns null for an unrecognized token', async () => {
    mockFindFirstSubscription.mockResolvedValue(null);
    mockFindUniqueToken.mockResolvedValue(null);
    expect(await resolveAppStoreDid('otx_4', 'unknown-token')).toBeNull();
  });
});

describe('syncAppStoreSubscription', () => {
  interface FakeRow {
    status: string;
    lastEventAt: Date | null;
  }
  interface GuardedWhere {
    status: { notIn: string[] };
    OR?: Array<{ lastEventAt: null } | { lastEventAt: { lte: Date } }>;
  }
  let fakeRow: FakeRow | null = null;

  function matchesGuard(row: FakeRow | null, where: GuardedWhere): boolean {
    if (!row) return false;
    if (where.status.notIn.includes(row.status)) return false;
    if (where.OR) {
      return where.OR.some((clause) => {
        if ('lastEventAt' in clause && clause.lastEventAt === null) return row.lastEventAt == null;
        const lte = (clause as { lastEventAt: { lte: Date } }).lastEventAt?.lte;
        return lte !== undefined && row.lastEventAt !== null && row.lastEventAt.getTime() <= lte.getTime();
      });
    }
    return true;
  }

  beforeEach(() => {
    fakeRow = null;
    mockUpdateManySubscription.mockImplementation((args: { where: GuardedWhere; data: FakeRow }) =>
      Promise.resolve(matchesGuard(fakeRow, args.where) ? ((fakeRow = { ...args.data }), { count: 1 }) : { count: 0 })
    );
    mockCreateSubscription.mockImplementation((args: { data: FakeRow }) => {
      if (fakeRow) return Promise.reject(Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }));
      fakeRow = { ...args.data };
      return Promise.resolve(undefined);
    });
  });

  const input = (overrides: Partial<SyncAppStoreSubscriptionInput> = {}) => ({
    did: 'did:plc:alice',
    originalTransactionId: 'otx_1',
    plan: 'plus' as const,
    status: 'active' as const,
    currentPeriodEnd: new Date('2026-02-01T00:00:00Z'),
    cancelAtPeriodEnd: false,
    eventAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  });

  it('purchase: creates a new row', async () => {
    await syncAppStoreSubscription(input());
    expect(mockCreateSubscription).toHaveBeenCalledWith({
      data: expect.objectContaining({ provider: 'app_store', externalId: 'otx_1', plan: 'plus', status: 'active' }),
    });
    expect(fakeRow?.status).toBe('active');
  });

  it('renew: a later event with the same plan/status still updates lastEventAt', async () => {
    await syncAppStoreSubscription(input({ eventAt: new Date('2026-01-01T00:00:00Z') }));
    await syncAppStoreSubscription(
      input({ eventAt: new Date('2026-02-01T00:00:00Z'), currentPeriodEnd: new Date('2026-03-01T00:00:00Z') })
    );
    expect(fakeRow?.lastEventAt).toEqual(new Date('2026-02-01T00:00:00Z'));
  });

  it('upgrade: the same originalTransactionId moves to the higher plan', async () => {
    await syncAppStoreSubscription(input({ plan: 'plus', eventAt: new Date('2026-01-01T00:00:00Z') }));
    await syncAppStoreSubscription(input({ plan: 'pro', eventAt: new Date('2026-01-02T00:00:00Z') }));
    expect(mockCreateSubscription).toHaveBeenCalledTimes(1);
    expect(fakeRow).toEqual(expect.objectContaining({ plan: 'pro' }));
  });

  it('expire: a terminal status is written and then never overwritten by an older event', async () => {
    await syncAppStoreSubscription(input({ status: 'active', eventAt: new Date('2026-01-01T00:00:00Z') }));
    await syncAppStoreSubscription(input({ status: 'expired', eventAt: new Date('2026-02-01T00:00:00Z') }));
    expect(fakeRow?.status).toBe('expired');
    await syncAppStoreSubscription(input({ status: 'active', eventAt: new Date('2026-01-15T00:00:00Z') }));
    expect(fakeRow?.status).toBe('expired');
  });

  it('refund: a revoked status is terminal too', async () => {
    await syncAppStoreSubscription(input({ status: 'active', eventAt: new Date('2026-01-01T00:00:00Z') }));
    await syncAppStoreSubscription(input({ status: 'revoked', eventAt: new Date('2026-01-02T00:00:00Z') }));
    expect(fakeRow?.status).toBe('revoked');
  });

  it('duplicate: redelivering the exact same event is a harmless no-op', async () => {
    const i = input({ eventAt: new Date('2026-01-01T00:00:00Z') });
    await syncAppStoreSubscription(i);
    await syncAppStoreSubscription(i);
    expect(mockCreateSubscription).toHaveBeenCalledTimes(1);
    expect(fakeRow?.status).toBe('active');
  });
});
