// src/lib/push-queue.ts
//
// Queue-based fan-out for follower notifications (issue #972).
//
// Going on air used to fan every follower notification out inside the host's
// request: it loaded every recipient, then fired a push (and a D1 write) for
// each one, all awaited in the single Worker invocation also serving the host.
// A host with a few hundred followers blew through Cloudflare's per-invocation
// D1 budget, so notifications stopped mid-way and the host's go-live request
// waited on the whole thing.
//
// Instead the triggering request now enqueues ONE message per show event and
// returns. The queue consumer (custom-worker.ts -> /api/push/fanout) pages
// through the recipients in bounded batches: it loads a page of due
// recipients, applies the same access filter as before, sends, marks them
// notified, and enqueues the next page. Recipient device lookups are batched
// (two chunked queries per page, not two per recipient), so each page is a
// handful of D1 queries no matter how many people a host has.
//
// Idempotency: a recipient is "due" when they have not been notified since
// this event (notifiedAt IS NULL OR notifiedAt < eventTime). Marking
// notifiedAt after a send means a redelivered page finds them already marked
// and skips them, so a retried batch never notifies twice. This replaces the
// old reset-then-notify (resetHost/ShowFollowNotifications) with an
// equivalent that is safe to re-run.

import { getCloudflareContext } from '@opennextjs/cloudflare';
import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import { getSpaceById, defaultPublicOrigin, type SpaceWithHost } from '@/lib/spaces';
import { getPresentIdentities } from '@/lib/follows';
import { getUserLocales } from '@/lib/users';
import {
  filterAccessibleRecipients,
  onAirTextByLocale,
  sendToSubscription,
  sendToDevice,
  type PushPayload,
} from '@/lib/push';
import { chunk, BIND_CHUNK_SIZE } from '@/lib/bind-limit';
import { DEFAULT_LOCALE, type Locale } from '@/lib/locale';
import { audienceModes, isRestrictedAudience, SPACE_AUDIENCE } from '@/lib/audience';
import type { DevicePlatform } from '@/lib/fcm';

export type PushEventKind = 'on_air' | 'scheduled';
export type FanoutKind = 'reminders' | 'host_follows' | 'show_follows' | 'scheduled_host_follows';

/** Recipients per queue message. Small enough that one page stays far under a
 *  single Worker invocation's D1 budget (issue #972). */
export const PUSH_PAGE_SIZE = 100;

/** The trigger message a show event enqueues. */
export interface PushEventMessage {
  kind: PushEventKind;
  spaceId: string;
  /** Epoch ms of the show event; the "due" boundary for re-notification. */
  eventTime: number;
  /** DID whose followers receive the host-follow notification. */
  hostDid: string;
  /** Handle used for the host name in notification text. */
  hostHandle: string;
  /** Host display name for the notification text (null -> use `@handle`). */
  hostDisplayName: string | null;
}

/** A single page of one fan-out, enqueued to continue the fan-out. */
export interface PushFanoutMessage extends PushEventMessage {
  fanout: FanoutKind;
  /** Keyset cursor: only recipients whose did sorts after this one. */
  afterDid: string | null;
}

/**
 * Hand a message to the queue. No-op outside a Workers runtime (tests,
 * `next dev`), where the binding is absent. A failed send is logged rather
 * than swallowed: unlike the old inline push, a message dropped here means
 * the notification is lost, so a full queue or a misconfigured binding must
 * be visible in the logs instead of silently dropping every notification.
 */
function sendToQueue(message: unknown, context: Record<string, unknown>): void {
  try {
    const { env } = getCloudflareContext();
    const queue = (env as { PUSH_NOTIFY_QUEUE?: { send(m: unknown): Promise<void> } })
      .PUSH_NOTIFY_QUEUE;
    if (queue) {
      void queue
        .send(message)
        .catch((err: unknown) => {
          logger.warn('push_queue.enqueue_failed', {
            ...context,
            errorName: err instanceof Error ? err.name : typeof err,
          });
        });
    }
  } catch {
    // No Workers context: nothing to enqueue.
  }
}

/**
 * Enqueue the trigger message for a show event. No-op outside a Workers
 * runtime (tests, `next dev`), where the queue binding is absent.
 */
