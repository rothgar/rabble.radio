// src/lib/app-store.ts
//
// Verifying Apple's signed payloads for App Store subscriptions (issue
// #483): StoreKit 2's signed transactions (sent by the app after a
// purchase, src/app/api/subscriptions/app-store/verify) and App Store
// Server Notifications V2 (sent by Apple's servers,
// src/app/api/subscriptions/app-store/notifications). Both are JWS compact
// strings whose protected header carries the signing certificate chain
// (`x5c`) instead of a shared secret, so verifying one means building that
// chain to Apple's own root CA first — @peculiar/x509#X509ChainBuilder,
// the Workers-safe way to do that without node:crypto (jose itself only
// verifies a JWS against a key it's already given; it has no chain
// building) — and only then checking the JWS signature with the chain's
// leaf certificate.
//
// Once verified, the shared `Subscription` table (src/lib/subscriptions.ts,
// issue #482) is kept in sync the same way syncSubscription keeps Stripe's
// rows in sync: write the *current* state keyed by (provider, externalId —
// here the App Store's `originalTransactionId`, stable across renewals and
// in-group upgrades/downgrades). Apple reuses the same `originalTransactionId`
// across a lapse-and-resubscribe, so an `expired` (or even `revoked`) row can
// be revived by a *later* resubscribe — unlike Stripe, where a resubscribe
// mints a *new* subscription id and `expired` stays terminal. What may move a
// row on is ordered by the transaction's own `transactionId` (Apple mints a
// new, higher one per renewal/resubscribe): a later transaction can revive a
// row, but a replay of the revoking transaction or a late refund of an earlier
// period cannot (issue #784). A `revoked` row is only *left* by a strictly
// greater `transactionId`, and one written before `lastTransactionId` existed
// (no recorded id) is revived only by an authoritative source — the App Store
// Server API or a Server Notification — never a client-submitted transaction
// alone (issue #792). More generally, a client-submitted transaction can never
// move a no-id row towards an entitling status (issue #800). No older event
// may ever overwrite a newer one.
// Apple's own `signedDate` carries millisecond precision (unlike Stripe's
// whole-second `event.created`), so there's no same-second tie to break here
// (issue #563 doesn't apply).
//
// A client-submitted transaction JWS alone carries no renewal info (whether
// auto-renew is on, billing retry, grace period) — src/lib/app-store-api.ts's
// "Get All Subscription Statuses" is what supplies that, authoritatively,
// for both the initial verify and as this module's single source for
// deriving status. Without it configured, a transaction alone still yields
// a safe status (active/expired/revoked from its own purchase/expiry/
// revocation dates), just never "billing_retry"/"grace_period".
//
// Configuration (env vars, owner setup — see docs/DEPLOY.md):
//   APPLE_PRODUCT_PLUS, APPLE_PRODUCT_PRO   App Store Connect product ids for
//                                            the Plus/Pro auto-renewable
//                                            subscriptions (one subscription
//                                            group, Plus and Pro as levels).
//   APPLE_BUNDLE_ID                          Required for assertAppStoreAttribution
//                                            below to accept anything (fails
//                                            closed when unset) — see that
//                                            function's own comment.
//   APPLE_SANDBOX_REVIEW_DIDS                Comma-separated dids let through
//                                            with a Sandbox transaction on
//                                            rabble.radio (Apple's own App
//                                            Review); empty by default.
//   APPLE_ALLOW_SANDBOX                      Set to "true" on a deployment to
//                                            accept Sandbox (free) App Store
//                                            transactions. Set on rabble.rodeo
//                                            only; deliberately absent from
//                                            rabble.radio's production env, so
//                                            a Sandbox purchase can never grant
//                                            a plan there (issue #768).

import 'reflect-metadata';
import * as x509 from '@peculiar/x509';
import * as jose from 'jose';
import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import { readEnv } from '@/lib/payments';
import type { Plan } from '@/lib/plans';

export class AppStoreVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AppStoreVerificationError';
  }
}

