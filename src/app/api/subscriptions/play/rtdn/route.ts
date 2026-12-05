// src/app/api/subscriptions/play/rtdn/route.ts
//
// POST /api/subscriptions/play/rtdn?token=...
// Google Play's Real-time Developer Notifications, delivered as a Pub/Sub
// push message (issue #484): renewed, canceled, on hold, in grace period,
// expired, revoked, upgraded, and more. Whatever the notification type, this
// re-fetches the subscription's current state from the Android Publisher
// API and syncs it the same way POST /api/subscriptions/play/verify does —
// the notification payload itself only carries the purchase token, never
// the full state (unlike a Stripe webhook event).
//
// Authenticated by a shared secret in the push subscription's own URL (one
// of the two methods Pub/Sub push supports, alongside OIDC — see Owner
// setup in issue #484): GOOGLE_PLAY_RTDN_TOKEN, set on both this Worker and
// the Pub/Sub push subscription's endpoint URL, so no request lacking it
// (or carrying the wrong value) is ever trusted.
//
// Always 200s once authenticated — including "couldn't resolve a did" or
// "unknown product" — so Pub/Sub never retries a message there is nothing
// more to learn from; only a transport-level failure (can't reach Play)
// risks a redelivery, which is exactly when a retry is wanted.

import { NextResponse, type NextRequest } from 'next/server';
import { getSubscriptionV2, acknowledgeSubscription, GooglePlayConfigError, playConfigured } from '@/lib/google-play';
import { syncPlaySubscription, didForPlayAccountId } from '@/lib/subscriptions';
import { createLogger, correlationIdFromRequest } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface PubSubPushBody {
  message?: { data?: string; messageId?: string; publishTime?: string };
}

interface PlayDeveloperNotification {
  packageName?: string;
  eventTimeMillis?: string;
  subscriptionNotification?: {
    version?: string;
    notificationType?: number;
    purchaseToken?: string;
    subscriptionId?: string;
  };
}

/** Constant-time string compare — no node:crypto on Workers, so no timingSafeEqual either. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function authorized(request: NextRequest, env: Record<string, string | undefined>): boolean {
  const expected = env.GOOGLE_PLAY_RTDN_TOKEN;
  if (!expected) return false;
  const given = request.nextUrl.searchParams.get('token') ?? '';
  return safeEqual(given, expected);
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const log = createLogger({ correlationId: correlationIdFromRequest(request) });

  if (!authorized(request, process.env)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  if (!playConfigured()) {
    return NextResponse.json({ error: 'play_misconfigured' }, { status: 500 });
  }

  let body: PubSubPushBody;
  try {
    body = (await request.json()) as PubSubPushBody;
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }

  const data = body.message?.data;
  if (!data) {
    return NextResponse.json({ ok: true, ignored: 'no_data' }, { status: 200 });
  }

  let notification: PlayDeveloperNotification;
  try {
    notification = JSON.parse(atob(data)) as PlayDeveloperNotification;
  } catch {
    return NextResponse.json({ ok: true, ignored: 'unparseable' }, { status: 200 });
  }

  const purchaseToken = notification.subscriptionNotification?.purchaseToken;
  if (!purchaseToken) {
    return NextResponse.json({ ok: true, ignored: 'not_a_subscription_notification' }, { status: 200 });
  }

  const eventCreatedAt = notification.eventTimeMillis ? new Date(Number(notification.eventTimeMillis)) : new Date();

  let subscription;
  try {
    subscription = await getSubscriptionV2(purchaseToken);
  } catch (err) {
    if (err instanceof GooglePlayConfigError) {
      return NextResponse.json({ error: 'play_misconfigured' }, { status: 500 });
    }
    // Transport failure talking to Play: worth a Pub/Sub retry.
    log.warn('subscriptions.play.rtdn_fetch_failed', { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: 'play_fetch_failed' }, { status: 502 });
  }

  const obfuscatedAccountId = subscription.externalAccountIdentifiers?.obfuscatedExternalAccountId;
  const did = obfuscatedAccountId ? await didForPlayAccountId(obfuscatedAccountId) : null;
  if (!did) {
    log.warn('subscriptions.play.rtdn_unresolved_account', { purchaseToken, notificationType: notification.subscriptionNotification?.notificationType });
    return NextResponse.json({ ok: true, ignored: 'unresolved_account' }, { status: 200 });
  }

  await syncPlaySubscription(did, purchaseToken, subscription, eventCreatedAt);

  // A SUBSCRIPTION_PURCHASED notification (a resubscribe, or an
  // upgrade/downgrade that minted a new token) can reach this route before,
  // or instead of, the app's own POST .../verify call — a dropped
  // connection right after Play hands the app the purchase, a purchase made
  // outside this app session. Play auto-refunds any purchase left
  // unacknowledged for three days, so this is the backstop: acknowledge
  // whenever Play still reports it unacknowledged, the same check
  // POST .../verify makes. A renewal or cancellation never needs this — its
  // token was acknowledged at the original purchase and stays that way — so
  // this is a no-op on every notification but the rare one that needs it.
  const item = subscription.lineItems[0];
  if (subscription.acknowledgementState !== 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED' && item?.productId) {
    try {
      await acknowledgeSubscription(purchaseToken, item.productId, process.env);
    } catch (err) {
      // Worth a Pub/Sub retry, the same as a failed getSubscriptionV2 fetch
      // above — an unacknowledged purchase left this way auto-refunds in
      // three days, and the sync above is idempotent against a redelivery.
      log.warn('subscriptions.play.rtdn_acknowledge_failed', { did, error: err instanceof Error ? err.message : String(err) });
      return NextResponse.json({ error: 'play_acknowledge_failed' }, { status: 502 });
    }
  }

  log.info('subscriptions.play.rtdn_synced', {
    did,
    notificationType: notification.subscriptionNotification?.notificationType,
  });
  return NextResponse.json({ ok: true }, { status: 200 });
}
