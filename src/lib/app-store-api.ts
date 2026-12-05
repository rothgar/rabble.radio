// src/lib/app-store-api.ts
//
// Apple's App Store Server API (issue #483): authoritative subscription
// status lookups. A client-submitted StoreKit 2 transaction JWS
// (src/app/api/subscriptions/app-store/verify) carries no renewal info at
// all (auto-renew status, billing retry, grace period), so this is called
// on every verify to get that — the same "re-fetch live state rather than
// trust a payload alone" discipline src/lib/subscriptions.ts#syncSubscription
// applies to same-second Stripe ties (issue #563), just load-bearing here
// instead of a rare tie-break.
//
// JWT-signed per Apple's spec (ES256, an App Store Connect in-app purchase
// key) rather than a shared secret; built on fetch like src/lib/payments.ts,
// since Workers has no node:crypto either — jose's ES256 signing is
// WebCrypto-based, so this needs no SubtleCryptoProvider workaround the way
// the Stripe SDK does.
//
// Configuration (env vars, owner setup — see docs/DEPLOY.md):
//   APPLE_IAP_KEY_ID        The in-app purchase key's key id (App Store
//                           Connect, Users and Access > Integrations >
//                           In-App Purchase).
//   APPLE_IAP_ISSUER_ID     The team's issuer id, same page.
//   APPLE_IAP_PRIVATE_KEY   The key's .p8 file contents (PKCS8 PEM, ES256).
//   APPLE_BUNDLE_ID         The iOS app's bundle id.
// Until all four are set, getAllSubscriptionStatuses throws
// AppStoreApiConfigError; src/lib/app-store.ts's verify route falls back to
// the client's own transaction JWS alone (src/lib/app-store.ts#deriveAppStoreStatus
// documents what that loses).

import * as jose from 'jose';
import { readEnv } from '@/lib/payments';

export class AppStoreApiConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AppStoreApiConfigError';
  }
}

export class AppStoreApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'AppStoreApiError';
    this.status = status;
  }
}

const PRODUCTION_BASE_URL = 'https://api.storekit.itunes.apple.com';
const SANDBOX_BASE_URL = 'https://api.storekit-sandbox.itunes.apple.com';

/** Whether every App Store Server API secret is configured. */
export function appStoreServerApiEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (
    Boolean(readEnv('APPLE_IAP_KEY_ID', env)) &&
    Boolean(readEnv('APPLE_IAP_ISSUER_ID', env)) &&
    Boolean(readEnv('APPLE_IAP_PRIVATE_KEY', env)) &&
    Boolean(readEnv('APPLE_BUNDLE_ID', env))
  );
}

/** A short-lived (5 minute) JWT authenticating calls to the App Store
 * Server API, signed with the owner's in-app purchase key (ES256). */
async function signedApiToken(env: Record<string, string | undefined>): Promise<string> {
  const keyId = readEnv('APPLE_IAP_KEY_ID', env);
  const issuerId = readEnv('APPLE_IAP_ISSUER_ID', env);
  const privateKeyPem = readEnv('APPLE_IAP_PRIVATE_KEY', env);
  const bundleId = readEnv('APPLE_BUNDLE_ID', env);
  if (!keyId || !issuerId || !privateKeyPem || !bundleId) {
    throw new AppStoreApiConfigError(
      'APPLE_IAP_KEY_ID, APPLE_IAP_ISSUER_ID, APPLE_IAP_PRIVATE_KEY and APPLE_BUNDLE_ID must all be configured.'
    );
  }
  const privateKey = await jose.importPKCS8(privateKeyPem, 'ES256');
  const now = Math.floor(Date.now() / 1000);
  return new jose.SignJWT({ bid: bundleId })
    .setProtectedHeader({ alg: 'ES256', kid: keyId, typ: 'JWT' })
    .setIssuer(issuerId)
    .setIssuedAt(now)
    .setExpirationTime(now + 5 * 60)
    .setAudience('appstoreconnect-v1')
    .sign(privateKey);
}

export interface AppStoreLastTransaction {
  originalTransactionId: string;
  /** Apple's own numeric status: 1 active, 2 expired, 3 billing retry,
   * 4 billing grace period, 5 revoked. src/lib/app-store.ts derives its own
   * status from the decoded transaction/renewal payloads rather than this
   * number directly, so it's carried through untyped here. */
  status: number;
  signedTransactionInfo: string;
  signedRenewalInfo?: string;
}

export interface AppStoreSubscriptionGroupStatus {
  subscriptionGroupIdentifier: string;
  lastTransactions: AppStoreLastTransaction[];
}

/**
 * "Get All Subscription Statuses": every subscription in the group
 * `transactionId` belongs to (Plus and Pro share one group, so an
 * upgrade/downgrade surfaces here as the same group's one current entry),
 * each with the signed JWS of its own latest transaction and renewal info.
 * `environment` picks the sandbox or production host — read from the
 * client-submitted transaction's own `environment` field
 * (src/lib/app-store.ts#AppStoreTransactionPayload), never guessed.
 */
export async function getAllSubscriptionStatuses(
  transactionId: string,
  environment: 'Sandbox' | 'Production',
  env: Record<string, string | undefined> = process.env
): Promise<AppStoreSubscriptionGroupStatus[]> {
  const token = await signedApiToken(env);
  const base = environment === 'Sandbox' ? SANDBOX_BASE_URL : PRODUCTION_BASE_URL;
  const res = await fetch(`${base}/inApps/v1/subscriptions/${encodeURIComponent(transactionId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new AppStoreApiError(`App Store Server API returned ${res.status}.`, res.status);
  }
  const body = (await res.json()) as { data?: AppStoreSubscriptionGroupStatus[] };
  return body.data ?? [];
}