/**
 * Apple Root CA - G3, fetched from
 * https://www.apple.com/certificateauthority/AppleRootCA-G3.cer (SHA-256
 * fingerprint 63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:
 * 6F:30:17:B3:A8:C4:88:C3:65:3E:91:79) — the trust anchor both StoreKit 2
 * transactions and App Store Server Notifications V2 chain to. A parameter
 * on every verifying function below, defaulting to this, so a test can pin
 * its own throwaway root instead (the same env/client-injection pattern
 * src/lib/payments.ts and src/lib/subscriptions.ts already use).
 */
export const APPLE_ROOT_CA_G3_PEM = `-----BEGIN CERTIFICATE-----
MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwS
QXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9u
IEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcN
MTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBS
b290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9y
aXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49
AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtf
TjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517
IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySr
MA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gA
MGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4
at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM
6BgD56KyKA==
-----END CERTIFICATE-----`;

/** Apple's own marker OIDs on the two non-root certificates in a StoreKit/
 * notifications `x5c` chain (the checks Apple's own `app-store-server-
 * library` `SignedDataVerifier`/`ChainVerifier` make, per the security
 * audit on issue #483): without these, `X509ChainBuilder.buildToAnchor`
 * alone accepts *any* certificate issued under Apple Root CA G3 for *any*
 * purpose — e.g. one from Apple Worldwide Developer Relations CA, issued
 * to a completely unrelated developer key — as long as it signs an
 * otherwise-well-formed payload. */
const APPLE_INTERMEDIATE_OID = '1.2.840.113635.100.6.2.1';
const APPLE_LEAF_OID = '1.2.840.113635.100.6.11.1';

/** Decode and verify a JWS whose protected header carries its signing
 * chain (`x5c`): the chain must build to one of `trustedRoots` (signatures
 * checked along the way) with every certificate valid right now, the
 * intermediate must be a CA and carry Apple's intermediate marker
 * extension, the leaf must carry Apple's leaf marker extension, and the
 * leaf certificate's key must verify the JWS itself. Throws
 * AppStoreVerificationError on any failure — never returns a payload this
 * didn't fully check.
 *
 * Apple's `x5c` always carries the full chain, root included (unlike a
 * typical TLS chain): exactly three certificates, leaf, intermediate, root
 * — so the chain can be checked self-contained rather than needing a
 * separate network fetch, and the only thing that still has to come from
 * outside the JWS is which root(s) are actually Apple's (`trustedRoots`,
 * checked by exact certificate equality, not merely a signature that
 * verifies — a forged "root" could otherwise vouch for itself). */
export async function verifyAppleSignedPayload<T>(
  signedPayload: string,
  trustedRoots: readonly string[] = [APPLE_ROOT_CA_G3_PEM]
): Promise<T> {
  let x5c: unknown;
  try {
    x5c = jose.decodeProtectedHeader(signedPayload).x5c;
  } catch {
    throw new AppStoreVerificationError('Malformed JWS.');
  }
  if (!Array.isArray(x5c) || x5c.length !== 3 || x5c.some((c) => typeof c !== 'string')) {
    throw new AppStoreVerificationError('JWS certificate chain (x5c) must have exactly three certificates.');
  }

  let leaf: x509.X509Certificate, intermediate: x509.X509Certificate, root: x509.X509Certificate;
  let anchors: x509.X509Certificate[];
  try {
    [leaf, intermediate, root] = x5c.map((c) => new x509.X509Certificate(Buffer.from(c as string, 'base64')));
    anchors = trustedRoots.map((pem) => new x509.X509Certificate(pem));
  } catch {
    throw new AppStoreVerificationError('Could not parse the certificate chain.');
  }

  if (!anchors.some((anchor) => anchor.equal(root))) {
    throw new AppStoreVerificationError('Certificate chain does not end at a trusted Apple root.');
  }

  let verifiedChain: x509.X509Certificates;
  try {
    verifiedChain = await new x509.X509ChainBuilder({ certificates: [leaf, intermediate, root] }).buildToAnchor(leaf, {
      trustAnchors: [root],
    });
  } catch {
    throw new AppStoreVerificationError('Certificate chain does not lead to a trusted Apple root.');
  }
  if (verifiedChain.length !== 3) {
    throw new AppStoreVerificationError('Certificate chain did not verify leaf through intermediate to root.');
  }

  const now = new Date();
  for (const cert of verifiedChain) {
    if (now < cert.notBefore || now > cert.notAfter) {
      throw new AppStoreVerificationError('A certificate in the chain is not valid now.');
    }
  }

  if (!intermediate.getExtension(x509.BasicConstraintsExtension)?.ca) {
    throw new AppStoreVerificationError('Intermediate certificate is not a CA.');
  }
  if (!intermediate.getExtension(APPLE_INTERMEDIATE_OID)) {
    throw new AppStoreVerificationError("Intermediate certificate is missing Apple's marker extension.");
  }
  if (!leaf.getExtension(APPLE_LEAF_OID)) {
    throw new AppStoreVerificationError("Leaf certificate is missing Apple's marker extension.");
  }

  const publicKey = await leaf.publicKey.export();
  let verified: jose.CompactVerifyResult;
  try {
    verified = await jose.compactVerify(signedPayload, publicKey, { algorithms: ['ES256'] });
  } catch {
    throw new AppStoreVerificationError('JWS signature verification failed.');
  }

  try {
    return JSON.parse(new TextDecoder().decode(verified.payload)) as T;
  } catch {
    throw new AppStoreVerificationError('Verified payload is not valid JSON.');
  }
}

