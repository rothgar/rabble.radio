// src/lib/google-play.ts
//
// Android Publisher API (v3) client for Google Play subscriptions (issue
// #484): verify a purchase token (`purchases.subscriptionsv2.get`) and
// acknowledge one (`purchases.subscriptions.acknowledge`). A service-account
// JWT-bearer assertion (RS256, via jose) is traded for an OAuth access
// token, cached per isolate until it expires — the same mint src/lib/fcm.ts
// uses for FCM and scripts/lib/google-play.mjs uses (node-side) for
// uploading a build; this is the Workers-side twin for the two
// subscriptionsv2 calls, not a general client.
//
// Configuration (env vars, owner setup — see docs/DEPLOY.md):
//   GOOGLE_PLAY_BILLING_SERVICE_ACCOUNT_JSON  The service account key file's
//     contents — a different service account from CI's
//     GOOGLE_PLAY_SERVICE_ACCOUNT_JSON (the Play Console upload secret,
//     "Release" permission only): this one needs "View financial data,
//     orders, and cancellation survey responses" so it can read and
//     acknowledge subscription purchases.
//   GOOGLE_PLAY_PACKAGE_NAME   The app's applicationId (radio.rabble.android),
//     same value as CI's variable of the same name.
//   GOOGLE_PLAY_PRODUCT_PLUS/_PRO   The subscription product ids Plus/Pro
//     were created under in Play Console.
//   GOOGLE_PLAY_ALLOW_TEST_PURCHASES  Set to "true" on a deployment to accept
//     a licence tester's $0 test purchase (Play's `testPurchase`). Set on
//     rabble.rodeo only; deliberately off in production so a test purchase
//     can never grant a real plan on rabble.radio (issue #880). Mirrors
//     APPLE_ALLOW_SANDBOX (src/lib/app-store.ts).
// Play subscriptions are off (getSubscriptionV2/acknowledgeSubscription throw
// GooglePlayConfigError) until the service account and package name are both set.

import { SignJWT, importPKCS8 } from 'jose';
import { logger } from '@/lib/logger';
import { readEnv } from '@/lib/payments';
import type { Plan } from '@/lib/plans';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://androidpublisher.googleapis.com/androidpublisher/v3';
const SCOPE = 'https://www.googleapis.com/auth/androidpublisher';

export class GooglePlayConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GooglePlayConfigError';
  }
}

/**
 * A non-2xx response from the Android Publisher API. Carries the HTTP status so
 * callers can tell a token Google rejected (a 4xx — the token is junk) from a
 * Google-side failure (a 5xx). Network and token-mint failures are plain
 * Errors and never reach this class.
 */
export class GooglePlayApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'GooglePlayApiError';
    this.status = status;
  }
}

interface ServiceAccount {
  clientEmail: string;
  privateKey: string;
}

function serviceAccount(env: Record<string, string | undefined>): ServiceAccount | null {
  const raw = readEnv('GOOGLE_PLAY_BILLING_SERVICE_ACCOUNT_JSON', env);
  if (!raw) return null;
  let parsed: { client_email?: unknown; private_key?: unknown };
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed.client_email !== 'string' || typeof parsed.private_key !== 'string') return null;
  return { clientEmail: parsed.client_email, privateKey: parsed.private_key };
}

export function packageName(env: Record<string, string | undefined> = process.env): string | null {
  return readEnv('GOOGLE_PLAY_PACKAGE_NAME', env) ?? null;
}

/** Whether the service account and package name are both configured. */
export function playConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return serviceAccount(env) !== null && Boolean(packageName(env));
}

function productEnvVar(plan: Plan): string | null {
  if (plan === 'plus') return 'GOOGLE_PLAY_PRODUCT_PLUS';
  if (plan === 'pro') return 'GOOGLE_PLAY_PRODUCT_PRO';
  return null;
}

export function productIdForPlan(plan: Plan, env: Record<string, string | undefined> = process.env): string | null {
  const envVar = productEnvVar(plan);
  if (!envVar) return null;
  return readEnv(envVar, env) ?? null;
}

export function planForProductId(productId: string, env: Record<string, string | undefined> = process.env): Plan | null {
  if (productId === productIdForPlan('plus', env)) return 'plus';
  if (productId === productIdForPlan('pro', env)) return 'pro';
  return null;
}

