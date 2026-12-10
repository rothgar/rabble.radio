// src/lib/subscriptions.ts
//
// Stripe subscriptions for Plus and Pro: Checkout in subscription mode, the
// Customer Portal, and keeping the shared `Subscription` table
// (src/lib/plans.ts#subscriptionPlanFor reads it) in sync with Stripe from
// the webhook (src/app/api/subscriptions/webhook).
// Built on src/lib/payments.ts's fetch-based client, like tips.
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
import { planForProductId, testPurchasesAllowed, type PlaySubscriptionV2 } from '@/lib/google-play';
import type { Plan } from '@/lib/plans';
import type Stripe from 'stripe';

/**
 * Statuses that grant the plan outright (subject to the period-end grace
 * window below): Stripe's "active"/"trialing", and "past_due" too — Stripe
 * keeps retrying a failed renewal on its own schedule and will move the row
 * to "canceled"/"unpaid" (synced by the webhook) once retries are
 * exhausted, so a payment that recovers never needed a downgrade in
 * between. The App Store's "grace_period" belongs here too: Apple already
 * gives it its own `currentPeriodEnd` (the grace window's own boundary, set
 * by `deriveAppStoreStatus`), so it needs no different treatment than
 * "past_due" once that's in place. "billing_retry" does *not* belong here —
 * see `APP_STORE_BILLING_RETRY_GRACE_MS`.
 */
export const ACTIVE_SUBSCRIPTION_STATUSES = ['active', 'trialing', 'past_due', 'grace_period'] as const;

/** Once a row reaches one of these, nothing ever moves it out again — a
 * stale or replayed event for the same Stripe subscription id is noise,
 * never a legitimate resurrection. */
const TERMINAL_SUBSCRIPTION_STATUSES = new Set<string>(['canceled', 'incomplete_expired']);

/** The latest instant within `d`'s own second — Stripe's own event
 * timestamps are whole seconds, but an in-place change
 * (changeSubscriptionPlan's caller) stamps `eventCreatedAt` with
 * `new Date()` (milliseconds), so comparing against `d` itself would weigh
 * a millisecond remainder that was never meaningful and call a same-second
 * event stale. Used only once a same-second tie has already been resolved
 * against a live Stripe read: the reconciling write trusts that read, not
 * either payload, so it may apply to any row up to here. */
function eventCeiling(d: Date): Date {
  return new Date(Math.floor(d.getTime() / 1000) * 1000 + 999);
}

/** The first instant of `d`'s own second. */
function eventFloor(d: Date): Date {
  return new Date(Math.floor(d.getTime() / 1000) * 1000);
}

/** The latest instant strictly before `d`'s own second — Stripe's event
 * timestamps carry only second precision, so two *different* events from
 * the same second arrive with the exact same `eventCreatedAt`: a pass-0
 * guard of `lastEventAt <= eventCreatedAt` would read that equality as an
 * identical redelivery and let whichever lands last win, same-second rows
 * included. Comparing against this instead keeps every same-second row, the
 * exact instant included, out of pass 0, so only a read taken after that
 * write has already lost — never a timestamp equality — can call it a
 * redelivery. */
function beforeEventSecond(d: Date): Date {
  return new Date(eventFloor(d).getTime() - 1);
}

function isUniqueConstraintError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

interface SubscriptionRowData {
  did: string;
  plan: Plan;
  status: string;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  lastEventAt: Date;
}

function sameInstant(a: Date | null, b: Date | null): boolean {
  return (a?.getTime() ?? null) === (b?.getTime() ?? null);
}

/** The row for `externalId`, if any — shared so every re-read in the
 * pass-0 miss investigation below selects the exact same fields. */
function findExistingSubscriptionRow(externalId: string) {
  return prisma.subscription.findFirst({
    where: { provider: 'stripe', externalId },
    select: { plan: true, status: true, currentPeriodEnd: true, cancelAtPeriodEnd: true, lastEventAt: true },
  });
}

/** `create`, or — on losing a unique-constraint race to a row that already
 * exists — one retry of the same guarded `updateMany`, logging only if that
 * retry misses too (a row this delivery must not touch: stale or
 * terminal). Shared by every dead end `syncSubscription`'s guard can reach
 * where the row that beat it is already known to be one this delivery must
 * not touch — a terminal row, or (pass 1, a terminal payload) any row the
 * live guard itself still matches — so each only has to decide whether it's
 * reached one, never how to leave it. A pass-0 miss that turns out to have
 * no row at all investigates a lost create race itself instead of calling
 * this, since that race's winner can be a same-second row no retry of this
 * same guard could ever match. */