/** The fields src/lib/app-store.ts reads from a StoreKit 2 signed
 * transaction (`JWSTransactionDecodedPayload`); Apple's payload carries
 * many more, left untyped. */
export interface AppStoreTransactionPayload {
  originalTransactionId: string;
  transactionId: string;
  productId: string;
  /** The app this transaction was purchased in — checked against
   * APPLE_BUNDLE_ID (assertAppStoreAttribution) so a transaction signed
   * for a different app can't be replayed here just because it happens to
   * declare a product id string equal to ours. */
  bundleId: string;
  /** Set by the app at purchase time (src/app/api/subscriptions/app-store/token)
   * to the did-mapped UUID; absent on a transaction that predates this
   * feature or wasn't purchased through this app build. */
  appAccountToken?: string;
  /** Epoch milliseconds. */
  expiresDate?: number;
  /** Epoch milliseconds; present once Apple (or the App Store Connect
   * dashboard, on the owner's behalf) revokes/refunds the transaction. */
  revocationDate?: number;
  /** Epoch milliseconds: when this specific JWS was signed. */
  signedDate: number;
  environment: 'Sandbox' | 'Production';
}

/** The fields read from a StoreKit 2 signed renewal info payload
 * (`JWSRenewalInfoDecodedPayload`). */
export interface AppStoreRenewalInfoPayload {
  originalTransactionId: string;
  autoRenewStatus: 0 | 1;
  isInBillingRetryPeriod?: boolean;
  /** Epoch milliseconds. */
  gracePeriodExpiresDate?: number;
}

/** The fields read from an App Store Server Notifications V2 envelope
 * (`responseBodyV2DecodedPayload`); `data.signedRenewalInfo` is absent on
 * notification types with no renewal to describe (e.g. REFUND). */
export interface AppStoreNotificationPayload {
  notificationType: string;
  subtype?: string;
  notificationUUID: string;
  signedDate: number;
  /** Absent on notification types that carry no transaction to sync (e.g.
   * RENEWAL_EXTENSION) — the route answers 200 and ignores those. */
  data?: {
    /** The app and environment this notification is about — part of the
     * same signed envelope as signedTransactionInfo, so these (not the
     * inner transaction's own copies) are what assertAppStoreAttribution
     * checks for this route. */
    bundleId: string;
    environment: 'Sandbox' | 'Production';
    // Optional in Apple's NotificationData: a renewal-info-only envelope
    // carries no transaction to sync, so the route treats its absence like a
    // data-less envelope (200, ignored) rather than failing to verify it.
    signedTransactionInfo?: string;
    signedRenewalInfo?: string;
  };
}