/** Whether both Play products are configured; the app's Plans screen hides Play purchasing until then. */
export function playSubscriptionsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return playConfigured(env) && Boolean(productIdForPlan('plus', env)) && Boolean(productIdForPlan('pro', env));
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
  if (!res.ok) throw new Error(`Play token request failed: HTTP ${res.status} ${text.slice(0, 300)}`);
  const body = JSON.parse(text) as { access_token?: string; expires_in?: number };
  if (!body.access_token) throw new Error('Play token request returned no access_token.');
  cachedToken = { accessToken: body.access_token, expiresAt: now + (body.expires_in ?? 3600), privateKey: account.privateKey };
  return cachedToken.accessToken;
}

async function call(fetchImpl: typeof fetch, token: string, method: string, path: string): Promise<unknown> {
  const res = await fetchImpl(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}` },
  });
  const text = await res.text();
  if (!res.ok) throw new GooglePlayApiError(`Play API ${method} ${path} failed: HTTP ${res.status} ${text.slice(0, 300)}`, res.status);
  return text ? JSON.parse(text) : {};
}

/** One line item on a subscription purchase: the product bought and when it grants through. */
export interface PlaySubscriptionLineItem {
  productId: string;
  expiryTime?: string;
  autoRenewingPlan?: { autoRenewEnabled?: boolean };
}

/** The shape this reads out of `purchases.subscriptionsv2.get`'s response — only the fields syncPlaySubscription needs. */
export interface PlaySubscriptionV2 {
  subscriptionState: string;
  lineItems: PlaySubscriptionLineItem[];
  acknowledgementState?: 'ACKNOWLEDGEMENT_STATE_PENDING' | 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED' | string;
  linkedPurchaseToken?: string;
  externalAccountIdentifiers?: { obfuscatedExternalAccountId?: string };
  latestOrderId?: string;
  /** Present (as an empty object) iff this is a licence-tester $0 test
   * purchase; absent for a real purchase. The Play API models this as the
   * presence of an empty TestPurchase object, so only its presence is
   * meaningful, never its contents. Only honoured where the deployment has
   * opted in (testPurchasesAllowed); see issue #880. */
  testPurchase?: object;
}

/** Whether this deployment opts in to accepting a licence tester's $0 test
 * purchase, by setting GOOGLE_PLAY_ALLOW_TEST_PURCHASES to "true"
 * (case-insensitive). Mirrors APPLE_ALLOW_SANDBOX (src/lib/app-store.ts):
 * set on the rabble.rodeo development deployment only, deliberately off in
 * production, so a licence tester's test purchase can never grant a real plan
 * on rabble.radio (issue #880). Fails closed — unset, empty, or any value
 * other than "true" means test purchases are refused. */
export function testPurchasesAllowed(env: Record<string, string | undefined> = process.env): boolean {
  return readEnv('GOOGLE_PLAY_ALLOW_TEST_PURCHASES', env)?.toLowerCase() === 'true';
}

/** Verify a purchase token with the Android Publisher API; throws GooglePlayConfigError until the service account and package name are set. */
export async function getSubscriptionV2(
  purchaseToken: string,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<PlaySubscriptionV2> {
  const account = serviceAccount(env);
  const pkg = packageName(env);
  if (!account || !pkg) {
    throw new GooglePlayConfigError('Google Play is not configured.');
  }
  const token = await mintAccessToken(account, fetchImpl);
  const encoded = encodeURIComponent(purchaseToken);
  const body = await call(
    fetchImpl,
    token,
    'GET',
    `/applications/${pkg}/purchases/subscriptionsv2/tokens/${encoded}`
  );
  return body as PlaySubscriptionV2;
}

/** Acknowledge a purchase — required within three days or Play auto-refunds it. Call only after the server has verified and synced it. */
export async function acknowledgeSubscription(
  purchaseToken: string,
  productId: string,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  const account = serviceAccount(env);
  const pkg = packageName(env);
  if (!account || !pkg) {
    throw new GooglePlayConfigError('Google Play is not configured.');
  }
  const token = await mintAccessToken(account, fetchImpl);
  const encoded = encodeURIComponent(purchaseToken);
  try {
    await call(
      fetchImpl,
      token,
      'POST',
      `/applications/${pkg}/purchases/subscriptions/${encodeURIComponent(productId)}/tokens/${encoded}:acknowledge`
    );
  } catch (err) {
    // Already acknowledged (a retried verify call, or the RTDN path racing
    // the app's own verify call) 400s; nothing to do.
    logger.warn('google_play.acknowledge_failed', { error: err instanceof Error ? err.message : String(err) });
  }
}
