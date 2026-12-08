// src/app/api/subscriptions/app-store/verify/route.ts
//
// POST /api/subscriptions/app-store/verify
//   body { signedTransaction: <JWS> } -> { ok: true }
//
// After a StoreKit 2 purchase or restore, the iOS app sends the signed
// transaction here (issue #483). Verified against Apple's certificate
// chain (src/lib/app-store.ts#verifyAppleSignedPayload); a transaction
// alone carries no renewal info (auto-renew, billing retry, grace period),
// so this re-fetches the authoritative state for the whole subscription
// group from the App Store Server API
// (src/lib/app-store-api.ts#getAllSubscriptionStatuses) when it's
// configured, falling back to the transaction alone when it isn't (owner
// setup not finished yet — src/lib/app-store.ts#deriveAppStoreStatus
// documents what that loses). Every resolved transaction is written to the
// shared Subscription table the same way Stripe's webhook does
// (src/lib/app-store.ts#syncAppStoreSubscription).
//
// did attribution: a transaction whose originalTransactionId already has a
// Subscription row keeps that row's did; a new one must carry an
// appAccountToken this user was issued
// (POST /api/subscriptions/app-store/token) — anything else is rejected,
// so a captured or replayed transaction can't attribute someone else's
// purchase to this session (security review, issue #483).
//
// App/environment attribution: a verified JWS only proves Apple signed it
// for *some* app — assertAppStoreAttribution additionally checks it's
// *this* app's bundle id and an environment this deployment accepts,
// before anything else runs, so a transaction from a different app (or a
// Sandbox purchase replayed against production) can't be laundered into a
// real plan just because its productId string matches ours (security
// audit, issue #483). Once the App Store Server API is configured, a
// failed status lookup rejects the request rather than falling back to
// trusting the client's own transaction alone — that fallback is only for
// when the API isn't configured yet at all.

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError, readJson, requireUser } from '@/lib/api';
import { createLogger, correlationIdFromRequest, type Logger } from '@/lib/logger';
import {
  verifyAppleSignedPayload,
  planForAppStoreProductId,
  deriveAppStoreStatus,
  syncAppStoreSubscription,
  resolveAppStoreDid,
  assertAppStoreAttribution,
  AppStoreVerificationError,
  type AppStoreTransactionPayload,
  type AppStoreRenewalInfoPayload,
} from '@/lib/app-store';
import { getAllSubscriptionStatuses, appStoreServerApiEnabled } from '@/lib/app-store-api';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface AuthoritativeEntry {
  transaction: AppStoreTransactionPayload;
  renewal: AppStoreRenewalInfoPayload | null;
}

/** The transaction(s) to write: every entry the App Store Server API
 * reports for the client transaction's subscription group, re-verified the
 * same way as the client's own submission — or, when that API isn't
 * configured at all yet, the client transaction alone (no renewal info).
 * Once it is configured, a failed lookup throws rather than falling back:
 * silently trusting the client's own transaction whenever the
 * authoritative source can't be reached defeats the point of having it
 * (security audit, issue #483). */
