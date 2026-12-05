// src/lib/subscriptions.ts
//
// Stripe subscriptions for Plus and Pro (issue #482): Checkout in
// subscription mode, the Customer Portal, and keeping the shared
// `Subscription` table (src/lib/plans.ts#subscriptionPlanFor reads it) in
// sync with Stripe from the webhook (src/app/api/subscriptions/webhook).
// Built on src/lib/payments.ts's fetch-based client, like tips (issue #260).
//
// syncSubscription trusts the Subscription object it's handed (a
// `customer.subscription.*` event's own payload, or the one
// changeSubscriptionPlan's Stripe call returns) rather than re-fetching —
// Stripe fires that event for every field change on the object, including
// a renewal's invoice.payment_failed flipping it to "past_due". A late or
// retried delivery is still possible, so it also takes the timestamp of
// whichever event produced that object and refuses to let an older one
// overwrite a newer one, and never lets a terminal status (canceled,
// incomplete_expired) be written over.
//
// Configuration (env vars, owner setup — see docs/DEPLOY.md):
//   STRIPE_PRICE_PLUS, STRIPE_PRICE_PRO   Price ids for the monthly Plus/Pro
//                                          prices. Until both are set, the
//                                          Plans page hides Subscribe.
//   STRIPE_SUBSCRIPTIONS_WEBHOOK_SECRET    Signing secret for
//                                          POST /api/subscriptions/webhook
//                                          (its own endpoint, its own secret
//                                          — see src/app/api/tips/webhook
//                                          for the tips one).

import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import { getStripeClient, readEnv, tipsEnabled, PaymentsConfigError } from '@/lib/payments';
import { planForProductId, type PlaySubscriptionV2 } from '@/lib/google-play';
import type { Plan } from '@/lib/plans';
import type Stripe from 'stripe';

/**
 * Stripe subscription statuses that grant the plan: "active"/"trialing"
 * outright, and "past_due" too — Stripe keeps retrying a failed renewal on
 * its own schedule and will move the row to "canceled"/"unpaid" (synced by
 * the webhook) once retries are exhausted, so a payment that recovers never
 * needed a downgrade in between.
 */
export const ACTIVE_SUBSCRIPTION_STATUSES = ['active', 'trialing', 'past_due'] as const;

/** Once a row reaches one of these, nothing ever moves it out again — a
 * stale or replayed event for the same Stripe subscription id is noise,
 * never a legitimate resurrection (security review, issue #482). */
const TERMINAL_SUBSCRIPTION_STATUSES = new Set<string>(['canceled', 'incomplete_expired']);

/** The latest instant within `d`'s own second — Stripe's own event
 * timestamps are whole seconds, but an in-place change
 * (changeSubscriptionPlan's caller) stamps `eventCreatedAt` with
 * `new Date()` (milliseconds), so comparing against `d` itself would weigh
 * a millisecond remainder that was never meaningful and call a same-second
 * event stale. Comparing a stored `lastEventAt` against this ceiling keeps
 * the guard at one-second precision while staying a single parameterized
 * value, so it can ride in the same atomic `updateMany` as the write below
 * (issue #534) instead of needing a computed expression in the query. */
function eventCeiling(d: Date): Date {
  return new Date(Math.floor(d.getTime() / 1000) * 1000 + 999);
}

/** Whether `a` and `b` fall in the same whole second — Stripe's own event
 * timestamps carry only second precision, so two non-terminal events
 * stamped in the same second can't be told apart by timestamp alone
 * (issue #563). */
function sameSecond(a: Date, b: Date): boolean {
  return Math.floor(a.getTime() / 1000) === Math.floor(b.getTime() / 1000);
}

function isUniqueConstraintError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

/** How long an "active"/"trialing"/"past_due" row is still trusted past its
 * own `currentPeriodEnd` before plan resolution stops granting it — a
 * safety net for a webhook that never arrived, not a billing grace period.
 * Stripe itself retries a failed webhook delivery for up to 3 days, so by
 * then a real status change would have landed (security review, issue
 * #482). */
export const SUBSCRIPTION_GRACE_MS = 3 * 24 * 60 * 60 * 1000;