/** The plan a subscription row resolves to; one row per `Subscription.status`
 * this provider ever writes (prisma/schema.prisma's own doc comment on that
 * field lists the same set). Unlike Stripe (src/lib/subscriptions.ts#
 * TERMINAL_SUBSCRIPTION_STATUSES), where a resubscribe mints a *new*
 * subscription id so `expired` stays terminal, Apple reuses the same
 * `originalTransactionId` across a lapse-and-resubscribe: here only `revoked`
 * is truly final, and an `expired` row can still be revived by a later
 * resubscribe. A `revoked` row is left only by a *strictly greater*
 * `transactionId` (a replay of the revoking transaction cannot revive it), and
 * a `revoked` row with no recorded `lastTransactionId` (written before that
 * column existed) is revived only by an authoritative source — the App Store
 * Server API or a Server Notification — never a client-submitted transaction
 * alone (issue #792). */
export type AppStoreSubscriptionStatus = 'active' | 'billing_retry' | 'grace_period' | 'expired' | 'revoked';

function appStoreProductEnvVar(plan: Plan): string | null {
  if (plan === 'plus') return 'APPLE_PRODUCT_PLUS';
  if (plan === 'pro') return 'APPLE_PRODUCT_PRO';
  return null;
}

export function appStoreProductIdForPlan(plan: Plan, env: Record<string, string | undefined> = process.env): string | null {
  const envVar = appStoreProductEnvVar(plan);
  if (!envVar) return null;
  return readEnv(envVar, env) ?? null;
}

/** The reverse of appStoreProductIdForPlan: which plan ("plus" or "pro")
 * an App Store Connect product id is configured for, or null when it
 * matches neither (an unrecognized or not-yet-configured product). */
export function planForAppStoreProductId(productId: string, env: Record<string, string | undefined> = process.env): Plan | null {
  if (productId === appStoreProductIdForPlan('plus', env)) return 'plus';
  if (productId === appStoreProductIdForPlan('pro', env)) return 'pro';
  return null;
}

/** Whether both App Store Connect product ids are configured; the iOS
 * Plans screen hides its Subscribe buttons until this is true, the same as
 * Stripe's subscriptionsEnabled on the web (src/lib/subscriptions.ts). */
export function appStoreProductsConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(appStoreProductIdForPlan('plus', env)) && Boolean(appStoreProductIdForPlan('pro', env));
}

function sandboxReviewDids(env: Record<string, string | undefined>): Set<string> {
  const raw = readEnv('APPLE_SANDBOX_REVIEW_DIDS', env);
  return new Set(raw ? raw.split(',').map((d) => d.trim()).filter(Boolean) : []);
}

/**
 * Whether this deployment has opted in to accepting Sandbox (free) App Store
 * transactions, by setting APPLE_ALLOW_SANDBOX to "true" (case-insensitive).
 * This is the fail-closed gate for the Sandbox case in
 * assertAppStoreAttribution: a deployment that has not opted in — the variable
 * unset, empty, or any value other than "true" — rejects Sandbox transactions,
 * so a mistyped or unknown deployment can never grant a free plan
 * (issue #768). Set on the rabble.rodeo development deployment only
 * (wrangler.jsonc top-level vars); deliberately absent from rabble.radio's
 * production environment.
 */
function sandboxOptedIn(env: Record<string, string | undefined>): boolean {
  return readEnv('APPLE_ALLOW_SANDBOX', env)?.toLowerCase() === 'true';
}

/**
 * Reject a transaction/notification that doesn't belong here — the one
 * check a bare Apple signature can't make on its own (security audit,
 * issue #483): Apple signs a transaction for *an* app, not necessarily
 * this one, so any other app that happens to declare a product id string
 * equal to ours (radio.rabble.plus.monthly/radio.rabble.pro.monthly) would
 * otherwise verify clean here too, and a Sandbox purchase (free) would
 * grant a real plan. Fails closed: APPLE_BUNDLE_ID must be configured, or
 * every transaction is rejected.
 *
 * A *Sandbox* transaction (a free purchase) is only accepted where the
 * deployment has explicitly opted in: either by setting APPLE_ALLOW_SANDBOX
 * to "true" (the rabble.rodeo development deployment), or by the
 * transaction's did being on the APPLE_SANDBOX_REVIEW_DIDS allowlist —
 * Apple's own App Review tests the live rabble.radio build signed into a
 * Sandbox tester account. Any deployment that has not opted in rejects
 * Sandbox transactions, so a mistyped or unknown deployment can never grant
 * a free plan (issue #768).
 */