async function createOrRetryGuardedUpdate(
  guardedWhere: object,
  data: SubscriptionRowData,
  provider: string,
  externalId: string,
  eventCreatedAt: Date
): Promise<void> {
  try {
    await prisma.subscription.create({ data: { ...data, provider, externalId } });
  } catch (err) {
    if (!isUniqueConstraintError(err)) throw err;
    const retried = await prisma.subscription.updateMany({ where: guardedWhere, data });
    if (retried.count === 0) {
      logger.warn('subscriptions.webhook.ignored_stale_or_terminal_event', {
        stripeSubscriptionId: externalId,
        eventCreatedAt,
      });
    }
  }
}

/** How long an "active"/"trialing"/"past_due" row is still trusted past its
 * own `currentPeriodEnd` before plan resolution stops granting it — a
 * safety net for a webhook that never arrived, not a billing grace period.
 * Stripe itself retries a failed webhook delivery for up to 3 days, so by
 * then a real status change would have landed. */
export const SUBSCRIPTION_GRACE_MS = 3 * 24 * 60 * 60 * 1000;

/** How long an App Store "billing_retry" row is still trusted past its own
 * `currentPeriodEnd` — which, for that status, is the subscription's last
 * *paid* period end, already past once a retry is under way, not a grace
 * boundary like "grace_period"'s. Apple can keep retrying a failed renewal
 * for up to 60 days before giving up and sending its own expiry
 * notification, far longer than `SUBSCRIPTION_GRACE_MS`'s 3-day
 * webhook-delay allowance (a 3-day cutoff here would drop the plan
 * mid-retry on a real, still-live Apple subscription). */
export const APP_STORE_BILLING_RETRY_GRACE_MS = 60 * 24 * 60 * 60 * 1000;

/** The Prisma where-fragment selecting subscription rows that still
 * actively grant their plan right now: an active-ish status and a known
 * expiry still within the grace window past it — "billing_retry" gets its
 * own, longer window instead of `SUBSCRIPTION_GRACE_MS`'s, since its
 * `currentPeriodEnd` is already stale by design (see
 * `APP_STORE_BILLING_RETRY_GRACE_MS`). A row with no period end at all
 * doesn't match either branch — syncSubscription now fills it from the item
 * or, failing that, the subscription itself, so `null` here means neither
 * arrived, and granting indefinitely on that is exactly the unbounded gap
 * this guards against. Shared by plan resolution
 * (src/lib/plans.ts#subscriptionPlanFor) and the checkout route's upgrade
 * decision (activeStripeSubscriptionFor below). */