/** The Prisma where-fragment selecting subscription rows that still
 * actively grant their plan right now: an active-ish status and a known
 * expiry still within the grace window past it. A row with no period end
 * at all doesn't match — syncSubscription now fills it from the item or,
 * failing that, the subscription itself, so `null` here means neither
 * arrived, and granting indefinitely on that is exactly the unbounded gap
 * this guards against (issue #534). Shared by plan resolution
 * (src/lib/plans.ts#subscriptionPlanFor) and the checkout route's upgrade
 * decision (activeStripeSubscriptionFor below). */
export function activePlanWhere(now: Date = new Date()) {
  return {
    status: { in: [...ACTIVE_SUBSCRIPTION_STATUSES] },
    currentPeriodEnd: { gte: new Date(now.getTime() - SUBSCRIPTION_GRACE_MS) },
  };
}

/** Whether STRIPE_SECRET_KEY and both price ids are configured; the Plans
 * page hides Subscribe buttons until this is true (owner setup). */
export function subscriptionsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return tipsEnabled(env) && Boolean(priceIdForPlan('plus', env)) && Boolean(priceIdForPlan('pro', env));
}

function priceEnvVar(plan: Plan): string | null {
  if (plan === 'plus') return 'STRIPE_PRICE_PLUS';
  if (plan === 'pro') return 'STRIPE_PRICE_PRO';
  return null;
}

export function priceIdForPlan(plan: Plan, env: Record<string, string | undefined> = process.env): string | null {
  const envVar = priceEnvVar(plan);
  if (!envVar) return null;
  return readEnv(envVar, env) ?? null;
}

function planForPriceId(priceId: string, env: Record<string, string | undefined>): Plan | null {
  if (priceId === priceIdForPlan('plus', env)) return 'plus';
  if (priceId === priceIdForPlan('pro', env)) return 'pro';
  return null;
}

export interface CreateSubscriptionCheckoutInput {
  did: string;
  plan: Plan;
  /** The user's existing Stripe customer id, so a second subscription reuses it. */
  customerId: string | null;
  successUrl: string;
  cancelUrl: string;
}

/** Create the Stripe Checkout session a listener is redirected to for a new subscription. */
export async function createSubscriptionCheckoutSession(
  input: CreateSubscriptionCheckoutInput,
  env: Record<string, string | undefined> = process.env
): Promise<{ id: string; url: string }> {
  const priceId = priceIdForPlan(input.plan, env);
  if (!priceId) {
    throw new PaymentsConfigError(`No Stripe price configured for plan "${input.plan}".`);
  }
  const stripe = getStripeClient(env);
  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    line_items: [{ price: priceId, quantity: 1 }],
    client_reference_id: input.did,
    ...(input.customerId ? { customer: input.customerId } : {}),
    subscription_data: { metadata: { did: input.did } },
    metadata: { did: input.did, plan: input.plan },
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
  });
  if (!session.url) {
    throw new PaymentsConfigError('Stripe did not return a Checkout URL.');
  }
  return { id: session.id, url: session.url };
}

/**
 * Change an existing Stripe subscription's price in place — a Plus
 * subscriber upgrading to Pro (or back down) never starts a second
 * subscription. Returns the updated subscription so the caller can sync it
 * locally right away, without waiting on the webhook.
 *
 * An upgrade (to the only higher-ranked subscribable plan, "pro") invoices
 * and charges the prorated difference immediately
 * (`payment_behavior: 'error_if_incomplete'`): if that charge fails, this
 * call throws and the subscription's price is left unchanged, so the plan
 * never changes before the money does (security review, issue #482 — a
 * `create_prorations` upgrade only adds a line item to the *next* invoice,
 * charging nothing now). A downgrade keeps the original, uncharged
 * `create_prorations` behaviour: crediting the difference against a future
 * invoice needs no immediate payment.
 */