export function enqueuePushEvent(
  kind: PushEventKind,
  spaceId: string,
  host: { did: string; handle: string; displayName: string | null },
  eventTime: number = Date.now()
): void {
  sendToQueue(
    {
      kind,
      spaceId,
      eventTime,
      hostDid: host.did,
      hostHandle: host.handle,
      hostDisplayName: host.displayName,
    },
    { kind, spaceId }
  );
}

/** Enqueue a fan-out page message (used by the consumer to chain pages). */
export function enqueueFanoutMessage(msg: PushFanoutMessage): void {
  sendToQueue(msg, { spaceId: msg.spaceId, fanout: msg.fanout });
}

/**
 * Which fan-outs a show event triggers. Mirrors the gates in the go-live and
 * create routes: reminders always fire on air; the host/show follower
 * fan-outs fire only when the audience admits them (public, or a
 * followers/following mode). A scheduled show only notifies the host's
 * followers.
 */
export async function planFanouts(msg: PushEventMessage): Promise<FanoutKind[]> {
  const space = await getSpaceById(msg.spaceId);
  if (!space) return [];
  if (msg.kind === 'scheduled') return ['scheduled_host_follows'];
  const fans: FanoutKind[] = ['reminders'];
  const modes = audienceModes(space.audience);
  if (
    !isRestrictedAudience(space.audience) ||
    modes.includes(SPACE_AUDIENCE.FOLLOWERS) ||
    modes.includes(SPACE_AUDIENCE.FOLLOWING)
  ) {
    fans.push('host_follows', 'show_follows');
  }
  return fans;
}

/**
 * Load one page of recipients still "due" for this event, keyset-paginated by
 * did. `take` is PUSH_PAGE_SIZE + 1 so the caller can tell whether another
 * page follows without an extra count query.
 */
async function loadDueRecipients(msg: PushFanoutMessage): Promise<{ did: string }[]> {
  const cursor = msg.afterDid ? { did: { gt: msg.afterDid } } : {};
  const take = PUSH_PAGE_SIZE + 1;
  switch (msg.fanout) {
    case 'reminders':
      return prisma.showReminder.findMany({
        where: { spaceId: msg.spaceId, notifiedAt: null, ...cursor },
        orderBy: { did: 'asc' },
        take,
        select: { did: true },
      });
    case 'host_follows':
      // notify: true — only bell-on follows are fanned out (issue #977).
      return prisma.hostFollow.findMany({
        where: {
          hostDid: msg.hostDid,
          notify: true,
          OR: [{ notifiedAt: null }, { notifiedAt: { lt: new Date(msg.eventTime) } }],
          ...cursor,
        },
        orderBy: { did: 'asc' },
        take,
        select: { did: true },
      });
    case 'show_follows':
      return prisma.showFollow.findMany({
        where: {
          spaceId: msg.spaceId,
          OR: [{ notifiedAt: null }, { notifiedAt: { lt: new Date(msg.eventTime) } }],
          ...cursor,
        },
        orderBy: { did: 'asc' },
        take,
        select: { did: true },
      });
    case 'scheduled_host_follows':
      // Fire-and-forget: every current follower, no notifiedAt filter or mark.
      // Because it neither filters nor marks, a redelivered queue message
      // notifies again — an accepted trade-off (a duplicate "scheduled a show"
      // push on a rare redelivery) rather than persisting dedup state for a
      // one-shot notification. notify: true keeps it bell-gated (issue #977).
      return prisma.hostFollow.findMany({
        where: { hostDid: msg.hostDid, notify: true, ...cursor },
        orderBy: { did: 'asc' },
        take,
        select: { did: true },
      });
  }
}

/**
 * Load every subscription and device token for a set of DIDs in two chunked
 * queries (one per table) instead of two per recipient (issue #972).
 */
