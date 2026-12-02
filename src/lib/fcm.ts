// src/lib/fcm.ts
//
// Firebase Cloud Messaging (HTTP v1) transport for the push fan-out
// (src/lib/push.ts), reaching the Android and iOS apps that have no browser
// PushSubscription. A service-account JWT-bearer assertion (RS256, via
// jose — scripts/lib/google-play.mjs does the same mint for the Play
// Developer API) is traded for an OAuth access token, cached per isolate
// until it expires. The project id comes from the service account JSON
// itself, so there is no separate FIREBASE_PROJECT_ID var. Inert — and
// logging once at debug — without the FIREBASE_SERVICE_ACCOUNT_JSON
// secret, like VAPID without its keys.

import { SignJWT, importPKCS8 } from 'jose';
import { logger } from '@/lib/logger';
import type { PushPayload } from '@/lib/push';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

export type DevicePlatform = 'android' | 'ios';

export interface DeviceTarget {
  token: string;
  platform: DevicePlatform;
}

/** `sent`: FCM accepted it. `unregistered`: the token is dead, forget it. `failed`: a transient error, or not configured. */
export type FcmOutcome = 'sent' | 'unregistered' | 'failed';

interface ServiceAccount {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

let loggedUnconfigured = false;

function serviceAccount(env: Record<string, string | undefined>): ServiceAccount | null {
  const raw = env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) {
    if (!loggedUnconfigured) {
      logger.debug('fcm.not_configured');
      loggedUnconfigured = true;
    }
    return null;
  }
  let parsed: { project_id?: unknown; client_email?: unknown; private_key?: unknown };
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    typeof parsed.project_id !== 'string' ||
    typeof parsed.client_email !== 'string' ||
    typeof parsed.private_key !== 'string'
  ) {
    return null;
  }
  return { projectId: parsed.project_id, clientEmail: parsed.client_email, privateKey: parsed.private_key };
}

/** Whether FIREBASE_SERVICE_ACCOUNT_JSON is set and parses; callers use this to skip FCM, not count it as a delivery failure. */
export function fcmConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return serviceAccount(env) !== null;
}

let cachedToken: { accessToken: string; expiresAt: number; privateKey: string } | null = null;

async function mintAccessToken(account: ServiceAccount, fetchImpl: typeof fetch): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.privateKey === account.privateKey && cachedToken.expiresAt > now + 60) {
    return cachedToken.accessToken;
  }
  const key = await importPKCS8(account.privateKey, 'RS256');
  const assertion = await new SignJWT({ scope: SCOPE })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(account.clientEmail)
    .setSubject(account.clientEmail)
    .setAudience(TOKEN_URL)
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(key);
  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`FCM token request failed: HTTP ${res.status} ${text.slice(0, 300)}`);
  const body = JSON.parse(text) as { access_token?: string; expires_in?: number };
  if (!body.access_token) throw new Error('FCM token request returned no access_token.');
  cachedToken = {
    accessToken: body.access_token,
    expiresAt: now + (body.expires_in ?? 3600),
    privateKey: account.privateKey,
  };
  return cachedToken.accessToken;
}

// A bare HTTP 404 isn't proof the token is dead: a misconfigured
// FIREBASE_SERVICE_ACCOUNT_JSON project id 404s on every send through this
// endpoint too, and that response carries no FcmError. Only the structured
// `error.details[].errorCode` the v1 API documents for a dead token (see
// https://firebase.google.com/docs/reference/fcm/rest/v1/ErrorCode) is
// trusted, so a bad secret degrades like any other rejection instead of
// wiping every DeviceToken row on the next push fan-out.
function isUnregistered(body: unknown): boolean {
  const details = (body as { error?: { details?: Array<{ errorCode?: string }> } } | undefined)?.error?.details;
  return Array.isArray(details) && details.some((d) => d.errorCode === 'UNREGISTERED');
}

/** Send one FCM HTTP v1 message. `failed` without a request when FIREBASE_SERVICE_ACCOUNT_JSON is unset. */
export async function sendFcmMessage(
  target: DeviceTarget,
  payload: PushPayload,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<FcmOutcome> {
  const account = serviceAccount(env);
  if (!account) return 'failed';
  const tag = payload.tag?.slice(0, 32);
  try {
    const accessToken = await mintAccessToken(account, fetchImpl);
    const res = await fetchImpl(
      `https://fcm.googleapis.com/v1/projects/${account.projectId}/messages:send`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          message: {
            token: target.token,
            notification: { title: payload.title, body: payload.body },
            data: {
              url: payload.url,
              ...(payload.showId ? { showId: payload.showId } : {}),
              ...(tag ? { tag } : {}),
            },
            android: {
              notification: { channel_id: 'reminders' },
              ...(tag ? { collapse_key: tag } : {}),
            },
            apns: {
              ...(tag ? { headers: { 'apns-collapse-id': tag } } : {}),
              payload: { aps: { sound: 'default', ...(tag ? { 'thread-id': tag } : {}) } },
            },
          },
        }),
      }
    );
    const text = await res.text();
    if (res.ok) return 'sent';
    const body = text ? (JSON.parse(text) as unknown) : undefined;
    if (isUnregistered(body)) return 'unregistered';
    logger.warn('fcm.rejected', { status: res.status });
    return 'failed';
  } catch (err) {
    logger.warn('fcm.send_failed', { error: err instanceof Error ? err.message : String(err) });
    return 'failed';
  }
}