export function assertAppStoreAttribution(
  input: { bundleId: string; environment: 'Sandbox' | 'Production' },
  did: string | null = null,
  env: Record<string, string | undefined> = process.env
): void {
  const expectedBundleId = readEnv('APPLE_BUNDLE_ID', env);
  if (!expectedBundleId || input.bundleId !== expectedBundleId) {
    throw new AppStoreVerificationError('Transaction does not belong to this app.');
  }
  // A real (Production) purchase is always fine.
  if (input.environment === 'Production') return;
  // A Sandbox (free) transaction is only accepted where the deployment has
  // explicitly opted in, or for an App Review tester on the allowlist.
  // Anything else is rejected, so an unconfigured or unknown deployment can
  // never grant a free plan (issue #768).
  if (sandboxOptedIn(env)) return;
  if (did && sandboxReviewDids(env).has(did)) return;
  throw new AppStoreVerificationError('Sandbox transactions are not accepted on this deployment.');
}

/** Derive the current status/period/auto-renew from a transaction and
 * (when available) its renewal info — not from the notification type that
 * may have carried them, so a client-submitted transaction (which has no
 * notification type at all) and every Server Notifications V2 type resolve
 * the same way, writing current state rather than reacting to a delta
 * (src/lib/subscriptions.ts#syncSubscription's same discipline). `renewal`
 * is null when the App Store Server API isn't configured yet
 * (src/lib/app-store-api.ts#appStoreServerApiEnabled) — billing retry and
 * grace period can't be told apart from an ordinary active subscription
 * without it, so this falls back to "active" until expiry. */
export function deriveAppStoreStatus(
  transaction: AppStoreTransactionPayload,
  renewal: AppStoreRenewalInfoPayload | null,
  now: Date = new Date()
): { status: AppStoreSubscriptionStatus; currentPeriodEnd: Date | null; cancelAtPeriodEnd: boolean } {
  const currentPeriodEnd = transaction.expiresDate ? new Date(transaction.expiresDate) : null;
  const cancelAtPeriodEnd = renewal ? renewal.autoRenewStatus === 0 : false;

  if (transaction.revocationDate) {
    return { status: 'revoked', currentPeriodEnd, cancelAtPeriodEnd };
  }
  if (renewal?.isInBillingRetryPeriod) {
    return { status: 'billing_retry', currentPeriodEnd, cancelAtPeriodEnd };
  }
  if (renewal?.gracePeriodExpiresDate && now <= new Date(renewal.gracePeriodExpiresDate)) {
    return { status: 'grace_period', currentPeriodEnd: new Date(renewal.gracePeriodExpiresDate), cancelAtPeriodEnd };
  }
  if (currentPeriodEnd && currentPeriodEnd <= now) {
    return { status: 'expired', currentPeriodEnd, cancelAtPeriodEnd };
  }
  return { status: 'active', currentPeriodEnd, cancelAtPeriodEnd };
}

function isUniqueConstraintError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

export interface SyncAppStoreSubscriptionInput {
  did: string;
  originalTransactionId: string;
  /** The App Store `transactionId` of the transaction this event describes.
   *  Apple mints a new, higher `transactionId` for every renewal/resubscribe
   *  under one `originalTransactionId`, so it orders a row's events: only a
   *  transaction with an id >= the row's current one may move it on (issue
   *  #784). A replayed or late event for an *earlier* transaction is dropped.
   *  Must be a decimal string — anything else is rejected before any write
   *  (issue #792). */
  transactionId: string;
  plan: Plan;
  status: AppStoreSubscriptionStatus;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  /** When this state was produced — the transaction's or the notification
   * envelope's own `signedDate`, not "now" (mirrors syncSubscription's
   * `eventCreatedAt`, so a late/retried delivery can't resurrect a plan a
   * newer one already moved past). */
  eventAt: Date;
  /** Whether this event came from an authoritative source — the App Store
   *  Server API or an App Store Server Notification (both delivered from
   *  Apple's own servers) — as opposed to a client-submitted transaction.
   *  Only an authoritative source may revive a `revoked` row that has no
   *  recorded `lastTransactionId` (issue #792); a client-submitted
   *  transaction alone never may. More generally, a client-submitted
   *  transaction can never move a row with no recorded `lastTransactionId`
   *  towards an entitling status (issue #800). */
  authoritative: boolean;
}

