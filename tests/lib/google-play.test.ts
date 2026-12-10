// tests/lib/google-play.test.ts
//
// The Android Publisher API client (src/lib/google-play.ts, issue #484):
// configuration gates, the token mint (the same jose assertion src/lib/fcm.ts
// and scripts/lib/google-play.mjs use), subscriptionsv2.get, and acknowledge.

import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { stripJsonComments } from '../helpers/jsonc';
import {
  playConfigured,
  playSubscriptionsEnabled,
  productIdForPlan,
  planForProductId,
  getSubscriptionV2,
  acknowledgeSubscription,
  GooglePlayConfigError,
} from '@/lib/google-play';

vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const serviceAccountJson = JSON.stringify({
  client_email: 'play@rabble-radio.iam.gserviceaccount.com',
  private_key: privateKey,
});
const ENV = {
  GOOGLE_PLAY_BILLING_SERVICE_ACCOUNT_JSON: serviceAccountJson,
  GOOGLE_PLAY_PACKAGE_NAME: 'radio.rabble.android',
  GOOGLE_PLAY_PRODUCT_PLUS: 'plus',
  GOOGLE_PLAY_PRODUCT_PRO: 'pro',
};

function fetchStub(apiResponse: () => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }));
    }
    return apiResponse();
  });
  return { fetchImpl, calls };
}

describe('playConfigured / playSubscriptionsEnabled', () => {
  it('is false until the service account and package name are set', () => {
    expect(playConfigured({})).toBe(false);
    expect(playConfigured({ GOOGLE_PLAY_BILLING_SERVICE_ACCOUNT_JSON: serviceAccountJson })).toBe(false);
    expect(playConfigured({ GOOGLE_PLAY_BILLING_SERVICE_ACCOUNT_JSON: '{not json' })).toBe(false);
    expect(playConfigured(ENV)).toBe(true);
  });

  it('additionally needs both product ids', () => {
    expect(playSubscriptionsEnabled({ GOOGLE_PLAY_BILLING_SERVICE_ACCOUNT_JSON: serviceAccountJson, GOOGLE_PLAY_PACKAGE_NAME: 'radio.rabble.android' })).toBe(
      false
    );
    expect(playSubscriptionsEnabled(ENV)).toBe(true);
  });
});

describe('productIdForPlan / planForProductId', () => {
  it('round-trips plan <-> product id and is null for an unknown one', () => {
    expect(productIdForPlan('plus', ENV)).toBe('plus');
    expect(productIdForPlan('pro', ENV)).toBe('pro');
    expect(productIdForPlan('free', ENV)).toBeNull();
    expect(planForProductId('plus', ENV)).toBe('plus');
    expect(planForProductId('unknown_product', ENV)).toBeNull();
  });
});

describe('getSubscriptionV2', () => {
  it('throws GooglePlayConfigError when unconfigured', async () => {
    await expect(getSubscriptionV2('tok', {})).rejects.toThrow(GooglePlayConfigError);
  });

  it('mints a token and fetches subscriptionsv2, never leaking the key', async () => {
    const { fetchImpl, calls } = fetchStub(
      () =>
        new Response(
          JSON.stringify({
            subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE',
            lineItems: [{ productId: 'plus', expiryTime: '2027-01-04T12:00:00Z' }],
            acknowledgementState: 'ACKNOWLEDGEMENT_STATE_PENDING',
          }),
          { status: 200 }
        )
    );
    const result = await getSubscriptionV2('purchase-token-1', ENV, fetchImpl as unknown as typeof fetch);
    expect(result.subscriptionState).toBe('SUBSCRIPTION_STATE_ACTIVE');
    expect(result.lineItems[0].productId).toBe('plus');
    const apiCall = calls.find((c) => c.url.includes('subscriptionsv2'))!;
    expect(apiCall.url).toBe(
      'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/radio.rabble.android/purchases/subscriptionsv2/tokens/purchase-token-1'
    );
    expect((apiCall.init.headers as Record<string, string>).authorization).toBe('Bearer tok');

    const keySnippet = privateKey.split('\n')[1];
    expect(JSON.stringify(calls)).not.toContain(keySnippet);
  });

  it('throws on a non-2xx response', async () => {
    const { fetchImpl } = fetchStub(() => new Response('not found', { status: 404 }));
    await expect(getSubscriptionV2('bad-token', ENV, fetchImpl as unknown as typeof fetch)).rejects.toThrow(/HTTP 404/);
  });
});

describe('acknowledgeSubscription', () => {
  it('throws GooglePlayConfigError when unconfigured', async () => {
    await expect(acknowledgeSubscription('tok', 'plus', {})).rejects.toThrow(GooglePlayConfigError);
  });

  it('posts to the acknowledge endpoint', async () => {
    const { fetchImpl, calls } = fetchStub(() => new Response('{}', { status: 200 }));
    await acknowledgeSubscription('purchase-token-1', 'plus', ENV, fetchImpl as unknown as typeof fetch);
    const apiCall = calls.find((c) => c.url.includes(':acknowledge'))!;
    expect(apiCall.url).toBe(
      'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/radio.rabble.android/purchases/subscriptions/plus/tokens/purchase-token-1:acknowledge'
    );
    expect(apiCall.init.method).toBe('POST');
  });

  it('swallows a failed acknowledge (e.g. already acknowledged) rather than throwing', async () => {
    const { fetchImpl } = fetchStub(() => new Response('already acknowledged', { status: 400 }));
    await expect(acknowledgeSubscription('purchase-token-1', 'plus', ENV, fetchImpl as unknown as typeof fetch)).resolves.toBeUndefined();
  });
});

describe('wrangler.jsonc Play test-purchase opt-in (issue #880)', () => {
  const config = JSON.parse(
    stripJsonComments(readFileSync(join(__dirname, '..', '..', 'wrangler.jsonc'), 'utf8'))
  ) as {
    vars: Record<string, string>;
    env?: { production?: { vars?: Record<string, string> } };
  };

  it('opts the rabble.rodeo (top-level) deployment in to test purchases', () => {
    expect(config.vars.GOOGLE_PLAY_ALLOW_TEST_PURCHASES).toBe('true');
  });

  it('does not accept test purchases on the production (rabble.radio) environment', () => {
    const prodVars = config.env?.production?.vars ?? {};
    // Absent, or set to anything other than "true", keeps production closed.
    expect(prodVars.GOOGLE_PLAY_ALLOW_TEST_PURCHASES?.trim().toLowerCase()).not.toBe('true');
  });
});
