// tests/lib/fcm.test.ts
//
// sendFcmMessage() against a stubbed fetch: the v1 request shape (channel_id
// "reminders", not the brief's "show_reminders" — Reminders.kt never creates
// that channel), the token mint (same jose assertion scripts/lib/google-play.mjs
// uses, never leaking the key), and the unregistered/failure/unconfigured outcomes.

import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { fcmConfigured, sendFcmMessage } from '@/lib/fcm';

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const serviceAccountJson = JSON.stringify({
  project_id: 'rabble-radio',
  client_email: 'fcm@rabble-radio.iam.gserviceaccount.com',
  private_key: privateKey,
});
const ENV = { FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson };
const PAYLOAD = { title: 'T', body: 'B', url: 'https://rabble.rodeo/show/sp1', showId: 'sp1', tag: 'rabble-sp1' };
const TARGET = { token: 'device-token-1', platform: 'android' as const };

function fetchStub(sendResponse: () => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }));
    }
    if (url === 'https://fcm.googleapis.com/v1/projects/rabble-radio/messages:send') {
      return sendResponse();
    }
    throw new Error(`unexpected call: ${url}`);
  });
  return { fetchImpl, calls };
}

describe('fcmConfigured', () => {
  it('is false without FIREBASE_SERVICE_ACCOUNT_JSON or with a malformed one', () => {
    expect(fcmConfigured({})).toBe(false);
    expect(fcmConfigured({ FIREBASE_SERVICE_ACCOUNT_JSON: '{not json' })).toBe(false);
    expect(fcmConfigured({ FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ project_id: 'x' }) })).toBe(false);
    expect(fcmConfigured(ENV)).toBe(true);
  });
});

describe('sendFcmMessage', () => {
  it('is inert without configuration — no request, outcome failed', async () => {
    const fetchImpl = vi.fn();
    expect(await sendFcmMessage(TARGET, PAYLOAD, {}, fetchImpl as unknown as typeof fetch)).toBe('failed');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('mints a token, sends the v1 request shape and never leaks the key', async () => {
    const { fetchImpl, calls } = fetchStub(() => new Response(JSON.stringify({ name: 'projects/rabble-radio/messages/1' }), { status: 200 }));
    const outcome = await sendFcmMessage(TARGET, PAYLOAD, ENV, fetchImpl as unknown as typeof fetch);
    expect(outcome).toBe('sent');
    expect(calls).toHaveLength(2);

    const sendCall = calls[1];
    expect((sendCall.init.headers as Record<string, string>).authorization).toBe('Bearer tok');
    const body = JSON.parse(sendCall.init.body as string);
    expect(body.message).toEqual({
      token: 'device-token-1',
      notification: { title: 'T', body: 'B' },
      data: { url: 'https://rabble.rodeo/show/sp1', showId: 'sp1', tag: 'rabble-sp1' },
      android: { notification: { channel_id: 'reminders' }, collapse_key: 'rabble-sp1' },
      apns: {
        headers: { 'apns-collapse-id': 'rabble-sp1' },
        payload: { aps: { sound: 'default', 'thread-id': 'rabble-sp1' } },
      },
    });

    const keySnippet = privateKey.split('\n')[1];
    const transcript = JSON.stringify(calls);
    expect(transcript).not.toContain(keySnippet);
  });

  it('reuses the cached access token across calls until it expires', async () => {
    // A fresh module (and so a fresh in-isolate token cache) and its own key
    // pair, so an earlier test's cached token can't make this pass by accident.
    vi.resetModules();
    const { sendFcmMessage: freshSend } = await import('@/lib/fcm');
    const { privateKey: freshKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const freshEnv = {
      FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
        project_id: 'rabble-radio',
        client_email: 'fcm@rabble-radio.iam.gserviceaccount.com',
        private_key: freshKey,
      }),
    };
    const { fetchImpl, calls } = fetchStub(() => new Response(JSON.stringify({ name: 'x' }), { status: 200 }));
    await freshSend(TARGET, PAYLOAD, freshEnv, fetchImpl as unknown as typeof fetch);
    await freshSend(TARGET, PAYLOAD, freshEnv, fetchImpl as unknown as typeof fetch);
    expect(calls.filter((c) => c.url === 'https://oauth2.googleapis.com/token')).toHaveLength(1);
  });

  it('reports the structured UNREGISTERED error as unregistered, at whatever status it comes with', async () => {
    const { fetchImpl: fetch404 } = fetchStub(
      () =>
        new Response(
          JSON.stringify({ error: { code: 404, details: [{ errorCode: 'UNREGISTERED' }] } }),
          { status: 404 }
        )
    );
    expect(await sendFcmMessage(TARGET, PAYLOAD, ENV, fetch404 as unknown as typeof fetch)).toBe('unregistered');

    const { fetchImpl: fetchErrCode } = fetchStub(
      () =>
        new Response(
          JSON.stringify({ error: { code: 400, details: [{ errorCode: 'UNREGISTERED' }] } }),
          { status: 400 }
        )
    );
    expect(await sendFcmMessage(TARGET, PAYLOAD, ENV, fetchErrCode as unknown as typeof fetch)).toBe('unregistered');
  });

  it('reports a bare 404 with no FcmError details as failed, not unregistered (a misconfigured project id 404s too)', async () => {
    const { fetchImpl } = fetchStub(() => new Response('{}', { status: 404 }));
    expect(await sendFcmMessage(TARGET, PAYLOAD, ENV, fetchImpl as unknown as typeof fetch)).toBe('failed');
  });

  it('reports any other rejection as failed', async () => {
    const { fetchImpl } = fetchStub(() => new Response(JSON.stringify({ error: { code: 500 } }), { status: 500 }));
    expect(await sendFcmMessage(TARGET, PAYLOAD, ENV, fetchImpl as unknown as typeof fetch)).toBe('failed');
  });

  it('never throws — a network error is also failed', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('network down');
    });
    expect(await sendFcmMessage(TARGET, PAYLOAD, ENV, fetchImpl as unknown as typeof fetch)).toBe('failed');
  });
});