export function activePlanWhere(now: Date = new Date()) {
  return {
    OR: [
      {
        status: { in: [...ACTIVE_SUBSCRIPTION_STATUSES] },
        currentPeriodEnd: { gte: new Date(now.getTime() - SUBSCRIPTION_GRACE_MS) },
      },
      {
        status: 'billing_retry',
        currentPeriodEnd: { gte: new Date(now.getTime() - APP_STORE_BILLING_RETRY_GRACE_MS) },
      },
    ],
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
 * never changes before the money does — a `create_prorations` upgrade only
 * adds a line item to the *next* invoice, charging nothing now. A downgrade
 * keeps the original, uncharged `create_prorations` behaviour: crediting
 * the difference against a future invoice needs no immediate payment.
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
 * already cancelled.
 *
 * Stripe's own event timestamps are whole seconds and delivery order isn't
 * guaranteed, so two *different* non-terminal events landing in the same
 * second as the row's `lastEventAt` carry the exact same timestamp —
 * `lastEventAt`, an instant equality can't tell apart a redelivery of the
 * row's own event from a conflicting one, so neither ever gets to decide
 * the write by timestamp alone: the guard below matches only a row from
 * strictly before the event's own second, never a same-second row, the
 * exact instant included. A miss there is investigated only after that
 * write has already lost, not before it: a redelivery of the row's own
 * event (its content, not just its timestamp, already matches) needs
 * nothing further, and only a genuine same-second conflict re-fetches the
 * subscription from Stripe and writes that live state.
 *
 * The guard is part of the write itself — a conditional `updateMany` whose
 * `where` re-checks the row's status and `lastEventAt` against the row as
 * it is *at that statement*, not a separate read taken earlier — so two
 * deliveries for the same subscription racing across two isolates can't
 * both pass a staleness check against the same stale snapshot and then
 * both write: D1 still has no transaction, but one `UPDATE ... WHERE ...`
 * is itself a single atomic statement. `updateMany` matching
 * no row is ambiguous between "no row yet", "a same-second tie", "a stale
 * row" and "a terminal row": a miss always reads the row once, after the
 * write has already lost rather than before it, and that read decides
 * which of the four it was. Only "no row yet" and "a terminal row" ever
 * reach `create` — a same-second tie resolves by a Stripe read and pass 1's
 * own guarded write, and a merely stale row breaks with no write at all. A
 * `create` that loses a unique-constraint race means a row exists after
 * all: for pass 1 and a terminal payload, the live guard a retried
 * `updateMany` re-checks already covers whatever row could have beaten it,
 * so that retry alone decides between "no row" (it was just created) and
 * the row having gone terminal in the meantime. A pass-0 miss on a
 * non-terminal payload is different — its own guard is built to *never*
 * match the same-second row a same-second race is won by — so losing that
 * race instead goes around and investigates the row that won it exactly
 * like any other miss: a redelivery is a no-op, a later-second row is
 * dropped as stale, and a genuine same-second tie still resolves by a
 * Stripe read and pass 1's own guarded write.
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

  let sub = subscription;
  for (let pass = 0; pass < 2; pass++) {
    const item = sub.items.data[0];
    const plan = item?.price?.id ? planForPriceId(item.price.id, env) : null;
    if (!plan) {
      logger.warn('subscriptions.webhook.unknown_price', {
        stripeSubscriptionId: sub.id,
        priceId: item?.price?.id,
      });
      return;
    }

    // `current_period_end` lives on the subscription item as of this Stripe
    // API version; a webhook endpoint pinned to an older version sends it on
    // the subscription itself instead.
    const periodEndSeconds =
      item?.current_period_end ??
      (sub as unknown as { current_period_end?: number | null }).current_period_end ??
      null;
    const currentPeriodEnd = periodEndSeconds ? new Date(periodEndSeconds * 1000) : null;

    const data = {
      did,
      plan,
      status: sub.status,
      currentPeriodEnd,
      cancelAtPeriodEnd: sub.cancel_at_period_end,
      lastEventAt: eventCreatedAt,
    };

    // A payload whose own status is terminal always applies, whatever its
    // timestamp: Stripe never resurrects a subscription once it reports
    // canceled/incomplete_expired, so there's no legitimate newer event left
    // for a stale check to protect against — the guard below
    // drops only the "existing row already terminal" half in that case,
    // never the timestamp half. A non-terminal payload's first pass matches
    // only a row from strictly before this event's own second — never a
    // same-second row, the event's exact instant included: two different
    // events from the same second share Stripe's one whole-second
    // timestamp, so an instant equality can't tell a redelivery of this
    // same event from a different, conflicting one. The
    // second pass runs only once a same-second miss has been looked up and
    // resolved against a live Stripe read, so it may apply to any row up to
    // the event's own second.
    const isTerminalPayload = TERMINAL_SUBSCRIPTION_STATUSES.has(sub.status);
    const guardedWhere = {
      provider: 'stripe',
      externalId: sub.id,
      status: { notIn: [...TERMINAL_SUBSCRIPTION_STATUSES] },
      ...(isTerminalPayload
        ? {}
        : {
            OR:
              pass === 0
                ? [{ lastEventAt: null }, { lastEventAt: { lte: beforeEventSecond(eventCreatedAt) } }]
                : [{ lastEventAt: null }, { lastEventAt: { lte: eventCeiling(eventCreatedAt) } }],
          }),
    };

    const applied = await prisma.subscription.updateMany({ where: guardedWhere, data });
    if (applied.count > 0) break;

    if (pass > 0 || isTerminalPayload) {
      await createOrRetryGuardedUpdate(guardedWhere, data, 'stripe', sub.id, eventCreatedAt);
      break;
    }

    // Non-terminal, first pass: the write missed because a row already
    // exists at or after this event's own second, or there's no row at
    // all. A read now — after our own write has already lost, never before
    // it — tells those apart without ever deciding the write itself (a read
    // taken first is exactly what let a stale delivery win by landing its
    // write after a newer one's).
    //
    // What that read finds is not always this event's own second or
    // later, though: a *different*, older delivery's `create` can land in
    // the gap between the `updateMany` above and the read below, or
    // between this delivery's own lost `create` race (below) and the
    // re-read that follows it — either leaves a row from an earlier
    // second, which isn't a same-second tie at all, just the exact row the
    // guarded update above already matches now that it exists. Every row
    // found here is classified by its own second before anything decides
    // what to do with it, instead of assuming it can only be this event's
    // own second or later.
    let existing: Awaited<ReturnType<typeof findExistingSubscriptionRow>> = null;
    let haveRead = false;
    let tieSub: Stripe.Subscription | null = null;
    for (let attempt = 0; ; attempt++) {
      if (attempt >= 5) {
        throw new Error(`subscriptions.webhook: could not resolve ${sub.id} after ${attempt} contending writes`);
      }
      if (!haveRead) {
        existing = await findExistingSubscriptionRow(sub.id);
        haveRead = true;
      }
      if (existing && TERMINAL_SUBSCRIPTION_STATUSES.has(existing.status)) {
        await createOrRetryGuardedUpdate(guardedWhere, data, 'stripe', sub.id, eventCreatedAt);
        break;
      }
      if (!existing) {
        // As far as this read saw, no row exists yet — create it. Losing
        // that race (a unique-constraint conflict) means some other
        // delivery's `create` landed between our read and our own: go
        // around and classify the row that won it like any other one
        // found here, rather than retrying this same guarded update, which
        // by design can't match every row that could have beaten us (a
        // same-second one).
        try {
          await prisma.subscription.create({ data: { ...data, provider: 'stripe', externalId: sub.id } });
          break;
        } catch (err) {
          if (!isUniqueConstraintError(err)) throw err;
          haveRead = false;
          continue;
        }
      }
      // `existing.lastEventAt` can't be null here: the guarded update
      // above (or, on an earlier lap here, its retry below) always matches
      // a `lastEventAt: null` row directly — any row reaching this point
      // already failed one of those.
      const existingSecond = eventFloor(existing.lastEventAt as Date).getTime();
      const eventSecond = eventFloor(eventCreatedAt).getTime();
      if (existingSecond < eventSecond) {
        const appliedEarlier = await prisma.subscription.updateMany({ where: guardedWhere, data });
        if (appliedEarlier.count > 0) break;
        // The row moved again between this read and that write — a
        // different concurrent delivery, not this one. Go around and
        // classify whatever it left behind.
        haveRead = false;
        continue;
      }
      if (existingSecond > eventSecond) {
        // Unambiguously stale: the row already holds a later second's event.
        logger.warn('subscriptions.webhook.ignored_stale_or_terminal_event', {
          stripeSubscriptionId: sub.id,
          eventCreatedAt,
        });
        break;
      }
      // Same second as the row's own event. A redelivery of the very same
      // state needs no Stripe read; anything else is a genuine tie between
      // two different same-second events, resolved only by Stripe's own
      // current state, never by trusting whichever payload this is.
      if (
        existing.plan === plan &&
        existing.status === sub.status &&
        sameInstant(existing.currentPeriodEnd, currentPeriodEnd) &&
        existing.cancelAtPeriodEnd === sub.cancel_at_period_end
      ) {
        break;
      }
      tieSub = await getStripeClient(env).subscriptions.retrieve(sub.id);
      break;
    }
    if (tieSub) {
      sub = tieSub;
      continue;
    }
    break;
  }

  const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer?.id;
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
 * mints a token the row has never seen. A terminal payload (EXPIRED/
 * REVOKED) names its own token unambiguously, so it is applied straight to
 * whichever row currently holds that token (`Subscription_did_play_key`'s
 * partial unique index keeps that to at most one live row per did, but a
 * row written before that index existed, or one still mid-retry below, can
 * still have a stranded sibling) rather than through whichever row a
 * did-based lookup happens to pick — gating it on the wrong row's id
 * dropped the event silently and left the other row granting forever
 * (security audit). A non-terminal payload instead keys on the did, the one
 * thing that is actually invariant for us: a continuation of the row's
 * *current* token (never move out of terminal, never apply an event older
 * than the one already recorded) or a *different* token, a fresh purchase
 * that always supersedes whatever the row held regardless of its status or
 * timestamp.
 */
export async function syncPlaySubscription(
  did: string,
  purchaseToken: string,
  subscription: PlaySubscriptionV2,
  eventCreatedAt: Date,
  env: Record<string, string | undefined> = process.env
): Promise<void> {
  // A licence tester's $0 test purchase only grants a plan where the
  // deployment has opted in (GOOGLE_PLAY_ALLOW_TEST_PURCHASES). Anywhere
  // else it is dropped, so a test purchase can never grant a real plan on a
  // deployment that has not opted in (issue #880) — the same fail-closed
  // discipline as APPLE_ALLOW_SANDBOX for App Store Sandbox transactions.
  if (subscription.testPurchase && !testPurchasesAllowed(env)) {
    logger.warn('subscriptions.play.test_purchase_ignored', { did, purchaseToken, eventCreatedAt });
    return;
  }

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

  let wrote: boolean;
  if (isTerminalPayload) {
    // Applied by token alone — see the function's own doc comment above.
    const row = await prisma.subscription.findFirst({ where: { provider: 'play', externalId: purchaseToken }, select: { id: true } });
    if (!row) {
      try {
        await prisma.subscription.create({ data: { ...data, provider: 'play', externalId: purchaseToken } });
        wrote = true;
      } catch (err) {
        if (!isUniqueConstraintError(err)) throw err;
        // Lost a create race to a concurrent delivery for this exact token.
        const retried = await prisma.subscription.updateMany({ where: { provider: 'play', externalId: purchaseToken, status: notTerminal }, data });
        wrote = retried.count > 0;
      }
    } else {
      const applied = await prisma.subscription.updateMany({ where: { id: row.id, status: notTerminal }, data });
      wrote = applied.count > 0;
    }
    if (!wrote) {
      logger.warn('subscriptions.play.ignored_stale_or_terminal_event', { did, purchaseToken, eventCreatedAt });
    }
  } else {
    const sameTokenContinuation = {
      externalId: purchaseToken,
      status: notTerminal,
      OR: [{ lastEventAt: null }, { lastEventAt: { lte: eventCeiling(eventCreatedAt) } }],
    };

    const existing =
      (await prisma.subscription.findFirst({ where: { did, provider: 'play' }, select: { id: true } })) ??
      (subscription.linkedPurchaseToken
        ? await prisma.subscription.findFirst({ where: { provider: 'play', externalId: subscription.linkedPurchaseToken }, select: { id: true } })
        : null);

    if (!existing) {
      try {
        await prisma.subscription.create({ data: { ...data, provider: 'play', externalId: purchaseToken } });
        wrote = true;
      } catch (err) {
        if (!isUniqueConstraintError(err)) throw err;
        // Lost the create race — either a concurrent delivery for this
        // same token, or (`Subscription_did_play_key`'s partial unique
        // index) a concurrent *first* purchase for this did under a
        // different token, which the did-based lookup above couldn't have
        // seen yet. Re-read whichever row now exists for this did — not an
        // assumption that it's this token's own row — and reconcile
        // against it the same way an already-existing row would be.
        const winner = await prisma.subscription.findFirst({ where: { did, provider: 'play' }, select: { id: true } });
        const applied = winner
          ? await prisma.subscription.updateMany({
              where: { id: winner.id, OR: [sameTokenContinuation, { externalId: { not: purchaseToken } }] },
              data: { ...data, externalId: purchaseToken },
            })
          : { count: 0 };
        wrote = applied.count > 0;
        if (!wrote) {
          logger.warn('subscriptions.play.ignored_stale_or_terminal_event', { did, purchaseToken, eventCreatedAt });
        }
      }
    } else {
      // `id` is this row's one invariant identity; the guard itself
      // re-checks status/externalId/lastEventAt as the DB finds them at
      // write time, not as `existing` found them a moment ago.
      const guardedWhere = { id: existing.id, OR: [sameTokenContinuation, { externalId: { not: purchaseToken } }] };
      const applied = await prisma.subscription.updateMany({ where: guardedWhere, data: { ...data, externalId: purchaseToken } });
      wrote = applied.count > 0;
      if (!wrote) {
        logger.warn('subscriptions.play.ignored_stale_or_terminal_event', { did, purchaseToken, eventCreatedAt });
      }
    }
  }

  // linkedPurchaseToken names the purchase this one replaced — possibly on
  // a *different* did's row (security audit, issue #484): the did-first
  // lookup above only reaches that row when this did has none of its own,
  // so a plan change whose prior token belongs to another account's active
  // row must still retire it here, or that other account keeps granting
  // the plan its replaced token no longer backs until it lapses on its own.
  if (wrote && subscription.linkedPurchaseToken) {
    await prisma.subscription.updateMany({
      where: { provider: 'play', externalId: subscription.linkedPurchaseToken, status: notTerminal },
      data: { status: 'canceled', cancelAtPeriodEnd: true, lastEventAt: eventCreatedAt },
    });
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
