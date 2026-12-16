// src/lib/push.ts
//
// Web Push (RFC 8030/8291/8292) from the Worker. Browsers hand us a
// PushSubscription (endpoint + keys) which we store per user; when a show a
// user asked about goes on air we encrypt a small JSON payload and POST it
// to the browser vendor's push service. Delivery works with the site closed
// on Android Chrome and desktop browsers, and on iOS for home-screen
// installs. VAPID keys come from VAPID_PUBLIC_KEY / VAPID_SUBJECT (vars) and
// VAPID_PRIVATE_KEY (secret).

import { buildPushPayload, type PushSubscription as WirePushSubscription } from '@block65/webcrypto-web-push';
import { getTranslations } from 'next-intl/server';
import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import { canJoinRestrictedSpaceBatched, isRestrictedAudience } from '@/lib/audience';
import { resetHostFollowNotifications } from '@/lib/host-follows';
import { resetShowFollowNotifications } from '@/lib/show-follows';
import { getPresentIdentities } from '@/lib/follows';
import { chunk, BIND_CHUNK_SIZE } from '@/lib/bind-limit';
import { fcmConfigured, sendFcmMessage, type DevicePlatform } from '@/lib/fcm';
import { DEFAULT_LOCALE, SUPPORTED_LOCALES, type Locale } from '@/lib/locale';
import { getUserLocales } from '@/lib/users';

export type PushPayload = {
  title: string;
  body: string;
  url: string;
  showId?: string;
  tag?: string;
};

export interface SubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  expirationTime?: number | null;
}

export class PushValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PushValidationError';
  }
}

/** Drop a subscription after this many consecutive failures. */
export const PUSH_MAX_FAILURES = 5;

export function vapidConfig(env: Record<string, string | undefined> = process.env): {
  subject: string;
  publicKey: string;
  privateKey: string;
} | null {
  const subject = env.VAPID_SUBJECT;
  const publicKey = env.VAPID_PUBLIC_KEY;
  const privateKey = env.VAPID_PRIVATE_KEY;
  if (!subject || !publicKey || !privateKey) return null;
  return { subject, publicKey, privateKey };
}

export function vapidPublicKey(env: Record<string, string | undefined> = process.env): string | null {
  return env.VAPID_PUBLIC_KEY ?? null;
}

export function parseSubscription(input: unknown): SubscriptionInput {
  const o = (input ?? {}) as { endpoint?: unknown; keys?: unknown; expirationTime?: unknown };
  if (typeof o.endpoint !== 'string' || !o.endpoint.startsWith('https://')) {
    throw new PushValidationError('endpoint must be an https URL.');
  }
  const keys = (o.keys ?? {}) as { p256dh?: unknown; auth?: unknown };
  if (typeof keys.p256dh !== 'string' || !keys.p256dh || typeof keys.auth !== 'string' || !keys.auth) {
    throw new PushValidationError('keys.p256dh and keys.auth are required.');
  }
  return {
    endpoint: o.endpoint,
    keys: { p256dh: keys.p256dh, auth: keys.auth },
    expirationTime: typeof o.expirationTime === 'number' ? o.expirationTime : null,
  };
}

/** Most browser subscriptions one account may hold; devices come and go, so be generous but bounded. */
export const MAX_SUBSCRIPTIONS_PER_USER = 20;

/** Store (or re-own) a browser subscription for a user. */
export async function saveSubscription(
  did: string,
  sub: SubscriptionInput,
  userAgent: string | null
): Promise<{ id: string }> {
  const existing = await prisma.pushSubscription.findUnique({
    where: { endpoint: sub.endpoint },
    select: { did: true },
  });
  if (existing?.did !== did && (await countSubscriptions(did)) >= MAX_SUBSCRIPTIONS_PER_USER) {
    throw new PushValidationError(
      `At most ${MAX_SUBSCRIPTIONS_PER_USER} push subscriptions per account.`
    );
  }
  const row = await prisma.pushSubscription.upsert({
    where: { endpoint: sub.endpoint },
    create: { did, endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, userAgent },
    update: { did, p256dh: sub.keys.p256dh, auth: sub.keys.auth, userAgent, failures: 0 },
    select: { id: true },
  });
  return row;
}

export async function removeSubscription(did: string, endpoint: string): Promise<number> {
  const res = await prisma.pushSubscription.deleteMany({ where: { did, endpoint } });
  return res.count;
}