export async function changeSubscriptionPlan(
  stripeSubscriptionId: string,
  plan: Plan,
  env: Record<string, string | undefined> = process.env
): Promise<Stripe.Subscription> {
  const priceId = priceIdForPlan(plan, env);
  if (!priceId) {
    throw new PaymentsConfigError(`No Stripe price configured for plan "${plan}".`);
  }
  const stripe = getStripeClient(env);
  const current = await stripe.subscriptions.retrieve(stripeSubscriptionId);
  const item = current.items.data[0];
  if (!item) {
    throw new PaymentsConfigError(`Stripe subscription ${stripeSubscriptionId} has no items.`);
  }
  const currentPlan = item.price?.id ? planForPriceId(item.price.id, env) : null;
  // Only "plus" and "pro" are ever subscribable (GIFTABLE_PLANS), so "pro"
  // is the only upgrade target; anything else here is a downgrade (or an
  // unrecognized current price, treated cautiously as an upgrade).
  const isUpgrade = currentPlan === null || (currentPlan !== plan && plan === 'pro');
  return stripe.subscriptions.update(stripeSubscriptionId, {
    items: [{ id: item.id, price: priceId }],
    ...(isUpgrade
      ? { proration_behavior: 'always_invoice', payment_behavior: 'error_if_incomplete' }
      : { proration_behavior: 'create_prorations' }),
  });
}

/** Open the Stripe Customer Portal (cancel, change plan, card, invoices) for an existing customer. */
export async function createCustomerPortalSession(
  stripeCustomerId: string,
  returnUrl: string,
  env: Record<string, string | undefined> = process.env
): Promise<{ url: string }> {
  const stripe = getStripeClient(env);
  const session = await stripe.billingPortal.sessions.create({
    customer: stripeCustomerId,
    return_url: returnUrl,
  });
  return { url: session.url };
}

/** The did a Stripe subscription belongs to, carried in its metadata since it has no did of its own. */
function didFromSubscription(subscription: Stripe.Subscription): string | null {
  const did = subscription.metadata?.did;
  return typeof did === 'string' && did.length > 0 ? did : null;
}

/**
 * Write the shared `Subscription` table from a Stripe Subscription object —
 * its *current* state, not a delta, so redelivered or reordered events
 * converge on the same row instead of compounding: call it with the
 * object a `customer.subscription.*` event already carries, or the one
 * `changeSubscriptionPlan`'s own Stripe call returns. Ordinarily never
 * fetches Stripe itself, so this (unlike creating a Checkout session) is
 * exercisable without network access to Stripe — except the same-second
 * tie below, which by definition can't be resolved from the payload alone.
 *
 * `eventCreatedAt` is when whatever produced `subscription` actually
 * happened — the webhook event's own `created`, or "now" for a direct
 * Stripe API response — not when this function runs. A late or retried
 * delivery older than the row's own last-applied timestamp is skipped, and
 * once a row reaches a terminal status it is never written again, so a
 * stale "active" event can't resurrect a plan Stripe (or a newer event)
 * already cancelled (security review, issue #482).
 *
 * Stripe's own event timestamps are whole seconds and delivery order isn't
 * guaranteed, so two non-terminal events landing in the same second as the
 * row's `lastEventAt` can't be told apart by timestamp: whichever is
 * delivered last would otherwise win regardless of which is actually
 * newer. When that happens and the two disagree on plan or status, this
 * re-fetches the subscription from Stripe and writes that live state
 * instead of trusting either payload's arrival order (issue #563). That
 * read is advisory, not the guard: the write below is still the single
 * conditional `updateMany` that decides whether anything actually applies.
 *
 * The guard is part of the write itself — a conditional `updateMany` whose
 * `where` re-checks the row's status and `lastEventAt` against the row as
 * it is *at that statement*, not a separate read taken earlier — so two
 * deliveries for the same subscription racing across two isolates can't
 * both pass a staleness check against the same stale snapshot and then
 * both write: D1 still has no transaction, but one `UPDATE ... WHERE ...`
 * is itself a single atomic statement (issue #534). `updateMany` matching
 * no row is ambiguous between "no row yet" and "a row that failed the
 * guard", so a miss always tries `create` next; a `create` that loses a
 * unique-constraint race to a concurrent first delivery means the row now
 * exists, and the guarded update is retried against it.
 */
