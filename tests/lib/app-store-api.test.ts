// tests/lib/app-store-api.test.ts
//
// src/lib/app-store-api.ts calls Apple's App Store Server API with a
// JWT it signs itself (ES256, a real locally-generated test key —
// never Apple's). `fetch` is mocked so this exercises our own request
// shaping and token signing, not a real network call.

import * as jose from 'jose';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getAllSubscriptionStatuses,
  appStoreServerApiEnabled,
  AppStoreApiConfigError,
  AppStoreApiError,
} from '@/lib/app-store-api';

// A real ES256 keypair generated once and reused across tests (signing
// still goes through the real jose.importPKCS8/SignJWT code path in
// src/lib/app-store-api.ts, just never against Apple's actual key).
let testPrivateKeyPemCache: string | null = null;
async function testPrivateKeyPem(): Promise<string> {
  if (!testPrivateKeyPemCache) {
    const { privateKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    testPrivateKeyPemCache = await jose.exportPKCS8(privateKey);
  }
  return testPrivateKeyPemCache;
}

const mockFetch = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', mockFetch);
});

describe('appStoreServerApiEnabled', () => {
  it('is false until every secret is configured', () => {
    expect(appStoreServerApiEnabled({})).toBe(false);
    expect(appStoreServerApiEnabled({ APPLE_IAP_KEY_ID: 'kid' })).toBe(false);
    expect(
      appStoreServerApiEnabled({
        APPLE_IAP_KEY_ID: 'kid',
        APPLE_IAP_ISSUER_ID: 'iss',
        APPLE_IAP_PRIVATE_KEY: 'pk',
        APPLE_BUNDLE_ID: 'radio.rabble.ios',
      })
    ).toBe(true);
  });
});

describe('getAllSubscriptionStatuses', () => {
  it('throws AppStoreApiConfigError when not configured', async () => {
    await expect(getAllSubscriptionStatuses('tx_1', 'Production', {})).rejects.toThrow(AppStoreApiConfigError);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('signs a JWT and calls the production host for a Production transaction', async () => {
    const privateKeyPem = await testPrivateKeyPem();
    const env = {
      APPLE_IAP_KEY_ID: 'kid_1',
      APPLE_IAP_ISSUER_ID: 'issuer_1',
      APPLE_IAP_PRIVATE_KEY: privateKeyPem,
      APPLE_BUNDLE_ID: 'radio.rabble.ios',
    };
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ data: [{ subscriptionGroupIdentifier: 'g1', lastTransactions: [] }] }),
    });

    const result = await getAllSubscriptionStatuses('tx_1', 'Production', env);
    expect(result).toEqual([{ subscriptionGroupIdentifier: 'g1', lastTransactions: [] }]);

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(url).toBe('https://api.storekit.itunes.apple.com/inApps/v1/subscriptions/tx_1');
    const authHeader = init.headers.Authorization;
    expect(authHeader).toMatch(/^Bearer /);

    const token = authHeader.replace('Bearer ', '');
    const header = jose.decodeProtectedHeader(token);
    expect(header).toEqual(expect.objectContaining({ alg: 'ES256', kid: 'kid_1', typ: 'JWT' }));
    const payload = jose.decodeJwt(token);
    expect(payload).toEqual(
      expect.objectContaining({ iss: 'issuer_1', bid: 'radio.rabble.ios', aud: 'appstoreconnect-v1' })
    );
  });

  it('calls the sandbox host for a Sandbox transaction', async () => {
    const privateKeyPem = await testPrivateKeyPem();
    const env = {
      APPLE_IAP_KEY_ID: 'kid_1',
      APPLE_IAP_ISSUER_ID: 'issuer_1',
      APPLE_IAP_PRIVATE_KEY: privateKeyPem,
      APPLE_BUNDLE_ID: 'radio.rabble.ios',
    };
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ data: [] }) });
    await getAllSubscriptionStatuses('tx_1', 'Sandbox', env);
    const [url] = mockFetch.mock.calls[0] as [string];
    expect(url).toBe('https://api.storekit-sandbox.itunes.apple.com/inApps/v1/subscriptions/tx_1');
  });

  it('throws AppStoreApiError with the response status on a non-2xx response', async () => {
    const privateKeyPem = await testPrivateKeyPem();
    const env = {
      APPLE_IAP_KEY_ID: 'kid_1',
      APPLE_IAP_ISSUER_ID: 'issuer_1',
      APPLE_IAP_PRIVATE_KEY: privateKeyPem,
      APPLE_BUNDLE_ID: 'radio.rabble.ios',
    };
    mockFetch.mockResolvedValue({ ok: false, status: 404 });
    const err = await getAllSubscriptionStatuses('tx_1', 'Production', env).catch((e) => e);
    expect(err).toBeInstanceOf(AppStoreApiError);
    expect((err as InstanceType<typeof AppStoreApiError>).status).toBe(404);
  });
});