export async function countSubscriptions(did: string): Promise<number> {
  return prisma.pushSubscription.count({ where: { did } });
}

export interface DeviceTokenInput {
  token: string;
  platform: DevicePlatform;
  appVersion?: string | null;
}

/** FCM registration tokens run a few hundred bytes; this is generous headroom, not a real-world length. */
const DEVICE_TOKEN_MAX = 4096;
/** Same cap as the `appVersion` field saveFeedback (src/lib/feedback.ts) and POST /api/crashes already clamp to. */
const APP_VERSION_MAX = 100;

export function parseDeviceToken(input: unknown): DeviceTokenInput {
  const o = (input ?? {}) as { token?: unknown; platform?: unknown; appVersion?: unknown };
  if (typeof o.token !== 'string' || !o.token) {
    throw new PushValidationError('token is required.');
  }
  if (o.token.length > DEVICE_TOKEN_MAX) {
    throw new PushValidationError(`token must be at most ${DEVICE_TOKEN_MAX} characters.`);
  }
  if (o.platform !== 'android' && o.platform !== 'ios') {
    throw new PushValidationError('platform must be "android" or "ios".');
  }
  const appVersion = typeof o.appVersion === 'string' ? o.appVersion.trim().slice(0, APP_VERSION_MAX) : '';
  return {
    token: o.token,
    platform: o.platform,
    appVersion: appVersion || null,
  };
}

/** Most device tokens one account may hold — same cap as browser subscriptions. */
export const MAX_DEVICE_TOKENS_PER_USER = MAX_SUBSCRIPTIONS_PER_USER;

/** Store (or re-own) an FCM device token for a user. */
export async function saveDeviceToken(did: string, input: DeviceTokenInput): Promise<{ id: string }> {
  const existing = await prisma.deviceToken.findUnique({
    where: { token: input.token },
    select: { did: true },
  });
  if (existing?.did !== did && (await countDeviceTokens(did)) >= MAX_DEVICE_TOKENS_PER_USER) {
    throw new PushValidationError(`At most ${MAX_DEVICE_TOKENS_PER_USER} device tokens per account.`);
  }
  const row = await prisma.deviceToken.upsert({
    where: { token: input.token },
    create: { did, token: input.token, platform: input.platform, appVersion: input.appVersion },
    update: { did, platform: input.platform, appVersion: input.appVersion, failures: 0 },
    select: { id: true },
  });
  return row;
}

export async function removeDeviceToken(did: string, token: string): Promise<number> {
  const res = await prisma.deviceToken.deleteMany({ where: { did, token } });
  return res.count;
}

export async function countDeviceTokens(did: string): Promise<number> {
  return prisma.deviceToken.count({ where: { did } });
}

interface StoredSubscription {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  failures: number;
}