export async function syncSubscription(
  subscription: Stripe.Subscription,
  eventCreatedAt: Date,
  env: Record<string, string | undefined> = process.env
): Promise<void> {
  const did = didFromSubscription(subscription);
  if (!did) {
    logger.warn('subscriptions.webhook.no_did', { stripeSubscriptionId: subscription.id });
    return;
  }

  if (!TERMINAL_SUBSCRIPTION_STATUSES.has(subscription.status)) {
    const incomingItem = subscription.items.data[0];
    const incomingPlan = incomingItem?.price?.id ? planForPriceId(incomingItem.price.id, env) : null;
    const existing = await prisma.subscription.findFirst({
      where: { provider: 'stripe', externalId: subscription.id },
      select: { plan: true, status: true, lastEventAt: true },
    });
    if (
      existing &&
      !TERMINAL_SUBSCRIPTION_STATUSES.has(existing.status) &&
      existing.lastEventAt &&
      sameSecond(existing.lastEventAt, eventCreatedAt) &&
      (existing.plan !== incomingPlan || existing.status !== subscription.status)
    ) {
      subscription = await getStripeClient(env).subscriptions.retrieve(subscription.id);
    }
  }

  const item = subscription.items.data[0];
  const plan = item?.price?.id ? planForPriceId(item.price.id, env) : null;
  if (!plan) {
    logger.warn('subscriptions.webhook.unknown_price', {
      stripeSubscriptionId: subscription.id,
      priceId: item?.price?.id,
    });
    return;
  }

  // `current_period_end` lives on the subscription item as of this Stripe
  // API version; a webhook endpoint pinned to an older version sends it on
  // the subscription itself instead (issue #534).
  const periodEndSeconds =
    item?.current_period_end ??
    (subscription as unknown as { current_period_end?: number | null }).current_period_end ??
    null;
  const currentPeriodEnd = periodEndSeconds ? new Date(periodEndSeconds * 1000) : null;

  const data = {
    did,
    plan,
    status: subscription.status,
    currentPeriodEnd,
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    lastEventAt: eventCreatedAt,
  };

  // A payload whose own status is terminal always applies, whatever its
  // timestamp: Stripe never resurrects a subscription once it reports
  // canceled/incomplete_expired, so there's no legitimate newer event left
  // for a stale check to protect against (issue #534) — the guard below
  // drops only the "existing row already terminal" half in that case, never
  // the timestamp half.
  const isTerminalPayload = TERMINAL_SUBSCRIPTION_STATUSES.has(subscription.status);
  const guardedWhere = {
    provider: 'stripe',
    externalId: subscription.id,
    status: { notIn: [...TERMINAL_SUBSCRIPTION_STATUSES] },
    ...(isTerminalPayload
      ? {}
      : { OR: [{ lastEventAt: null }, { lastEventAt: { lte: eventCeiling(eventCreatedAt) } }] }),
  };

  const applied = await prisma.subscription.updateMany({ where: guardedWhere, data });
  if (applied.count === 0) {
    try {
      await prisma.subscription.create({ data: { ...data, provider: 'stripe', externalId: subscription.id } });
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err;
      const retried = await prisma.subscription.updateMany({ where: guardedWhere, data });
      if (retried.count === 0) {
        logger.warn('subscriptions.webhook.ignored_stale_or_terminal_event', {
          stripeSubscriptionId: subscription.id,
          eventCreatedAt,
        });
      }
    }
  }

  const customerId = typeof subscription.customer === 'string' ? subscription.customer : subscription.customer?.id;
  if (customerId) await saveStripeCustomerId(did, customerId);
}

/** Save a Stripe customer id against a user, once — never overwrites an existing one. */
export async function saveStripeCustomerId(did: string, stripeCustomerId: string): Promise<void> {
  await prisma.user.updateMany({ where: { did, stripeCustomerId: null }, data: { stripeCustomerId } });
}

/** The user's active Stripe subscription row, if any — the Plans page and
 * the checkout route's upgrade-in-place path both need this. */
export async function activeStripeSubscriptionFor(did: string, now: Date = new Date()) {
  return prisma.subscription.findFirst({
    where: { did, provider: 'stripe', ...activePlanWhere(now) },
  });
}

/** Whether this user has ever completed a Stripe Checkout — the Plans page
 * shows "Manage subscription" once true, even if they later cancelled. */
export async function stripeCustomerIdFor(did: string): Promise<string | null> {
  const user = await prisma.user.findUnique({ where: { did }, select: { stripeCustomerId: true } });
  return user?.stripeCustomerId ?? null;
}