async function resolveAuthoritativeEntries(
  transaction: AppStoreTransactionPayload
): Promise<AuthoritativeEntry[]> {
  if (!appStoreServerApiEnabled()) {
    return [{ transaction, renewal: null }];
  }
  const groups = await getAllSubscriptionStatuses(transaction.originalTransactionId, transaction.environment);
  const entries: AuthoritativeEntry[] = [];
  for (const group of groups) {
    for (const last of group.lastTransactions) {
      const [txn, renewal] = await Promise.all([
        verifyAppleSignedPayload<AppStoreTransactionPayload>(last.signedTransactionInfo),
        last.signedRenewalInfo
          ? verifyAppleSignedPayload<AppStoreRenewalInfoPayload>(last.signedRenewalInfo)
          : Promise.resolve(null),
      ]);
      entries.push({ transaction: txn, renewal });
    }
  }
  if (entries.length === 0) {
    throw new Error('App Store Server API returned no subscription entries for this transaction.');
  }
  return entries;
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const log = createLogger({ correlationId: correlationIdFromRequest(request) });
  const user = await requireUser();
  if (user instanceof NextResponse) return user;

  const body = await readJson<{ signedTransaction?: unknown }>(request, 'Body must be JSON.');
  if (body instanceof NextResponse) return body;
  if (typeof body.signedTransaction !== 'string' || body.signedTransaction.length === 0) {
    return jsonError(400, 'validation_error', 'signedTransaction is required.');
  }

  let transaction: AppStoreTransactionPayload;
  try {
    transaction = await verifyAppleSignedPayload<AppStoreTransactionPayload>(body.signedTransaction);
    assertAppStoreAttribution({ bundleId: transaction.bundleId, environment: transaction.environment }, user.did);
  } catch (err) {
    if (err instanceof AppStoreVerificationError) {
      log.warn('subscriptions.app_store.verify.rejected', { err: err.message });
      return jsonError(400, 'invalid_transaction', 'Could not verify this transaction.');
    }
    throw err;
  }

  const did = await resolveAppStoreDid(transaction.originalTransactionId, transaction.appAccountToken ?? null);
  if (did !== user.did) {
    log.warn('subscriptions.app_store.verify.unowned_token', {
      did,
      originalTransactionId: transaction.originalTransactionId,
    });
    return jsonError(403, 'unrecognized_transaction', 'This transaction could not be matched to your account.');
  }

  let entries: AuthoritativeEntry[];
  try {
    entries = await resolveAuthoritativeEntries(transaction);
  } catch (err) {
    log.warn('subscriptions.app_store.verify.status_lookup_failed', {
      err: err instanceof Error ? err.message : String(err),
    });
    return jsonError(503, 'app_store_lookup_failed', 'Could not verify this transaction against the App Store right now.');
  }
  for (const entry of entries) {
    const plan = planForAppStoreProductId(entry.transaction.productId);
    if (!plan) {
      log.warn('subscriptions.app_store.verify.unknown_product', { productId: entry.transaction.productId });
      continue;
    }
    const entryDid = await resolveAppStoreDid(
      entry.transaction.originalTransactionId,
      entry.transaction.appAccountToken ?? null
    );
    if (entryDid !== user.did) {
      // A sibling entry in the same subscription group that isn't this
      // user's own (a different Apple ID) — never write another
      // account's row from this request.
      continue;
    }
    const { status, currentPeriodEnd, cancelAtPeriodEnd } = deriveAppStoreStatus(entry.transaction, entry.renewal);
    try {
      await syncAppStoreSubscription({
        did: user.did,
        originalTransactionId: entry.transaction.originalTransactionId,
        transactionId: entry.transaction.transactionId,
        plan,
        status,
        currentPeriodEnd,
        cancelAtPeriodEnd,
        eventAt: new Date(entry.transaction.signedDate),
        // Authoritative only when the entries came from the App Store Server
        // API; when it isn't configured the entry is the client's own
        // transaction, which may not revive a revoked row on its own
        // (issue #792).
        authoritative: appStoreServerApiEnabled(),
      });
    } catch (err) {
      if (err instanceof AppStoreVerificationError) {
        log.warn('subscriptions.app_store.verify.invalid_transaction', { err: err.message });
        return jsonError(400, 'invalid_transaction', 'This transaction could not be processed.');
      }
      // Retry exhaustion or another sync failure: report failure (5xx) rather
      // than silently dropping the event (issue #792).
      log.error('subscriptions.app_store.verify.sync_failed', {
        err: err instanceof Error ? err.message : String(err),
      });
      return jsonError(500, 'sync_failed', 'Could not sync this subscription right now. Please try again.');
    }
  }

  return NextResponse.json({ ok: true }, { status: 200 });
}