/** Send one message to one subscription. Returns true on acceptance. */
export async function sendToSubscription(
  sub: StoredSubscription,
  payload: PushPayload,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<boolean> {
  const vapid = vapidConfig(env);
  if (!vapid) return false;
  const wire: WirePushSubscription = {
    endpoint: sub.endpoint,
    expirationTime: null,
    keys: { p256dh: sub.p256dh, auth: sub.auth },
  };
  try {
    const request = await buildPushPayload(
      { data: payload, options: { ttl: 60 * 60, urgency: 'high', topic: payload.tag?.slice(0, 32) } },
      wire,
      vapid
    );
    const res = await fetchImpl(sub.endpoint, request);
    if (res.status === 404 || res.status === 410) {
      // The browser unsubscribed; forget it.
      await prisma.pushSubscription.deleteMany({ where: { id: sub.id } }).catch(() => undefined);
      return false;
    }
    if (!res.ok) {
      await bumpFailure(sub);
      logger.warn('push.rejected', { id: sub.id, status: res.status });
      return false;
    }
    await prisma.pushSubscription
      .update({ where: { id: sub.id }, data: { failures: 0, lastUsedAt: new Date() } })
      .catch(() => undefined);
    return true;
  } catch (err) {
    await bumpFailure(sub);
    logger.warn('push.send_failed', { id: sub.id, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

async function bumpFailure(sub: StoredSubscription): Promise<void> {
  const failures = sub.failures + 1;
  if (failures >= PUSH_MAX_FAILURES) {
    await prisma.pushSubscription.deleteMany({ where: { id: sub.id } }).catch(() => undefined);
    return;
  }
  await prisma.pushSubscription
    .update({ where: { id: sub.id }, data: { failures } })
    .catch(() => undefined);
}

interface StoredDeviceToken {
  id: string;
  token: string;
  platform: DevicePlatform;
  failures: number;
}

/** Send one message to one device. Returns true on acceptance. */
export async function sendToDevice(
  dev: StoredDeviceToken,
  payload: PushPayload,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<boolean> {
  if (!fcmConfigured(env)) return false;
  const outcome = await sendFcmMessage({ token: dev.token, platform: dev.platform }, payload, env, fetchImpl);
  if (outcome === 'unregistered') {
    await prisma.deviceToken.deleteMany({ where: { id: dev.id } }).catch(() => undefined);
    return false;
  }
  if (outcome === 'failed') {
    await bumpDeviceFailure(dev);
    return false;
  }
  await prisma.deviceToken
    .update({ where: { id: dev.id }, data: { failures: 0, lastUsedAt: new Date() } })
    .catch(() => undefined);
  return true;
}

async function bumpDeviceFailure(dev: StoredDeviceToken): Promise<void> {
  const failures = dev.failures + 1;
  if (failures >= PUSH_MAX_FAILURES) {
    await prisma.deviceToken.deleteMany({ where: { id: dev.id } }).catch(() => undefined);
    return;
  }
  await prisma.deviceToken.update({ where: { id: dev.id }, data: { failures } }).catch(() => undefined);
}

/** Send to every browser and device a user registered. Returns how many accepted. */
export async function sendPushToUser(
  did: string,
  payload: PushPayload,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<number> {
  const [subs, devices] = await Promise.all([
    prisma.pushSubscription.findMany({
      where: { did },
      select: { id: true, endpoint: true, p256dh: true, auth: true, failures: true },
    }),
    prisma.deviceToken.findMany({
      where: { did },
      select: { id: true, token: true, platform: true, failures: true },
    }),
  ]);
  const results = await Promise.all([
    ...subs.map((s) => sendToSubscription(s, payload, env, fetchImpl)),
    ...devices.map((d) =>
      sendToDevice({ ...d, platform: d.platform as DevicePlatform }, payload, env, fetchImpl)
    ),
  ]);
  return results.filter(Boolean).length;
}

type OnAirText = Pick<PushPayload, 'title' | 'body'>;

/**
 * Builds one notification text per supported locale (issue #500) — every
 * recipient's own stored locale (src/lib/users.ts#getUserLocales) picks
 * which one they get, so this never does per-recipient translation work: at
 * most `SUPPORTED_LOCALES.length` calls into next-intl regardless of how
 * many people are in the fan-out.
 */
export async function onAirTextByLocale(
  build: (t: Awaited<ReturnType<typeof getTranslations>>) => OnAirText
) {
  const entries = await Promise.all(
    SUPPORTED_LOCALES.map(async (locale) => {
      const t = await getTranslations({ locale, namespace: 'Push' });
      return [locale, build(t)] as const;
    })
  );
  return new Map<Locale, OnAirText>(entries);
}

/**
 * Narrow a fan-out's recipients to those who can still access the show
 * (issue #722): a reminder or follow can predate the host blocking the
 * listener or restricting the show, so re-check at send time. Mirrors the
 * shared gate in src/lib/space-access.ts, inlined here (and reading
 * `stageBlock` directly) to avoid a circular import with stage.ts, which
 * imports push.ts.
 *
 * The audience gate itself runs batched (issue #756): one invite-list query
 * and one host-follow-list fetch for the whole fan-out, with the
 * per-recipient "followers" lookups concurrency-capped, instead of one
 * awaited round-trip per recipient inside the awaited go-live request.
 */
export async function filterAccessibleRecipients(
  space: { id: string; hostId: string; audience: string },
  recipients: { did: string }[]
): Promise<{ did: string }[]> {
  const blockedRows = await prisma.stageBlock.findMany({
    where: { spaceId: space.id },
    select: { identity: true },
  });
  const blocked = new Set(blockedRows.map((b) => b.identity));
  const candidates = recipients.filter((r) => r.did !== space.hostId && !blocked.has(r.did));
  const accessible =
    candidates.length > 0 && isRestrictedAudience(space.audience)
      ? await canJoinRestrictedSpaceBatched(space, candidates.map((r) => r.did))
      : new Set(candidates.map((r) => r.did));
  return recipients.filter((r) => r.did === space.hostId || accessible.has(r.did));
}

/**
 * A show went on air: push to everyone with a reminder on it and mark those
 * reminders notified so the polling clients don't repeat the alert.
 * Best-effort; never throws.
 */
export async function pushRemindersOnAir(
  space: {
    id: string;
    title: string;
    hostId: string;
    audience: string;
    host: { handle: string; displayName?: string | null };
  },
  origin: string,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<{ users: number; delivered: number }> {
  try {
    const allReminders = await prisma.showReminder.findMany({
      where: { spaceId: space.id, notifiedAt: null },
      select: { did: true },
    });
    if (allReminders.length === 0) return { users: 0, delivered: 0 };
    const reminders = await filterAccessibleRecipients(space, allReminders);
    if (reminders.length === 0) return { users: 0, delivered: 0 };
    const hostName = space.host.displayName?.trim() || `@${space.host.handle}`;
    const url = `${origin}/show/${encodeURIComponent(space.id)}`;
    const tag = `rabble-${space.id}`;
    const [locales, textByLocale] = await Promise.all([
      getUserLocales(reminders.map((r) => r.did)),
      onAirTextByLocale((t) => ({
        title: t('showOnAirTitle', { title: space.title }),
        body: t('hostLiveBody', { hostName }),
      })),
    ]);
    const counts = await Promise.all(
      reminders.map((r) => {
        const text = textByLocale.get(locales.get(r.did) ?? DEFAULT_LOCALE)!;
        return sendPushToUser(r.did, { ...text, url, showId: space.id, tag }, env, fetchImpl);
      })
    );
    const notified = reminders.filter((_, i) => counts[i] > 0).map((r) => r.did);
    if (notified.length > 0) {
      // Chunked under D1's 98-bind-parameter limit (BIND_CHUNK_SIZE):
      // spreading the whole `notified` list into one `in:` filter crosses
      // it once a show's accepted-delivery fan-out passes ~98 (issue #334,
      // same root cause as host-follows.ts/show-follows.ts, issue #325,
      // #326). One batch's failure is logged and skipped so a transient D1
      // error can't cost the rest of the fan-out their marking.
      const notifiedAt = new Date();
      for (const batch of chunk(notified, BIND_CHUNK_SIZE)) {
        try {
          await prisma.showReminder.updateMany({
            where: { spaceId: space.id, did: { in: batch } },
            data: { notifiedAt },
          });
        } catch (err) {
          // name/code only, never .message: a Prisma validation error's
          // message embeds the full call arguments, i.e. this batch's
          // follower DIDs (src/lib/db.ts's withQueryTelemetry, REVIEW.md).
          logger.warn('push.reminders_mark_failed', {
            spaceId: space.id,
            errorName: err instanceof Error ? err.name : typeof err,
            errorCode: (err as { code?: unknown })?.code,
          });
        }
      }
    }
    const delivered = counts.reduce((a, b) => a + b, 0);
    logger.info('push.reminders_sent', { spaceId: space.id, users: reminders.length, delivered });
    return { users: reminders.length, delivered };
  } catch (err) {
    logger.error('push.reminders_failed', {
      spaceId: space.id,
      error: err instanceof Error ? err.message : String(err),
    });
    return { users: 0, delivered: 0 };
  }
}

/**
 * A host went on air: push to everyone following that host (on any show,
 * not just this one) and mark those follows notified, except anyone already
 * present in the room (issue #384: being in the show already tells them
 * it's live). Clears the followers' notified flag first so a host who has
 * gone live before still reaches them for this session. Best-effort; never
 * throws.
 */
export async function pushHostFollowersOnAir(
  space: { id: string; title: string; audience: string; host: { did: string; handle: string; displayName?: string | null } },
  origin: string,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<{ users: number; delivered: number }> {
  try {
    await resetHostFollowNotifications(space.host.did);
    // notify: true — only follows whose bell is on get the push (issue
    // #977); the flag is kept in step with the user's Bluesky bell by the
    // daily resync.
    const allFollows = await prisma.hostFollow.findMany({
      where: { hostDid: space.host.did, notifiedAt: null, notify: true },
      select: { did: true },
    });
    if (allFollows.length === 0) return { users: 0, delivered: 0 };
    const present = new Set(
      (await getPresentIdentities([space.id])).get(space.id) ?? []
    );
    const presentFollows = allFollows.filter((f) => !present.has(f.did));
    if (presentFollows.length === 0) return { users: 0, delivered: 0 };
    // A host-follow can predate a block or an audience restriction (issue
    // #722): drop recipients who can no longer access the show before
    // notifying them, the same as the reminder/show-follower fan-outs.
    const follows = await filterAccessibleRecipients(
      { id: space.id, hostId: space.host.did, audience: space.audience },
      presentFollows
    );
    if (follows.length === 0) return { users: 0, delivered: 0 };
    const hostName = space.host.displayName?.trim() || `@${space.host.handle}`;
    const url = `${origin}/show/${encodeURIComponent(space.id)}`;
    const tag = `rabble-host-${space.host.did}`;
    const [locales, textByLocale] = await Promise.all([
      getUserLocales(follows.map((f) => f.did)),
      onAirTextByLocale((t) => ({
        title: t('hostOnAirTitle', { hostName }),
        body: t('showLiveBody', { title: space.title }),
      })),
    ]);
    const counts = await Promise.all(
      follows.map((f) => {
        const text = textByLocale.get(locales.get(f.did) ?? DEFAULT_LOCALE)!;
        return sendPushToUser(f.did, { ...text, url, showId: space.id, tag }, env, fetchImpl);
      })
    );
    const notified = follows.filter((_, i) => counts[i] > 0).map((f) => f.did);
    if (notified.length > 0) {
      // Chunked under D1's 98-bind-parameter limit — see pushRemindersOnAir.
      const notifiedAt = new Date();
      for (const batch of chunk(notified, BIND_CHUNK_SIZE)) {
        try {
          await prisma.hostFollow.updateMany({
            where: { hostDid: space.host.did, did: { in: batch } },
            data: { notifiedAt },
          });
        } catch (err) {
          // name/code only, never .message — see pushRemindersOnAir.
          logger.warn('push.host_followers_mark_failed', {
            hostDid: space.host.did,
            errorName: err instanceof Error ? err.name : typeof err,
            errorCode: (err as { code?: unknown })?.code,
          });
        }
      }
    }
    const delivered = counts.reduce((a, b) => a + b, 0);
    logger.info('push.host_followers_sent', { hostDid: space.host.did, users: follows.length, delivered });
    return { users: follows.length, delivered };
  } catch (err) {
    logger.error('push.host_followers_failed', {
      hostDid: space.host.did,
      error: err instanceof Error ? err.message : String(err),
    });
    return { users: 0, delivered: 0 };
  }
}

/**
 * A host just scheduled a new show (issue #240): push to everyone
 * following that host so they can save it to their calendar or simply know
 * it's coming. Independent of the on-air `notifiedAt` cycle — never reads
 * or writes it, so it can never consume or duplicate the on-air alert.
 * Fires once, at creation time, so there is no dedup state to persist.
 * Best-effort; never throws.
 */
export async function pushHostFollowersOnScheduled(
  space: {
    id: string;
    title: string;
    audience: string;
    scheduledAt: Date;
    host: { did: string; handle: string; displayName?: string | null };
  },
  origin: string,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<{ users: number; delivered: number }> {
  try {
    // notify: true — see pushHostFollowersOnAir (issue #977).
    const allFollows = await prisma.hostFollow.findMany({
      where: { hostDid: space.host.did, notify: true },
      select: { did: true },
    });
    if (allFollows.length === 0) return { users: 0, delivered: 0 };
    // A scheduled show's audience may already be restricted (issue #722):
    // don't leak its title/link to followers who were never promised entry.
    const follows = await filterAccessibleRecipients(
      { id: space.id, hostId: space.host.did, audience: space.audience },
      allFollows
    );
    if (follows.length === 0) return { users: 0, delivered: 0 };
    const hostName = space.host.displayName?.trim() || `@${space.host.handle}`;
    // This formats once, server-side, into a payload shared by every
    // follower (unlike the client-side scheduledAt renders elsewhere in the
    // app, which pick up each viewer's own locale and zone): pin the locale
    // and zone and spell the zone out so it reads the same, unambiguous way
    // for everyone instead of silently taking on the server runtime's zone.
    const when = space.scheduledAt.toLocaleString('en-US', {
      timeZone: 'UTC',
      timeZoneName: 'short',
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
    const payload: PushPayload = {
      title: `${hostName} scheduled a show`,
      body: `${space.title}, ${when}`,
      url: `${origin}/show/${encodeURIComponent(space.id)}`,
      showId: space.id,
      tag: `rabble-scheduled-${space.id}`,
    };
    const counts = await Promise.all(follows.map((f) => sendPushToUser(f.did, payload, env, fetchImpl)));
    const delivered = counts.reduce((a, b) => a + b, 0);
    logger.info('push.host_followers_scheduled_sent', {
      hostDid: space.host.did,
      users: follows.length,
      delivered,
    });
    return { users: follows.length, delivered };
  } catch (err) {
    logger.error('push.host_followers_scheduled_failed', {
      hostDid: space.host.did,
      error: err instanceof Error ? err.message : String(err),
    });
    return { users: 0, delivered: 0 };
  }
}

/**
 * A show went on air: push to everyone following that exact show (not the
 * host's other shows) and mark those follows notified, except anyone
 * already present in the room (issue #384: being in the show already tells
 * them it's live). Clears the show's notified flag first so the same follow
 * fires again for this session. Best-effort; never throws.
 */
export async function pushShowFollowersOnAir(
  space: {
    id: string;
    title: string;
    hostId: string;
    audience: string;
    host: { handle: string; displayName?: string | null };
  },
  origin: string,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<{ users: number; delivered: number }> {
  try {
    await resetShowFollowNotifications(space.id);
    const allFollows = await prisma.showFollow.findMany({
      where: { spaceId: space.id, notifiedAt: null },
      select: { did: true },
    });
    if (allFollows.length === 0) return { users: 0, delivered: 0 };
    const present = new Set(
      (await getPresentIdentities([space.id])).get(space.id) ?? []
    );
    const presentFollows = allFollows.filter((f) => !present.has(f.did));
    if (presentFollows.length === 0) return { users: 0, delivered: 0 };
    // A follow can predate a block or a restriction (issue #722): drop
    // recipients who can no longer access the show before notifying them.
    const follows = await filterAccessibleRecipients(space, presentFollows);
    if (follows.length === 0) return { users: 0, delivered: 0 };
    const hostName = space.host.displayName?.trim() || `@${space.host.handle}`;
    const url = `${origin}/show/${encodeURIComponent(space.id)}`;
    const tag = `rabble-show-${space.id}`;
    const [locales, textByLocale] = await Promise.all([
      getUserLocales(follows.map((f) => f.did)),
      onAirTextByLocale((t) => ({
        title: t('showOnAirTitle', { title: space.title }),
        body: t('hostLiveBody', { hostName }),
      })),
    ]);
    const counts = await Promise.all(
      follows.map((f) => {
        const text = textByLocale.get(locales.get(f.did) ?? DEFAULT_LOCALE)!;
        return sendPushToUser(f.did, { ...text, url, showId: space.id, tag }, env, fetchImpl);
      })
    );
    const notified = follows.filter((_, i) => counts[i] > 0).map((f) => f.did);
    if (notified.length > 0) {
      // Chunked under D1's 98-bind-parameter limit — see pushRemindersOnAir.
      const notifiedAt = new Date();
      for (const batch of chunk(notified, BIND_CHUNK_SIZE)) {
        try {
          await prisma.showFollow.updateMany({
            where: { spaceId: space.id, did: { in: batch } },
            data: { notifiedAt },
          });
        } catch (err) {
          // name/code only, never .message — see pushRemindersOnAir.
          logger.warn('push.show_followers_mark_failed', {
            spaceId: space.id,
            errorName: err instanceof Error ? err.name : typeof err,
            errorCode: (err as { code?: unknown })?.code,
          });
        }
      }
    }
    const delivered = counts.reduce((a, b) => a + b, 0);
    logger.info('push.show_followers_sent', { spaceId: space.id, users: follows.length, delivered });
    return { users: follows.length, delivered };
  } catch (err) {
    logger.error('push.show_followers_failed', {
      spaceId: space.id,
      error: err instanceof Error ? err.message : String(err),
    });
    return { users: 0, delivered: 0 };
  }
}