// --- Google Play (issue #484) ---
//
// The Subscription table above is already generic across providers; only
// the write path differs. Play has no single invariant subscription id to
// key a row on the way Stripe's `sub_...` id does: an upgrade or downgrade
// mints a *new* purchase token, linked to the old one only by the response's
// own `linkedPurchaseToken`. Rather than walking that chain back (it only
// ever names the immediately prior token, not the original one, so it can't
// be followed more than one hop without re-querying Play for each prior
// token), syncPlaySubscription keys on the one thing that is actually
// invariant for us: the did itself, via the one Play row we already have for
// it. A brand new purchase has no such row yet and falls back to
// `linkedPurchaseToken` (reached only if the did-based lookup misses, e.g. a
// purchase made before the did was ever recorded against a row) before
// finally starting a fresh one.

/** Google Play's own subscriptionState values that still grant the plan —
 * "canceled" here means auto-renew turned off but not yet expired, which
 * (like Stripe's cancel_at_period_end) keeps granting until the period
 * actually ends; that distinction rides on `cancelAtPeriodEnd`, not `status`. */
const PLAY_GRANTING_STATES = new Set(['SUBSCRIPTION_STATE_ACTIVE', 'SUBSCRIPTION_STATE_CANCELED']);

/** Map a Play `subscriptionState` onto the same normalized `status` strings
 * `activePlanWhere`/`ACTIVE_SUBSCRIPTION_STATUSES`/`TERMINAL_SUBSCRIPTION_STATUSES`
 * already check, generic across providers. */
