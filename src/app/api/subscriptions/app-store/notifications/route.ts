// src/app/api/subscriptions/app-store/notifications/route.ts
//
// POST /api/subscriptions/app-store/notifications
//
// Apple's App Store Server Notifications V2 (issue #483): keeps the shared
// Subscription table in sync the way src/app/api/subscriptions/webhook
// keeps it in sync for Stripe. The body is `{ signedPayload }`, a JWS
// whose own certificate chain is the authentication — unlike Stripe there
// is no separate signing secret or header to check
// (src/lib/app-store.ts#verifyAppleSignedPayload does the chain
// verification). `data.signedTransactionInfo` and `data.signedRenewalInfo`
// are themselves JWS strings, verified and decoded the same way.
//
// Every notification type (renewal, expiry, refund, grace period, revoke,
// upgrade/downgrade) is handled identically: derive the *current* state
// from the decoded transaction/renewal payloads
// (src/lib/app-store.ts#deriveAppStoreStatus) and write it, never reacting
// to the notification type itself — the same "current state, not a delta"
// discipline src/lib/subscriptions.ts#syncSubscription applies to Stripe's
// events. A redelivered notification (Apple retries until it gets a 2xx)
// upserts the same row again, a no-op past the first delivery.
//
// This endpoint is otherwise unauthenticated (its JWS chain is the only
// check), so it additionally has to confirm a verified notification is
// actually about this app and an environment this deployment accepts —
// assertAppStoreAttribution, checked against the envelope's own
// data.bundleId/data.environment rather than the inner transaction's
// copies, once the did has resolved (security audit, issue #483). A
// mismatch is logged and ignored (200, not retried), the same as the
// existing unknown-product/no-did cases below.

import { NextResponse, type NextRequest } from 'next/server';
import { createLogger, correlationIdFromRequest } from '@/lib/logger';
import {
  verifyAppleSignedPayload,
  planForAppStoreProductId,
  deriveAppStoreStatus,
  syncAppStoreSubscription,
  resolveAppStoreDid,
  assertAppStoreAttribution,
  AppStoreVerificationError,
  type AppStoreNotificationPayload,
  type AppStoreTransactionPayload,
  type AppStoreRenewalInfoPayload,
} from '@/lib/app-store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const log = createLogger({ correlationId: correlationIdFromRequest(request) });

  let body: { signedPayload?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }
  if (typeof body.signedPayload !== 'string' || body.signedPayload.length === 0) {
    return NextResponse.json({ error: 'validation_error' }, { status: 400 });
  }

  let notification: AppStoreNotificationPayload;
  try {
    notification = await verifyAppleSignedPayload<AppStoreNotificationPayload>(body.signedPayload);
  } catch (err) {
    if (err instanceof AppStoreVerificationError) {
      log.warn('subscriptions.app_store.notifications.rejected', { err: err.message });
      return NextResponse.json({ error: 'invalid_signature' }, { status: 401 });
    }
    throw err;
  }

  // Some notification types (e.g. RENEWAL_EXTENSION) carry no `data` payload,
  // and a `data` envelope may carry renewal info without a transaction — in
  // either case there is nothing to sync, so acknowledge and move on rather
  // than 500ing (which would make Apple retry it for days).
  const data = notification.data;
  if (!data?.signedTransactionInfo) {
    log.info('subscriptions.app_store.notifications.ignored_no_data', {
      notificationType: notification.notificationType,
    });
    return NextResponse.json({ ok: true, ignored: 'no_data' }, { status: 200 });
  }

  let transaction: AppStoreTransactionPayload;
  let renewal: AppStoreRenewalInfoPayload | null;
  try {
    transaction = await verifyAppleSignedPayload<AppStoreTransactionPayload>(data.signedTransactionInfo);
    renewal = data.signedRenewalInfo
      ? await verifyAppleSignedPayload<AppStoreRenewalInfoPayload>(data.signedRenewalInfo)
      : null;
  } catch (err) {
    // An inner payload that fails verification is a 4xx (Apple stops
    // retrying), not a 500 (which would make it retry for days).
    if (err instanceof AppStoreVerificationError) {
      log.warn('subscriptions.app_store.notifications.invalid_inner_payload', {
        err: err.message,
        notificationType: notification.notificationType,
      });
      return NextResponse.json({ error: 'invalid_inner_payload' }, { status: 400 });
    }
    throw err;
  }

  const plan = planForAppStoreProductId(transaction.productId);
  if (!plan) {
    log.warn('subscriptions.app_store.notifications.unknown_product', { productId: transaction.productId });
    return NextResponse.json({ ok: true, ignored: 'unknown_product' }, { status: 200 });
  }

  const did = await resolveAppStoreDid(transaction.originalTransactionId, transaction.appAccountToken ?? null);
  if (!did) {
    log.warn('subscriptions.app_store.notifications.no_did', {
      originalTransactionId: transaction.originalTransactionId,
    });
    return NextResponse.json({ ok: true, ignored: 'no_did' }, { status: 200 });
  }

  try {
    assertAppStoreAttribution({ bundleId: data.bundleId, environment: data.environment }, did);
  } catch (err) {
    if (err instanceof AppStoreVerificationError) {
      log.warn('subscriptions.app_store.notifications.rejected_attribution', {
        err: err.message,
        originalTransactionId: transaction.originalTransactionId,
      });
      return NextResponse.json({ ok: true, ignored: 'attribution_mismatch' }, { status: 200 });
    }
    throw err;
  }

  // Derive status relative to the event's own signedDate, not the delivery
  // time: a late/replayed notification must reflect the period as it was when
  // the event was signed, not as it is now (issue #766).
  const { status, currentPeriodEnd, cancelAtPeriodEnd } = deriveAppStoreStatus(
    transaction,
    renewal,
    new Date(notification.signedDate)
  );
  try {
    await syncAppStoreSubscription({
      did,
      originalTransactionId: transaction.originalTransactionId,
      transactionId: transaction.transactionId,
      plan,
      status,
      currentPeriodEnd,
      cancelAtPeriodEnd,
      // The envelope's own signedDate, not "now" — mirrors Stripe's webhook
      // using the event's own `created` (src/lib/subscriptions.ts#syncSubscription).
      eventAt: new Date(notification.signedDate),
      // A Server Notification always comes from Apple's own servers, so it is
      // authoritative and may revive a revoked row (issue #792).
      authoritative: true,
    });
  } catch (err) {
    if (err instanceof AppStoreVerificationError) {
      // A malformed (e.g. non-numeric) transactionId: a 4xx so Apple does not
      // keep redelivering a payload that will never become valid.
      log.warn('subscriptions.app_store.notifications.invalid_transaction', { err: err.message });
      return NextResponse.json({ error: 'invalid_transaction' }, { status: 400 });
    }
    // Retry exhaustion or another sync failure: a 5xx makes Apple redeliver
    // (issue #792).
    log.error('subscriptions.app_store.notifications.sync_failed', {
      err: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json({ error: 'sync_failed' }, { status: 500 });
  }

  log.info('subscriptions.app_store.notifications.synced', {
    originalTransactionId: transaction.originalTransactionId,
    notificationType: notification.notificationType,
    subtype: notification.subtype,
  });
  return NextResponse.json({ ok: true }, { status: 200 });
}
