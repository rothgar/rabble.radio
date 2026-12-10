// src/app/api/subscriptions/play/verify/route.ts
//
// POST /api/subscriptions/play/verify
//   body { purchaseToken } -> { ok: true, plan }
// The Android app calls this right after Play Billing hands it a purchase
// (new or changed) for Plus or Pro (issue #484). Verifies the token against
// the Android Publisher API, checks it actually belongs to the signed-in
// user (Play's own `obfuscatedExternalAccountId`, set at purchase time to
// this user's playAccountId — see RabbleApi.kt's launchBillingFlow), writes
// the shared Subscription table, and acknowledges the purchase only once
// that write has succeeded: an acknowledged-but-unsynced purchase would
// leave Play happy and the user still on Free (security review note, same
// spirit as issue #482's charge-before-plan-change ordering).
//
// The paired POST /api/subscriptions/play/rtdn keeps the row in sync after
// this: renewals, cancellations, grace period, on hold, revoked.

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError, readJson, requireUser } from '@/lib/api';
import { getSubscriptionV2, acknowledgeSubscription, playConfigured, planForProductId, testPurchasesAllowed, GooglePlayConfigError, GooglePlayApiError } from '@/lib/google-play';
import { syncPlaySubscription, getOrCreatePlayAccountId } from '@/lib/subscriptions';
import { allowPlayVerifyCall, recordPlayVerifyFailure } from '@/lib/play-verify-limit';
import { createLogger, correlationIdFromRequest } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// A real Google Play purchase token is a few hundred characters long. Anything
// longer is not a token: it would fail inside the Google call at the transport
// level (a plain Error, not a GooglePlayApiError), so no refusal would ever be
// recorded for it and the slot it spent would buy no back-off. It is rejected
// in POST before it can spend a slot or a call on the shared quota.
const MAX_PURCHASE_TOKEN_LENGTH = 1024;

export async function POST(request: NextRequest): Promise<NextResponse> {
  const log = createLogger({ correlationId: correlationIdFromRequest(request) });
  if (!playConfigured()) {
    return jsonError(503, 'play_disabled', 'Google Play subscriptions are not set up yet.');
  }

  const user = await requireUser();
  if (user instanceof NextResponse) return user;

  const body = await readJson<{ purchaseToken?: unknown }>(request, 'Body must be JSON.');
  if (body instanceof NextResponse) return body;
  if (typeof body.purchaseToken !== 'string' || body.purchaseToken.length === 0) {
    return jsonError(400, 'validation_error', 'purchaseToken is required.');
  }
  const purchaseToken = body.purchaseToken;
  // Reject an oversized token before it spends a slot or a call: it would fail
  // at the transport level inside the Google call, where it records no refusal
  // and the slot it spent buys no back-off.
  if (purchaseToken.length > MAX_PURCHASE_TOKEN_LENGTH) {
    return jsonError(400, 'validation_error', 'purchaseToken is too long.');
  }

  // Each attempt below costs a call on the shared Android Publisher quota,
  // so an account that loops this route is refused before reaching Google.
  if (!(await allowPlayVerifyCall(user.did))) {
    return jsonError(429, 'rate_limited', 'Too many purchase verifications. Please try again later.');
  }

  let subscription;
  try {
    subscription = await getSubscriptionV2(purchaseToken);
  } catch (err) {
    if (err instanceof GooglePlayConfigError) {
      return jsonError(503, 'play_disabled', 'Google Play subscriptions are not set up yet.');
    }
    // Only a token Google says is not a purchase (400/404/410) is junk the
    // buyer is responsible for. A 401/403/429 is a Google-side hiccup (our
    // service account, our rate limit) and a 5xx, a network blip, or a
    // token-mint failure is not the buyer's fault, so none of those are
    // recorded and none feed the back-off or the ceiling.
    if (err instanceof GooglePlayApiError && (err.status === 400 || err.status === 404 || err.status === 410)) {
      await recordPlayVerifyFailure(user.did);
    }
    log.warn('subscriptions.play.verify_failed', { error: err instanceof Error ? err.message : String(err) });
    return jsonError(502, 'play_verification_failed', 'Could not verify this purchase with Google Play.');
  }

  // The only thing tying this purchase token to a did: Play echoes back the
  // obfuscatedAccountId the app set at purchase time. A mismatch (or a
  // purchase made with none set at all) means this token doesn't provably
  // belong to the signed-in user, so it's never synced onto their account
  // (security review, issue #484 — otherwise anyone who obtained someone
  // else's purchase token could attach it to their own plan).
  const accountId = await getOrCreatePlayAccountId(user.did);
  if (subscription.externalAccountIdentifiers?.obfuscatedExternalAccountId !== accountId) {
    // Google accepted the token but it is not this account's: a fleet sharing
    // one token would otherwise never be counted as junk, so record the
    // refusal to feed the back-off and the ceiling.
    await recordPlayVerifyFailure(user.did);
    return jsonError(403, 'purchase_account_mismatch', 'This purchase does not belong to your account.');
  }

  // A licence tester's $0 test purchase is only honoured where this deployment
  // has opted in (GOOGLE_PLAY_ALLOW_TEST_PURCHASES). Refuse it here — rather
  // than let syncPlaySubscription silently drop it — so the app is told the
  // purchase did not grant a plan instead of being told it did (issue #880).
  if (subscription.testPurchase && !testPurchasesAllowed()) {
    await recordPlayVerifyFailure(user.did);
    return jsonError(403, 'test_purchase_not_accepted', 'This test purchase is not accepted on this deployment.');
  }

  const item = subscription.lineItems[0];
  const plan = item?.productId ? planForProductId(item.productId) : null;
  if (!plan) {
    await recordPlayVerifyFailure(user.did);
    return jsonError(400, 'unknown_product', 'This purchase is not for a known plan.');
  }

  await syncPlaySubscription(user.did, purchaseToken, subscription, new Date());

  if (subscription.acknowledgementState !== 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED') {
    await acknowledgeSubscription(purchaseToken, item.productId, process.env);
  }

  return NextResponse.json({ ok: true, plan }, { status: 200 });
}