/** How many times a single sync may re-read and retry after a concurrent
 * write changes the row out from under it (see the optimistic-concurrency
 * note on syncAppStoreSubscription). */
const SYNC_MAX_ATTEMPTS = 3;

/** The App Store subscription statuses that do *not* grant the subscriber
 *  access. Every other status (`active`, `billing_retry`, `grace_period`) is
 *  "entitling" — it grants access. Fail-closed: a status added later that is
 *  not listed here is treated as entitling. */
const NON_ENTITLING_STATUSES: ReadonlySet<AppStoreSubscriptionStatus> = new Set(['expired', 'revoked']);

/**
 * Whether an incoming event may move a row that currently reflects
 * `existing`. Guards, all of which must pass:
 *
 *  1. **Rows with no recorded `lastTransactionId`** (written before that
 *     column existed) have no id to order the event against, so a
 *     client-submitted (non-authoritative) event can't be checked for
 *     ordering. Such an event may therefore only move the row to a
 *     *non-entitling* status (issue #800) — it must never move the row
 *     towards an entitling one — and a `revoked` row is left only by an
 *     *authoritative* source (App Store Server API / Server Notification),
 *     never by a client-submitted transaction alone (issue #792).
 *  2. **Transaction ordering** — Apple mints a new, higher `transactionId`
 *     for every renewal/resubscribe under one `originalTransactionId`, so the
 *     row's `lastTransactionId` is its newest transaction so far. Only a
 *     transaction with an id >= that may move the row on. This is what keeps a
 *     replayed revocation of the *same* transaction, or a late refund of an
 *     *earlier* period, from clobbering a newer state (issue #784).
 *  3. **Revoked rows are sticky.** A `revoked` row is only *left* by a
 *     transaction with a *strictly greater* `transactionId`: re-submitting the
 *     very transaction that revoked it (an equal id) must not revive it
 *     (issue #792).
 *  4. **Time ordering** — even for the same-or-newer transaction, the event
 *     must not be older than what the row already reflects, so a late or
 *     redelivered event can't rewind the row.
 */
function shouldApplyEvent(
  existing: { lastEventAt: Date | null; lastTransactionId: string | null; status: string | null },
  eventAt: Date,
  transactionId: string,
  authoritative: boolean,
  status: AppStoreSubscriptionStatus
): boolean {
  if (existing.lastTransactionId === null) {
    // Written before the lastTransactionId column existed: no recorded id to
    // order this event against, so a client-submitted (non-authoritative)
    // event can't be checked for ordering. It may never move the row towards
    // an entitling status (issue #800), and a revoked row is left only by an
    // authoritative source (issue #792).
    if (!authoritative) {
      if (!NON_ENTITLING_STATUSES.has(status)) return false;
      if (existing.status === 'revoked') return false;
    }
  } else {
    if (BigInt(transactionId) < BigInt(existing.lastTransactionId)) return false;
    // A revoked row is only left by a transaction with a *strictly* greater
    // id: a re-submission of the very transaction that revoked it (equal id)
    // must not revive it (issue #792).
    if (existing.status === 'revoked' && BigInt(transactionId) === BigInt(existing.lastTransactionId)) {
      return false;
    }
  }

  return existing.lastEventAt === null || eventAt.getTime() >= existing.lastEventAt.getTime();
}

/**
 * Write the shared `Subscription` table from App Store state — its
 * *current* state, not a delta, exactly like
 * src/lib/subscriptions.ts#syncSubscription: redelivered or reordered
 * notifications converge on the same row instead of compounding. Keyed by
 * `(provider: "app_store", externalId: originalTransactionId)`, which stays
 * the same across renewals and across an upgrade/downgrade within the one
 * Plus/Pro subscription group, so those are a plain update, not a new row.
 *
 * A row is only ever moved on by a transaction whose id is >= the one it
 * currently reflects (see shouldApplyEvent), so a `revoked` row can be revived
 * by a later resubscribe but never by a replay of the very transaction that
 * revoked it, and a late refund of an earlier period can't clobber a newer
 * paid period (issue #784).
 *
 * D1 has no transactions (issue #534), so instead of one guarded
 * single-statement `updateMany` we read-then-write with optimistic
 * concurrency: read the row's `lastEventAt`/`lastTransactionId`, decide, then
 * `updateMany` guarded on those exact values. A concurrent writer that lands
 * in between changes them, the update matches zero rows, and we re-read and
 * re-decide (bounded by SYNC_MAX_ATTEMPTS).
 */
