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
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  verifyAppleSignedPayload,
  assertAppStoreAttribution,
  AppStoreVerificationError,
  appStoreProductIdForPlan,
  planForAppStoreProductId,
  appStoreProductsConfigured,
  deriveAppStoreStatus,
  resolveAppStoreDid,
  syncAppStoreSubscription,
  type SyncAppStoreSubscriptionInput,
} from '@/lib/app-store';

// Apple's own marker OIDs (src/lib/app-store.ts#verifyAppleSignedPayload);
// a NULL value since only the OID's presence is checked, never its content.
const APPLE_INTERMEDIATE_OID = '1.2.840.113635.100.6.2.1';
const APPLE_LEAF_OID = '1.2.840.113635.100.6.11.1';
const ASN1_NULL = new Uint8Array([0x05, 0x00]).buffer;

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

interface BuildChainOptions {
  /** Default true: the marker extensions both have to carry. */
  intermediateOid?: boolean;
  leafOid?: boolean;
  /** Default true: BasicConstraints#ca on the intermediate. */
  intermediateCA?: boolean;
  leafNotBefore?: Date;
  leafNotAfter?: Date;
  /** Appended to the real chain's x5c, so a test can make it the wrong length. */
  extraCerts?: x509.X509Certificate[];
}

/** A realistic 3-certificate chain (root -> intermediate -> leaf, like
 * Apple's own: all three travel in the JWS's `x5c`, the root checked by
 * exact equality against the pinned trust anchor) signed with real ES256
 * keys generated on the fly — never Apple's actual keys or certificates. */
async function buildChain(options: BuildChainOptions = {}): Promise<Chain> {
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
  const intermediateExtensions: x509.Extension[] = [
    new x509.BasicConstraintsExtension(options.intermediateCA ?? true, 0, true),
  ];
  if (options.intermediateOid ?? true) {
    intermediateExtensions.push(new x509.Extension(APPLE_INTERMEDIATE_OID, false, ASN1_NULL));
  }
  const intermediate = await x509.X509CertificateGenerator.create({
    subject: 'CN=Test Intermediate CA',
    issuer: root.subject,
    publicKey: intermediateKeys.publicKey,
    signingKey: rootKeys.privateKey,
    signingAlgorithm: alg,
    extensions: intermediateExtensions,
  });
  const leafKeys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const leafExtensions: x509.Extension[] = [new x509.BasicConstraintsExtension(false)];
  if (options.leafOid ?? true) {
    leafExtensions.push(new x509.Extension(APPLE_LEAF_OID, false, ASN1_NULL));
  }
  const leaf = await x509.X509CertificateGenerator.create({
    subject: 'CN=Test Leaf',
    issuer: intermediate.subject,
    publicKey: leafKeys.publicKey,
    signingKey: intermediateKeys.privateKey,
    signingAlgorithm: alg,
    notBefore: options.leafNotBefore,
    notAfter: options.leafNotAfter,
    extensions: leafExtensions,
  });
  return {
    root,
    leafKeys,
    x5c: [leaf, intermediate, root, ...(options.extraCerts ?? [])].map((c) => Buffer.from(c.rawData).toString('base64')),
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
    const chain = await buildChain({
      leafNotBefore: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
      leafNotAfter: new Date(Date.now() - 24 * 60 * 60 * 1000),
    });
    const jws = await sign(chain, { hello: 'world' });
    await expect(verifyAppleSignedPayload(jws, [chain.root.toString('pem')])).rejects.toThrow(AppStoreVerificationError);
  });

  it('rejects a chain whose x5c does not have exactly three certificates', async () => {
    const chain = await buildChain({ extraCerts: [(await buildChain()).root] });
    const jws = await sign(chain, { hello: 'world' });
    await expect(verifyAppleSignedPayload(jws, [chain.root.toString('pem')])).rejects.toThrow(AppStoreVerificationError);
  });

  it("rejects a chain whose intermediate isn't a CA (basicConstraints ca:false)", async () => {
    const chain = await buildChain({ intermediateCA: false });
    const jws = await sign(chain, { hello: 'world' });
    await expect(verifyAppleSignedPayload(jws, [chain.root.toString('pem')])).rejects.toThrow(AppStoreVerificationError);
  });

  it("rejects a chain whose intermediate is missing Apple's marker extension (e.g. a WWDR-style cert issued for something else)", async () => {
    const chain = await buildChain({ intermediateOid: false });
    const jws = await sign(chain, { hello: 'world' });
    await expect(verifyAppleSignedPayload(jws, [chain.root.toString('pem')])).rejects.toThrow(AppStoreVerificationError);
  });

  it("rejects a chain whose leaf is missing Apple's marker extension", async () => {
    const chain = await buildChain({ leafOid: false });
    const jws = await sign(chain, { hello: 'world' });
    await expect(verifyAppleSignedPayload(jws, [chain.root.toString('pem')])).rejects.toThrow(AppStoreVerificationError);
  });
});