async function loadEndpoints(
  dids: string[]
): Promise<{
  subsByDid: Map<string, { id: string; endpoint: string; p256dh: string; auth: string; failures: number }[]>;
  devsByDid: Map<string, { id: string; token: string; platform: string; failures: number }[]>;
}> {
  const subsByDid = new Map<
    string,
    { id: string; endpoint: string; p256dh: string; auth: string; failures: number }[]
  >();
  const devsByDid = new Map<
    string,
    { id: string; token: string; platform: string; failures: number }[]
  >();
  for (const chunkDids of chunk(dids, BIND_CHUNK_SIZE)) {
    if (chunkDids.length === 0) continue;
    const [subs, devs] = await Promise.all([
      prisma.pushSubscription.findMany({
        where: { did: { in: chunkDids } },
        select: { id: true, endpoint: true, p256dh: true, auth: true, did: true, failures: true },
      }),
      prisma.deviceToken.findMany({
        where: { did: { in: chunkDids } },
        select: { id: true, token: true, platform: true, did: true, failures: true },
      }),
    ]);
    for (const s of subs) {
      const arr = subsByDid.get(s.did) ?? [];
      arr.push(s);
      subsByDid.set(s.did, arr);
    }
    for (const d of devs) {
      const arr = devsByDid.get(d.did) ?? [];
      arr.push(d);
      devsByDid.set(d.did, arr);
    }
  }
  return { subsByDid, devsByDid };
}

/**
 * Build the per-recipient notification payload for a fan-out. On-air fan-outs
 * use per-locale text (issue #500); the scheduled-show notice is a single
 * server-formatted English payload, matching the pre-queue behaviour.
 */
async function buildPayloads(
  msg: PushFanoutMessage,
  space: SpaceWithHost,
  dids: string[]
): Promise<Map<string, PushPayload>> {
  const url = `${defaultPublicOrigin()}/show/${encodeURIComponent(space.id)}`;
  const payloads = new Map<string, PushPayload>();

  if (msg.fanout === 'scheduled_host_follows') {
    const hostName = msg.hostDisplayName?.trim() || `@${msg.hostHandle}`;
    const when =
      space.scheduledAt != null
        ? space.scheduledAt.toLocaleString('en-US', {
            timeZone: 'UTC',
            timeZoneName: 'short',
            weekday: 'short',
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
          })
        : '';
    const payload: PushPayload = {
      title: `${hostName} scheduled a show`,
      body: `${space.title}, ${when}`,
      url,
      showId: space.id,
      tag: `rabble-scheduled-${space.id}`,
    };
    for (const did of dids) payloads.set(did, payload);
    return payloads;
  }

  const hostName = msg.hostDisplayName?.trim() || `@${msg.hostHandle}`;
  const [locales, textByLocale] = await Promise.all([
    getUserLocales(dids),
    onAirTextByLocale((t) => {
      switch (msg.fanout) {
        case 'reminders':
          return { title: t('showOnAirTitle', { title: space.title }), body: t('hostLiveBody', { hostName }) };
        case 'host_follows':
          return { title: t('hostOnAirTitle', { hostName }), body: t('showLiveBody', { title: space.title }) };
        case 'show_follows':
          return { title: t('showOnAirTitle', { title: space.title }), body: t('hostLiveBody', { hostName }) };
        default:
          return { title: '', body: '' };
      }
    }),
  ]);

  let tag: string;
  switch (msg.fanout) {
    case 'reminders':
      tag = `rabble-${space.id}`;
      break;
    case 'host_follows':
      tag = `rabble-host-${msg.hostDid}`;
      break;
    default:
      tag = `rabble-show-${space.id}`;
  }

  for (const did of dids) {
    const locale: Locale = locales.get(did) ?? DEFAULT_LOCALE;
    const text = textByLocale.get(locale) ?? textByLocale.get(DEFAULT_LOCALE)!;
    payloads.set(did, { ...text, url, showId: space.id, tag });
  }
  return payloads;
}

/**
 * Process one page of a fan-out: load the due recipients, apply the access
 * filter (and present-exclusion where the original flow had it), send, and
 * mark the successfully-notified recipients. Returns whether another page
 * follows and, if so, the cursor to resume from.
 */