export async function syncAppStoreSubscription(input: SyncAppStoreSubscriptionInput): Promise<void> {
  const {
    did,
    originalTransactionId,
    transactionId,
    plan,
    status,
    currentPeriodEnd,
    cancelAtPeriodEnd,
    eventAt,
    authoritative,
  } = input;

  // A non-numeric transactionId would poison the row: the first write stores
  // it unchecked, and every later event for that row would then throw in
  // shouldApplyEvent (issue #792). Reject it before any read or write.
  if (!/^\d+$/.test(transactionId)) {
    throw new AppStoreVerificationError(
      `App Store transactionId must be a decimal string, got: ${JSON.stringify(transactionId)}`
    );
  }

  const data = {
    did,
    plan,
    status,
    currentPeriodEnd,
    cancelAtPeriodEnd,
    lastEventAt: eventAt,
    lastTransactionId: transactionId,
  };

  for (let attempt = 0; attempt < SYNC_MAX_ATTEMPTS; attempt++) {
    const existing = await prisma.subscription.findFirst({
      where: { provider: 'app_store', externalId: originalTransactionId },
      select: { lastEventAt: true, lastTransactionId: true, status: true },
    });

    if (!existing) {
      try {
        await prisma.subscription.create({
          data: { ...data, provider: 'app_store', externalId: originalTransactionId },
        });
        return;
      } catch (err) {
        // Lost a create race to a concurrent first write: the row now exists,
        // so loop back and let the update path apply this event to it.
        if (!isUniqueConstraintError(err)) throw err;
        continue;
      }
    }

    if (!shouldApplyEvent(existing, eventAt, transactionId, authoritative, status)) {
      logger.info('app_store.sync.ignored_stale_event', {
        originalTransactionId,
        transactionId,
        eventAt,
        currentTransactionId: existing.lastTransactionId,
      });
      return;
    }

    // Optimistic-concurrency guard: only write if the row is still exactly as
    // we read it. A concurrent writer that changed either field makes this
    // match zero rows, so we re-read and re-decide instead of clobbering it.
    const applied = await prisma.subscription.updateMany({
      where: {
        provider: 'app_store',
        externalId: originalTransactionId,
        lastEventAt: existing.lastEventAt,
        lastTransactionId: existing.lastTransactionId,
      },
      data,
    });
    if (applied.count > 0) return;
  }

  // Exhausting the retries means a concurrent writer kept winning the race.
  // Throw (rather than swallow) so the caller surfaces a 5xx: the
  // notifications route then answers 5xx and Apple redelivers, and /verify
  // reports failure instead of silently dropping the event (issue #792).
  logger.warn('app_store.sync.gave_up_after_retries', { originalTransactionId, transactionId, eventAt });
  throw new Error(
    `app_store.sync.gave_up_after_retries: ${SYNC_MAX_ATTEMPTS} attempts for originalTransactionId=${originalTransactionId} transactionId=${transactionId}`
  );
}

/**
 * The did an App Store transaction belongs to: the did already on this
 * subscription's row, if one exists (never the token the payload carries —
 * a row's owner, once set, can't be reassigned by resubmitting its
 * `originalTransactionId` under a different account's token); otherwise
 * whichever did `appAccountToken` was issued to
 * (POST /api/subscriptions/app-store/token), or null when there is neither
 * (an existing row, or a recognized token) to resolve from.
 */
export async function resolveAppStoreDid(originalTransactionId: string, appAccountToken: string | null): Promise<string | null> {
  const existing = await prisma.subscription.findFirst({
    where: { provider: 'app_store', externalId: originalTransactionId },
    select: { did: true },
  });
  if (existing) return existing.did;
  if (!appAccountToken) return null;
  const tokenRow = await prisma.appStoreAccountToken.findUnique({ where: { token: appAccountToken } });
  return tokenRow?.did ?? null;
}