describe('assertAppStoreAttribution', () => {
  // rabble.radio: the production deployment. It has not opted into Sandbox,
  // so a Sandbox transaction only gets through for an App Review did.
  const PROD = { APPLE_BUNDLE_ID: 'radio.rabble.ios', PUBLIC_URL: 'https://rabble.radio' };
  // rabble.rodeo: the development deployment, which opts into Sandbox.
  const RODEO = { APPLE_BUNDLE_ID: 'radio.rabble.ios', APPLE_ALLOW_SANDBOX: 'true' };
  // An unconfigured deployment: the right bundle id, but no Sandbox opt-in.
  const BARE = { APPLE_BUNDLE_ID: 'radio.rabble.ios' };

  it('rejects when APPLE_BUNDLE_ID is not configured, whatever the transaction says', () => {
    expect(() => assertAppStoreAttribution({ bundleId: 'radio.rabble.ios', environment: 'Production' }, null, {})).toThrow(
      AppStoreVerificationError
    );
  });

  it('rejects a transaction from a different app', () => {
    expect(() =>
      assertAppStoreAttribution({ bundleId: 'com.someone.else', environment: 'Production' }, null, PROD)
    ).toThrow(AppStoreVerificationError);
  });

  it('accepts a Production transaction for this app on any deployment', () => {
    expect(() =>
      assertAppStoreAttribution({ bundleId: 'radio.rabble.ios', environment: 'Production' }, null, PROD)
    ).not.toThrow();
  });

  it('rejects a Sandbox transaction when APPLE_ALLOW_SANDBOX is unset (fails closed)', () => {
    expect(() =>
      assertAppStoreAttribution({ bundleId: 'radio.rabble.ios', environment: 'Sandbox' }, null, BARE)
    ).toThrow(AppStoreVerificationError);
  });

  it('accepts a Sandbox transaction on a deployment that opted in (rabble.rodeo)', () => {
    expect(() =>
      assertAppStoreAttribution({ bundleId: 'radio.rabble.ios', environment: 'Sandbox' }, null, RODEO)
    ).not.toThrow();
  });

  it('accepts a Sandbox transaction when APPLE_ALLOW_SANDBOX is "true" case-insensitively', () => {
    expect(() =>
      assertAppStoreAttribution(
        { bundleId: 'radio.rabble.ios', environment: 'Sandbox' },
        null,
        { APPLE_BUNDLE_ID: 'radio.rabble.ios', APPLE_ALLOW_SANDBOX: 'TRUE' }
      )
    ).not.toThrow();
  });

  it('rejects a Sandbox transaction when APPLE_ALLOW_SANDBOX is set to anything but "true"', () => {
    for (const value of ['false', '1', 'yes', '']) {
      expect(
        () =>
          assertAppStoreAttribution(
            { bundleId: 'radio.rabble.ios', environment: 'Sandbox' },
            null,
            { APPLE_BUNDLE_ID: 'radio.rabble.ios', APPLE_ALLOW_SANDBOX: value }
          ),
        `APPLE_ALLOW_SANDBOX=${JSON.stringify(value)}`
      ).toThrow(AppStoreVerificationError);
    }
  });

  it('rejects a Sandbox transaction on a non-opted-in deployment (trailing-slash PUBLIC_URL)', () => {
    expect(() =>
      assertAppStoreAttribution(
        { bundleId: 'radio.rabble.ios', environment: 'Sandbox' },
        null,
        { APPLE_BUNDLE_ID: 'radio.rabble.ios', PUBLIC_URL: 'https://rabble.radio/' }
      )
    ).toThrow(AppStoreVerificationError);
  });

  it('rejects a Sandbox transaction on a non-opted-in deployment (www. host variant)', () => {
    expect(() =>
      assertAppStoreAttribution(
        { bundleId: 'radio.rabble.ios', environment: 'Sandbox' },
        null,
        { APPLE_BUNDLE_ID: 'radio.rabble.ios', PUBLIC_URL: 'https://www.rabble.radio' }
      )
    ).toThrow(AppStoreVerificationError);
  });

  it('rejects a Sandbox transaction on rabble.radio with no allowlisted did', () => {
    expect(() =>
      assertAppStoreAttribution({ bundleId: 'radio.rabble.ios', environment: 'Sandbox' }, 'did:plc:someone', PROD)
    ).toThrow(AppStoreVerificationError);
  });

  it('rejects a Sandbox transaction on rabble.radio with no did at all', () => {
    expect(() =>
      assertAppStoreAttribution({ bundleId: 'radio.rabble.ios', environment: 'Sandbox' }, null, PROD)
    ).toThrow(AppStoreVerificationError);
  });

  it('accepts a Sandbox transaction on rabble.radio for an allowlisted App Review did', () => {
    expect(() =>
      assertAppStoreAttribution(
        { bundleId: 'radio.rabble.ios', environment: 'Sandbox' },
        'did:plc:reviewer',
        { ...PROD, APPLE_SANDBOX_REVIEW_DIDS: 'did:plc:other, did:plc:reviewer' }
      )
    ).not.toThrow();
  });
});

