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

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError, readJson, requireUser } from '@/lib/api';
import { createLogger, correlationIdFromRequest, type Logger } from '@/lib/logger';
import {
  verifyAppleSignedPayload,
  planForAppStoreProductId,
  deriveAppStoreStatus,
  syncAppStoreSubscription,
  resolveAppStoreDid,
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
 * configured or the lookup fails, the client transaction alone (no renewal
 * info). */
async function resolveAuthoritativeEntries(
  transaction: AppStoreTransactionPayload,
  log: Logger
): Promise<AuthoritativeEntry[]> {
  if (!appStoreServerApiEnabled()) {
    return [{ transaction, renewal: null }];
  }
  try {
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
    return entries.length > 0 ? entries : [{ transaction, renewal: null }];
  } catch (err) {
    log.warn('subscriptions.app_store.verify.status_lookup_failed', {
      err: err instanceof Error ? err.message : String(err),
    });
    return [{ transaction, renewal: null }];
  }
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

  const entries = await resolveAuthoritativeEntries(transaction, log);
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
    await syncAppStoreSubscription({
      did: user.did,
      originalTransactionId: entry.transaction.originalTransactionId,
      plan,
      status,
      currentPeriodEnd,
      cancelAtPeriodEnd,
      eventAt: new Date(entry.transaction.signedDate),
    });
  }

  return NextResponse.json({ ok: true }, { status: 200 });
}