export async function processFanoutPage(
  msg: PushFanoutMessage,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<{ hasMore: boolean; lastDid: string | null; users: number; delivered: number }> {
  try {
    const space = await getSpaceById(msg.spaceId);
    if (!space) return { hasMore: false, lastDid: null, users: 0, delivered: 0 };

    const due = await loadDueRecipients(msg);
    if (due.length === 0) return { hasMore: false, lastDid: null, users: 0, delivered: 0 };

    const hasMore = due.length > PUSH_PAGE_SIZE;
    const page = due.slice(0, PUSH_PAGE_SIZE);
    const lastDid = page[page.length - 1].did;

    // Recipients already in the room are already in the show, so skip them
    // (host/show followers only; reminders and scheduled have no such gate).
    let recipients = page;
    if (msg.fanout === 'host_follows' || msg.fanout === 'show_follows') {
      const present = new Set((await getPresentIdentities([space.id])).get(space.id) ?? []);
      recipients = recipients.filter((r) => !present.has(r.did));
    }

    // Re-check access at send time: a reminder/follow can predate a block or
    // an audience restriction (issue #722).
    const accessible = await filterAccessibleRecipients(
      { id: space.id, hostId: space.hostId, audience: space.audience },
      recipients
    );
    if (accessible.length === 0) {
      return { hasMore, lastDid, users: 0, delivered: 0 };
    }

    const { delivered, notifiedDids } = await sendToRecipients(msg, space, accessible, env, fetchImpl);

    // Mark the successfully-notified recipients so a redelivered page skips
    // them. The scheduled fan-out is fire-and-forget: it never marks.
    if (msg.fanout !== 'scheduled_host_follows' && notifiedDids.length > 0) {
      await markNotified(msg, notifiedDids);
    }

    return { hasMore, lastDid, users: accessible.length, delivered };
  } catch (err) {
    // name/code only, never .message: a Prisma error's message embeds the
    // full call arguments, i.e. this page's follower DIDs (see markNotified).
    logger.error('push_queue.page_failed', {
      spaceId: msg.spaceId,
      fanout: msg.fanout,
      errorName: err instanceof Error ? err.name : typeof err,
      errorCode: (err as { code?: unknown })?.code,
    });
    return { hasMore: false, lastDid: null, users: 0, delivered: 0 };
  }
}

async function sendToRecipients(
  msg: PushFanoutMessage,
  space: SpaceWithHost,
  recipients: { did: string }[],
  env: Record<string, string | undefined>,
  fetchImpl: typeof fetch
): Promise<{ delivered: number; notifiedDids: string[] }> {
  const dids = recipients.map((r) => r.did);
  const payloads = await buildPayloads(msg, space, dids);
  const { subsByDid, devsByDid } = await loadEndpoints(dids);

  let delivered = 0;
  const notifiedDids: string[] = [];
  for (const did of dids) {
    const payload = payloads.get(did)!;
    const subs = subsByDid.get(did) ?? [];
    const devs = devsByDid.get(did) ?? [];
    const results = await Promise.all([
      ...subs.map((s) => sendToSubscription(s, payload, env, fetchImpl)),
      ...devs.map((d) =>
        sendToDevice({ ...d, platform: d.platform as DevicePlatform }, payload, env, fetchImpl)
      ),
    ]);
    const count = results.filter(Boolean).length;
    delivered += count;
    if (count > 0) notifiedDids.push(did);
  }
  return { delivered, notifiedDids };
}

/** Mark the successfully-notified recipients so a redelivered page skips them. */
async function markNotified(msg: PushFanoutMessage, dids: string[]): Promise<void> {
  const notifiedAt = new Date();
  for (const batch of chunk(dids, BIND_CHUNK_SIZE)) {
    try {
      switch (msg.fanout) {
        case 'reminders':
          await prisma.showReminder.updateMany({
            where: { spaceId: msg.spaceId, did: { in: batch } },
            data: { notifiedAt },
          });
          break;
        case 'host_follows':
          await prisma.hostFollow.updateMany({
            where: { hostDid: msg.hostDid, did: { in: batch } },
            data: { notifiedAt },
          });
          break;
        case 'show_follows':
          await prisma.showFollow.updateMany({
            where: { spaceId: msg.spaceId, did: { in: batch } },
            data: { notifiedAt },
          });
          break;
        default:
          break;
      }
    } catch (err) {
      // name/code only, never .message: a Prisma error's message embeds the
      // full call arguments, i.e. this batch's follower DIDs.
      logger.warn('push_queue.mark_failed', {
        spaceId: msg.spaceId,
        fanout: msg.fanout,
        errorName: err instanceof Error ? err.name : typeof err,
        errorCode: (err as { code?: unknown })?.code,
      });
    }
  }
}