// Strip // and /* */ comments from a JSONC document (wrangler.jsonc) without
// touching string contents, so the result can be handed to JSON.parse.
function stripJsonComments(src: string): string {
  let out = '';
  let inString = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];
    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += ch;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inString) {
      out += ch;
      if (ch === '\\') {
        out += next ?? '';
        i++;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
      continue;
    }
    out += ch;
  }
  return out;
}

describe('wrangler.jsonc sandbox opt-in (issue #768)', () => {
  const config = JSON.parse(
    stripJsonComments(readFileSync(join(__dirname, '..', '..', 'wrangler.jsonc'), 'utf8'))
  ) as {
    vars: Record<string, string>;
    env?: { production?: { vars?: Record<string, string> } };
  };

  it('opts the rabble.rodeo (top-level) deployment in to Sandbox', () => {
    expect(config.vars.APPLE_ALLOW_SANDBOX).toBe('true');
  });

  it('does not enable Sandbox on the production (rabble.radio) environment', () => {
    const prodVars = config.env?.production?.vars ?? {};
    // Absent, or set to anything other than "true", keeps production closed.
    expect(prodVars.APPLE_ALLOW_SANDBOX?.trim().toLowerCase()).not.toBe('true');
  });
});

describe('wrangler.jsonc production Sandbox review allowlist (issue #808)', () => {
  const config = JSON.parse(
    stripJsonComments(readFileSync(join(__dirname, '..', '..', 'wrangler.jsonc'), 'utf8'))
  ) as {
    env?: { production?: { vars?: Record<string, string> } };
  };
  // The production (rabble.radio) vars, plus APPLE_BUNDLE_ID — a secret set
  // with `wrangler secret put`, so it is not in wrangler.jsonc, but is what
  // assertAppStoreAttribution needs to accept anything at all.
  const prodVars: Record<string, string> = {
    ...(config.env?.production?.vars ?? {}),
    APPLE_BUNDLE_ID: 'radio.rabble.ios',
  };
  // The three DIDs the production allowlist must let through (issue #808):
  // Apple's App Review account and the owner's two TestFlight accounts.
  const REVIEW_DID = 'did:plc:pyv6nj42ei4z6xm4o3utq7mh';
  const OWNER_DID_A = 'did:plc:p7uix7mresfq4nfzxp3klgfa';
  const OWNER_DID_B = 'did:plc:pu72ebuazc53cwafmuhll5t3';

  it('keeps APPLE_ALLOW_SANDBOX off in production', () => {
    expect(prodVars.APPLE_ALLOW_SANDBOX?.trim().toLowerCase()).not.toBe('true');
  });

  it.each([REVIEW_DID, OWNER_DID_A, OWNER_DID_B])(
    'accepts a Sandbox transaction from %s with the production vars',
    (did) => {
      expect(() =>
        assertAppStoreAttribution({ bundleId: 'radio.rabble.ios', environment: 'Sandbox' }, did, prodVars)
      ).not.toThrow();
    }
  );

  it('still refuses a Sandbox transaction from any other DID', () => {
    expect(() =>
      assertAppStoreAttribution(
        { bundleId: 'radio.rabble.ios', environment: 'Sandbox' },
        'did:plc:not-on-the-allowlist',
        prodVars
      )
    ).toThrow(AppStoreVerificationError);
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
    bundleId: 'radio.rabble.ios',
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
    plan: string;
    lastEventAt: Date | null;
    lastTransactionId: string | null;
    [key: string]: unknown;
  }
  let fakeRow: FakeRow | null = null;

  // Mirrors the optimistic-concurrency write in syncAppStoreSubscription: the
  // update only lands if the row is still exactly as it was when read (the
  // where clause pins lastEventAt and lastTransactionId to the read values).
  function whereMatches(where: { lastEventAt: Date | null; lastTransactionId: string | null }, row: FakeRow): boolean {
    const eventAtMatches =
      where.lastEventAt === null ? row.lastEventAt === null : row.lastEventAt?.getTime() === where.lastEventAt.getTime();
    const txMatches = where.lastTransactionId === null ? row.lastTransactionId === null : row.lastTransactionId === where.lastTransactionId;
    return eventAtMatches && txMatches;
  }

  beforeEach(() => {
    fakeRow = null;
    mockFindFirstSubscription.mockImplementation(() =>
      Promise.resolve(
        fakeRow
          ? {
              lastEventAt: fakeRow.lastEventAt,
              lastTransactionId: fakeRow.lastTransactionId,
              status: fakeRow.status,
            }
          : null
      )
    );
    mockUpdateManySubscription.mockImplementation(
      ({ where, data }: { where: { lastEventAt: Date | null; lastTransactionId: string | null }; data: FakeRow }) => {
        if (!fakeRow || !whereMatches(where, fakeRow)) return Promise.resolve({ count: 0 });
        Object.assign(fakeRow, data);
        return Promise.resolve({ count: 1 });
      }
    );
    mockCreateSubscription.mockImplementation(({ data }: { data: FakeRow }) => {
      if (fakeRow) return Promise.reject(Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }));
      fakeRow = { ...data };
      return Promise.resolve(undefined);
    });
  });

  const input = (overrides: Partial<SyncAppStoreSubscriptionInput> = {}) => ({
    did: 'did:plc:alice',
    originalTransactionId: 'otx_1',
    transactionId: '1000',
    plan: 'plus' as const,
    status: 'active' as const,
    currentPeriodEnd: new Date('2026-02-01T00:00:00Z'),
    cancelAtPeriodEnd: false,
    eventAt: new Date('2026-01-01T00:00:00Z'),
    authoritative: true,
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

  it('a stale terminal event (older than the row) cannot overwrite a newer active row', async () => {
    await syncAppStoreSubscription(input({ status: 'active', eventAt: new Date('2026-01-01T00:00:00Z') }));
    await syncAppStoreSubscription(input({ status: 'expired', eventAt: new Date('2025-12-15T00:00:00Z') }));
    expect(fakeRow?.status).toBe('active');
  });

  it('resubscribe: a later active event revives an expired row with the same originalTransactionId', async () => {
    await syncAppStoreSubscription(input({ status: 'active', eventAt: new Date('2026-01-01T00:00:00Z') }));
    await syncAppStoreSubscription(input({ status: 'expired', eventAt: new Date('2026-02-01T00:00:00Z') }));
    expect(fakeRow?.status).toBe('expired');
    await syncAppStoreSubscription(input({ status: 'active', eventAt: new Date('2026-03-01T00:00:00Z') }));
    expect(fakeRow?.status).toBe('active');
  });

  it('refund then resubscribe: a later event revives a revoked row with the same originalTransactionId', async () => {
    await syncAppStoreSubscription(
      input({ status: 'active', transactionId: '1000', eventAt: new Date('2026-01-01T00:00:00Z') })
    );
    await syncAppStoreSubscription(
      input({ status: 'revoked', transactionId: '1000', eventAt: new Date('2026-01-02T00:00:00Z') })
    );
    expect(fakeRow?.status).toBe('revoked');
    // A resubscribe mints a new, higher transactionId — that strictly-greater id
    // is what revives the revoked row (issue #792).
    await syncAppStoreSubscription(
      input({ status: 'active', transactionId: '2000', eventAt: new Date('2026-02-01T00:00:00Z') })
    );
    expect(fakeRow?.status).toBe('active');
    expect(fakeRow?.lastTransactionId).toBe('2000');
  });

  it('resubscribe: a newer transaction (higher id) revives a revoked row and is recorded as the current one', async () => {
    await syncAppStoreSubscription(
      input({ status: 'active', transactionId: '1000', eventAt: new Date('2026-01-01T00:00:00Z') })
    );
    await syncAppStoreSubscription(
      input({ status: 'revoked', transactionId: '1000', eventAt: new Date('2026-01-02T00:00:00Z') })
    );
    expect(fakeRow?.status).toBe('revoked');
    await syncAppStoreSubscription(
      input({ status: 'active', transactionId: '2000', eventAt: new Date('2026-02-01T00:00:00Z') })
    );
    expect(fakeRow?.status).toBe('active');
    expect(fakeRow?.lastTransactionId).toBe('2000');
  });

  it('re-submitting the revoked transaction itself keeps the row revoked', async () => {
    await syncAppStoreSubscription(
      input({ status: 'active', transactionId: '1000', eventAt: new Date('2026-01-01T00:00:00Z') })
    );
    await syncAppStoreSubscription(
      input({ status: 'revoked', transactionId: '1000', eventAt: new Date('2026-01-02T00:00:00Z') })
    );
    // A replay / re-signed copy of the very transaction that was revoked must
    // not revive the row.
    await syncAppStoreSubscription(
      input({ status: 'revoked', transactionId: '1000', eventAt: new Date('2026-01-03T00:00:00Z') })
    );
    expect(fakeRow?.status).toBe('revoked');
  });

  it('a newer event for the same revoked transaction still lands as revoked', async () => {
    await syncAppStoreSubscription(
      input({ status: 'active', transactionId: '1000', eventAt: new Date('2026-01-01T00:00:00Z') })
    );
    await syncAppStoreSubscription(
      input({ status: 'revoked', transactionId: '1000', eventAt: new Date('2026-01-02T00:00:00Z') })
    );
    await syncAppStoreSubscription(
      input({ status: 'revoked', transactionId: '1000', eventAt: new Date('2026-01-05T00:00:00Z') })
    );
    expect(fakeRow?.status).toBe('revoked');
  });

  it('a refund of an earlier period does not end a later paid one', async () => {
    // Period 1 (tx 1000) is active, then period 2 (tx 2000) is paid and active.
    await syncAppStoreSubscription(
      input({ status: 'active', transactionId: '1000', eventAt: new Date('2026-01-01T00:00:00Z') })
    );
    await syncAppStoreSubscription(
      input({ status: 'active', transactionId: '2000', eventAt: new Date('2026-02-01T00:00:00Z') })
    );
    expect(fakeRow?.status).toBe('active');
    // A refund of the EARLIER period (tx 1000) arrives late, after period 2.
    await syncAppStoreSubscription(
      input({ status: 'revoked', transactionId: '1000', eventAt: new Date('2026-03-01T00:00:00Z') })
    );
    // The later paid period (tx 2000) is untouched.
    expect(fakeRow?.status).toBe('active');
    expect(fakeRow?.lastTransactionId).toBe('2000');
  });

  it('a replay of a superseded (older) transaction cannot clobber a newer one', async () => {
    await syncAppStoreSubscription(
      input({ status: 'active', transactionId: '1000', eventAt: new Date('2026-01-01T00:00:00Z') })
    );
    await syncAppStoreSubscription(
      input({ status: 'revoked', transactionId: '1000', eventAt: new Date('2026-01-02T00:00:00Z') })
    );
    await syncAppStoreSubscription(
      input({ status: 'active', transactionId: '2000', eventAt: new Date('2026-02-01T00:00:00Z') })
    );
    expect(fakeRow?.status).toBe('active');
    // A late/redelivered event for the superseded tx 1000 must not clobber tx 2000.
    await syncAppStoreSubscription(
      input({ status: 'revoked', transactionId: '1000', eventAt: new Date('2026-03-01T00:00:00Z') })
    );
    expect(fakeRow?.status).toBe('active');
    expect(fakeRow?.lastTransactionId).toBe('2000');
  });

  it('a NULL-lastTransactionId revoked row is not revived by a client-submitted (non-authoritative) transaction', async () => {
    // A row revoked before the lastTransactionId column existed: no recorded id.
    fakeRow = {
      status: 'revoked',
      plan: 'plus',
      lastEventAt: new Date('2025-01-01T00:00:00Z'),
      lastTransactionId: null,
    };
    // A freshly re-signed, earlier, non-refunded transaction (later signedDate)
    // must not turn the revoked row active again on its own.
    await syncAppStoreSubscription(
      input({
        status: 'active',
        transactionId: '9999',
        eventAt: new Date('2026-01-01T00:00:00Z'),
        authoritative: false,
      })
    );
    expect(fakeRow?.status).toBe('revoked');
    expect(fakeRow?.lastTransactionId).toBeNull();
  });

  it('a NULL-lastTransactionId revoked row IS revived by an authoritative (App Store Server API) event', async () => {
    fakeRow = {
      status: 'revoked',
      plan: 'plus',
      lastEventAt: new Date('2025-01-01T00:00:00Z'),
      lastTransactionId: null,
    };
    await syncAppStoreSubscription(
      input({
        status: 'active',
        transactionId: '5000',
        eventAt: new Date('2026-01-01T00:00:00Z'),
        authoritative: true,
      })
    );
    expect(fakeRow?.status).toBe('active');
    expect(fakeRow?.lastTransactionId).toBe('5000');
  });

  it('a NULL-lastTransactionId expired row is not made active by a client-submitted (non-authoritative) event for an earlier transaction signed later', async () => {
    // A row written before the lastTransactionId column existed (migration 0034):
    // no recorded id, expired on Pro. The owner re-submits an earlier (superseded)
    // transaction under the same originalTransactionId whose JWS was signed later
    // than the row's last event.
    fakeRow = {
      status: 'expired',
      plan: 'pro',
      lastEventAt: new Date('2025-01-01T00:00:00Z'),
      lastTransactionId: null,
    };
    await syncAppStoreSubscription(
      input({
        status: 'active',
        plan: 'plus',
        transactionId: '9000',
        eventAt: new Date('2026-01-01T00:00:00Z'),
        authoritative: false,
      })
    );
    expect(fakeRow?.status).toBe('expired');
    expect(fakeRow?.plan).toBe('pro');
  });

  it('a NULL-lastTransactionId expired row IS moved by an authoritative (App Store Server API) event', async () => {
    fakeRow = {
      status: 'expired',
      plan: 'pro',
      lastEventAt: new Date('2025-01-01T00:00:00Z'),
      lastTransactionId: null,
    };
    await syncAppStoreSubscription(
      input({
        status: 'active',
        plan: 'plus',
        transactionId: '5000',
        eventAt: new Date('2026-01-01T00:00:00Z'),
        authoritative: true,
      })
    );
    expect(fakeRow?.status).toBe('active');
    expect(fakeRow?.plan).toBe('plus');
    expect(fakeRow?.lastTransactionId).toBe('5000');
  });

  it('a NULL-lastTransactionId row cannot be primed then escalated by two client-submitted (non-authoritative) events', async () => {
    // A row written before the lastTransactionId column existed: no recorded id.
    // This pins the two-step bypass #800 must close: a client must not be able
    // to (1) plant an id with a non-entitling event and then (2) escalate to an
    // entitling status on a later, higher-id event.
    fakeRow = {
      status: 'expired',
      plan: 'pro',
      lastEventAt: new Date('2025-01-01T00:00:00Z'),
      lastTransactionId: null,
    };
    // Step 1: a non-authoritative, non-entitling event with an old id.
    await syncAppStoreSubscription(
      input({
        status: 'expired',
        plan: 'pro',
        transactionId: '1000',
        eventAt: new Date('2026-01-01T00:00:00Z'),
        authoritative: false,
      })
    );
    // The client must not have been able to establish the ordering baseline.
    expect(fakeRow?.lastTransactionId).toBeNull();
    // Step 2: a non-authoritative, entitling event with a newer id. With no
    // baseline planted by step 1, this must still be dropped, not applied.
    await syncAppStoreSubscription(
      input({
        status: 'active',
        plan: 'plus',
        transactionId: '2000',
        eventAt: new Date('2026-02-01T00:00:00Z'),
        authoritative: false,
      })
    );
    // The row stays non-entitling and still has no recorded id.
    expect(fakeRow?.status).toBe('expired');
    expect(fakeRow?.lastTransactionId).toBeNull();
  });

  it('an equal-id non-revoked event does not leave a revoked row', async () => {
    await syncAppStoreSubscription(
      input({ status: 'active', transactionId: '1000', eventAt: new Date('2026-01-01T00:00:00Z') })
    );
    await syncAppStoreSubscription(
      input({ status: 'revoked', transactionId: '1000', eventAt: new Date('2026-01-02T00:00:00Z') })
    );
    expect(fakeRow?.status).toBe('revoked');
    // An ACTIVE event for the very transaction that revoked the row (equal id)
    // must not revive it — only a strictly greater id may leave `revoked`.
    await syncAppStoreSubscription(
      input({ status: 'active', transactionId: '1000', eventAt: new Date('2026-01-03T00:00:00Z') })
    );
    expect(fakeRow?.status).toBe('revoked');
  });

  it('retry exhaustion rejects (throws) so the caller can surface a 5xx', async () => {
    fakeRow = {
      status: 'active',
      plan: 'plus',
      lastEventAt: new Date('2026-01-01T00:00:00Z'),
      lastTransactionId: '1000',
    };
    // Every optimistic write loses the race to a concurrent writer.
    mockUpdateManySubscription.mockImplementation(() => Promise.resolve({ count: 0 }));
    await expect(
      syncAppStoreSubscription(input({ transactionId: '2000', eventAt: new Date('2026-02-01T00:00:00Z') }))
    ).rejects.toThrow(/gave_up_after_retries/);
  });

  it('a non-numeric transactionId is refused before any read or write', async () => {
    await expect(syncAppStoreSubscription(input({ transactionId: 'not-a-number' }))).rejects.toThrow(
      /decimal string/
    );
    expect(mockFindFirstSubscription).not.toHaveBeenCalled();
    expect(mockCreateSubscription).not.toHaveBeenCalled();
    expect(mockUpdateManySubscription).not.toHaveBeenCalled();
  });
});