function mapPlayState(state: string): string {
  if (PLAY_GRANTING_STATES.has(state)) return 'active';
  if (state === 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD') return 'past_due';
  if (state === 'SUBSCRIPTION_STATE_ON_HOLD') return 'unpaid';
  if (state === 'SUBSCRIPTION_STATE_PAUSED') return 'paused';
  // Expired/revoked are both terminal the same way Stripe's "canceled" is:
  // TERMINAL_SUBSCRIPTION_STATUSES already refuses to move a row out of it.
  if (state === 'SUBSCRIPTION_STATE_EXPIRED' || state === 'SUBSCRIPTION_STATE_REVOKED') return 'canceled';
  return 'incomplete';
}

/**
 * Write the shared `Subscription` table from a verified Play
 * `subscriptionsv2.get` response — its *current* state, not a delta, the
 * same discipline as `syncSubscription`. Called from both the purchase
 * verification route (right after a purchase) and the RTDN route (which
 * re-fetches this same response for every notification, whatever its type,
 * rather than trying to interpret the notification payload itself).
 *
 * Idempotent and ordered the same way `syncSubscription` is, and for the
 * same reason the REVIEW.md note on that function gives: the guard is
 * folded into the `where` of a conditional `updateMany`, not a prior read,
 * so two concurrent deliveries (a verify racing an RTDN, or two RTDNs)
 * can't both read the row before either writes and both pass the guard
 * against the same pre-write snapshot.
 *
 * Unlike Stripe's one-subscription-id-forever, a Play row is *reused*
 * across a did's sequential purchases — re-subscribing after a lapse, or an
 * upgrade/downgrade the linkedPurchaseToken lookup below didn't catch,
 * mints a token the row has never seen. So the guard has two shapes: a
 * continuation of the row's *current* token (never move out of terminal,
 * never apply an event older than the one already recorded, except a
 * terminal payload which always applies the same way Stripe's does) or a
 * *different* token with a non-terminal payload, a fresh purchase that
 * always supersedes whatever the row held regardless of its status or
 * timestamp. A terminal payload naming a token the row has already moved
 * past (a late EXPIRED/REVOKED for the one it replaced) has no matching
 * branch and is correctly dropped.
 */
export async function syncPlaySubscription(
  did: string,
  purchaseToken: string,
  subscription: PlaySubscriptionV2,
  eventCreatedAt: Date,
  env: Record<string, string | undefined> = process.env
): Promise<void> {
  const item = subscription.lineItems[0];
  const plan = item?.productId ? planForProductId(item.productId, env) : null;
  if (!plan) {
    logger.warn('subscriptions.play.unknown_product', { purchaseToken, productId: item?.productId });
    return;
  }

  const status = mapPlayState(subscription.subscriptionState);
  const currentPeriodEnd = item?.expiryTime ? new Date(item.expiryTime) : null;
  const cancelAtPeriodEnd =
    subscription.subscriptionState === 'SUBSCRIPTION_STATE_CANCELED' ||
    item?.autoRenewingPlan?.autoRenewEnabled === false;

  const data = {
    did,
    plan,
    status,
    currentPeriodEnd,
    cancelAtPeriodEnd,
    lastEventAt: eventCreatedAt,
  };

  const isTerminalPayload = TERMINAL_SUBSCRIPTION_STATUSES.has(status);
  const notTerminal = { notIn: [...TERMINAL_SUBSCRIPTION_STATUSES] };
  const sameTokenContinuation = {
    externalId: purchaseToken,
    status: notTerminal,
    ...(isTerminalPayload
      ? {}
      : { OR: [{ lastEventAt: null }, { lastEventAt: { lte: eventCeiling(eventCreatedAt) } }] }),
  };

  const existing =
    (await prisma.subscription.findFirst({ where: { did, provider: 'play' }, select: { id: true } })) ??
    (subscription.linkedPurchaseToken
      ? await prisma.subscription.findFirst({ where: { provider: 'play', externalId: subscription.linkedPurchaseToken }, select: { id: true } })
      : null);

  if (!existing) {
    try {
      await prisma.subscription.create({ data: { ...data, provider: 'play', externalId: purchaseToken } });
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err;
      // Lost a create race to a concurrent delivery for the same token; the
      // row exists now (with that same token), so the same-token branch
      // alone covers it.
      const retried = await prisma.subscription.updateMany({ where: { did, provider: 'play', ...sameTokenContinuation }, data });
      if (retried.count === 0) {
        logger.warn('subscriptions.play.ignored_stale_or_terminal_event', { did, purchaseToken, eventCreatedAt });
      }
    }
    return;
  }

  // `id` is this row's one invariant identity; the guard itself re-checks
  // status/externalId/lastEventAt as the DB finds them at write time, not
  // as `existing` found them a moment ago.
  const guardedWhere = isTerminalPayload
    ? { id: existing.id, ...sameTokenContinuation }
    : { id: existing.id, OR: [sameTokenContinuation, { externalId: { not: purchaseToken } }] };

  const applied = await prisma.subscription.updateMany({ where: guardedWhere, data: { ...data, externalId: purchaseToken } });
  if (applied.count === 0) {
    logger.warn('subscriptions.play.ignored_stale_or_terminal_event', { did, purchaseToken, eventCreatedAt });
  }
}

/** This user's Play "obfuscated account id" (issue #484), minted lazily the
 * first time it's needed (GET /api/me) and reused forever after — the app
 * sends it as `obfuscatedAccountId` on every purchase, and the verification
 * and RTDN routes read it back out of Play's response to find the did. */
export async function getOrCreatePlayAccountId(did: string): Promise<string> {
  const user = await prisma.user.findUnique({ where: { did }, select: { playAccountId: true } });
  if (user?.playAccountId) return user.playAccountId;

  // Claim-not-overwrite (REVIEW.md's src/lib/feed-token.ts note): two
  // concurrent first-mints for the same did (two tabs, app plus web) must
  // not let the second `update` silently clobber the first — that would
  // strand a purchase made with the loser's id, since /verify's
  // obfuscatedAccountId check and the RTDN route's didForPlayAccountId
  // lookup would both then fail to resolve it.
  const id = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
  const claimed = await prisma.user.updateMany({ where: { did, playAccountId: null }, data: { playAccountId: id } });
  if (claimed.count > 0) return id;

  const winner = await prisma.user.findUnique({ where: { did }, select: { playAccountId: true } });
  return winner?.playAccountId ?? id;
}

/** The did behind a Play obfuscated account id, or null if it names no one. */
export async function didForPlayAccountId(playAccountId: string): Promise<string | null> {
  const user = await prisma.user.findFirst({ where: { playAccountId }, select: { did: true } });
  return user?.did ?? null;
}
