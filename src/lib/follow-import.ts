// src/lib/follow-import.ts
//
// Silent Bluesky-follow import (issue #240): on signup, every account the
// user follows on Bluesky becomes a HostFollow row (`source: "import"`), so
// they're notified the moment any of them goes live without having to find
// and tap Follow on each one. Re-synced at most once a day by a cron tick
// (resyncDueFollowImports) so unfollows on Bluesky eventually drop the row
// here too. A manual follow (the Follow button, `source: "manual"`) is
// never touched by the sync in either direction.
//
// Since issue #977 the sync also keeps each imported row's `notify` flag in
// step with the user's Bluesky bell (activity subscription) for the host:
// on where the bell is on, off where it isn't. When the bell list can't be
// read (expired session, AppView error) the flags are left exactly as they
// are rather than guessed at.

import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import { runInBackground } from '@/lib/background';
import { fetchFollowsFromBluesky, FOLLOWS_MAX } from '@/lib/follows';
import {
  fetchActivitySubscriptions,
  fetchActivitySubscriptionsForResync,
} from '@/lib/atproto';
import { chunk, BIND_CHUNK_SIZE } from '@/lib/bind-limit';
import { SYSTEM_HOST_DID } from '@/lib/system-host';

/** How long since the last import before a user is due for another. */
export const FOLLOW_IMPORT_RESYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;
/**
 * Cron ticks per day: the resync route is hit every five minutes, so 288
 * times a day. The per-tick batch is sized from the user count against this
 * so the whole base is re-synced at least once a day (resyncDueFollowImports).
 */
export const RESYNC_TICKS_PER_DAY = (24 * 60) / 5;

/**
 * Of the candidate host DIDs, the ones that have a rabble account of their
 * own (a User row). Chunked under D1's bind-parameter limit; the result is a
 * Set so callers can filter a list while preserving its order.
 */
async function rabbleHostDids(hostDids: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (const batch of chunk(hostDids, BIND_CHUNK_SIZE)) {
    const rows = await prisma.user.findMany({ where: { did: { in: batch } }, select: { did: true } });
    for (const row of rows) found.add(row.did);
  }
  return found;
}

/**
 * Reconcile one user's imported HostFollow rows against `followedDids`:
 * add rows for newly-followed accounts and drop rows this import added for
 * accounts no longer followed. Only accounts that have a rabble account of
 * their own (a User row) get a row — the rest can't go on air here, so a
 * HostFollow for them is dead weight. Never creates or removes a
 * `source: "manual"` row. Stamps `User.followsImportedAt` so the daily
 * resync knows this user is current.
 *
 * When `belledDids` is given (the DIDs the user has turned the Bluesky
 * bell on for, issue #977), imported rows' `notify` flag is set to match
 * it in both directions, and new rows are created already matching it.
 * When it is null (the bell list couldn't be read) the flags are left
 * exactly as they are.
 */
export async function importHostFollows(
  did: string,
  followedDids: string[],
  now: Date = new Date(),
  belledDids: Set<string> | null = null
): Promise<{ added: number; removed: number }> {
  const wanted = new Set(followedDids.filter((hostDid) => hostDid !== did));
  const existing = await prisma.hostFollow.findMany({
    where: { did },
    select: { hostDid: true, source: true, notify: true },
  });
  const existingDids = new Set(existing.map((r) => r.hostDid));

  // An in-app unfollow of an imported host deletes its row outright
  // (setHostFollow), so it looks identical here to a host never imported:
  // if the user still follows them on Bluesky, this re-creates it on the
  // next resync. That's the owner's call (issue #240) — resync mirrors the
  // Bluesky graph; to stop it for good, unfollow the host on Bluesky too.
  const candidates = [...wanted].filter((hostDid) => !existingDids.has(hostDid));
  const rabbleHosts = await rabbleHostDids(candidates);
  const toCreate = candidates.filter((hostDid) => rabbleHosts.has(hostDid));
  const toRemove = existing
    .filter((r) => r.source === 'import' && !wanted.has(r.hostDid))
    .map((r) => r.hostDid);

  if (toCreate.length > 0) {
    await prisma.hostFollow.createMany({
      data: toCreate.map((hostDid) => ({
        hostDid,
        did,
        source: 'import',
        // Without a readable bell list the column default (on) stands, so a
        // failed bell read never silently mutes anyone.
        notify: belledDids ? belledDids.has(hostDid) : true,
      })),
    });
  }
  if (toRemove.length > 0) {
    await prisma.hostFollow.deleteMany({
      where: { did, hostDid: { in: toRemove }, source: 'import' },
    });
  }
  if (belledDids) {
    // Both directions: turn on what gained a bell, turn off what lost one.
    // Only import-sourced rows are touched — a manual follow keeps
    // notifying no matter what the bell says.
    const toEnable = existing
      .filter((r) => r.source === 'import' && !r.notify && belledDids.has(r.hostDid))
      .map((r) => r.hostDid);
    const toDisable = existing
      .filter((r) => r.source === 'import' && r.notify && !belledDids.has(r.hostDid))
      .map((r) => r.hostDid);
    for (const batch of chunk(toEnable, BIND_CHUNK_SIZE)) {
      await prisma.hostFollow.updateMany({
        where: { did, hostDid: { in: batch }, source: 'import' },
        data: { notify: true },
      });
    }
    for (const batch of chunk(toDisable, BIND_CHUNK_SIZE)) {
      await prisma.hostFollow.updateMany({
        where: { did, hostDid: { in: batch }, source: 'import' },
        data: { notify: false },
      });
    }
  }
  await prisma.user.update({ where: { did }, data: { followsImportedAt: now } }).catch(() => undefined);

  return { added: toCreate.length, removed: toRemove.length };
}

/**
 * Fetch a user's current Bluesky follows and import them. Best-effort and
 * non-blocking: called from the OAuth callback for a brand-new signup. The
 * bell list is read alongside the follows so the imported rows' notify
 * flags start out right (issue #977); a failed bell read just leaves the
 * flags at their default until the daily resync.
 */
export function importFollowsOnSignup(did: string, fetchImpl: typeof fetch = fetch): void {
  runInBackground(
    Promise.all([fetchFollowsFromBluesky(did, fetchImpl, FOLLOWS_MAX), fetchActivitySubscriptions(did)]).then(
      ([follows, belled]) => importHostFollows(did, follows, new Date(), belled)
    ),
    'follow_import.signup'
  );
}

/**
 * One cron tick of the daily resync: the users whose import is oldest (or
 * who have never been imported) get their Bluesky follows re-fetched and
 * reconciled. The per-tick batch is sized from the user count —
 * `ceil(users / RESYNC_TICKS_PER_DAY)` — so the whole base is covered within
 * a day even as it grows, instead of a fixed batch that tops out.
 *
 * The queue is ordered by last *attempt*, not last import: a user whose
 * resync keeps failing is stamped on every attempt and so rotates to the
 * back of the queue instead of holding the head slot — and the tick's time
 * — of every tick (issue #980). Never-attempted users sort first (NULLs
 * sort first in the ASC order). A failed attempt leaves
 * `followsImportedAt` alone, so the user is picked up again on a later
 * tick.
 */
export async function resyncDueFollowImports(
  now: Date = new Date(),
  fetchImpl: typeof fetch = fetch
): Promise<{ attempted: number; succeeded: number }> {
  const totalUsers = await prisma.user.count();
  const batchSize = Math.max(1, Math.ceil(totalUsers / RESYNC_TICKS_PER_DAY));
  const cutoff = new Date(now.getTime() - FOLLOW_IMPORT_RESYNC_INTERVAL_MS);
  const due = (
    await prisma.user.findMany({
      // `signedOutAt: null` keeps the cron off users who have signed out and
      // not returned: their grant is left alone rather than kept alive by a
      // background read (issue #997). The OAuth session is deliberately not
      // deleted on sign-out, so this flag — not the session's absence — is what
      // tells the cron to stand down.
      // The system host has no Bluesky account and no OAuth session, so a
      // resync can only fail; keep it out of the due set.
      where: {
        bannedAt: null,
        signedOutAt: null,
        did: { not: SYSTEM_HOST_DID },
        OR: [{ followsImportedAt: null }, { followsImportedAt: { lt: cutoff } }],
      },
      orderBy: [{ followsResyncAttemptedAt: 'asc' }, { createdAt: 'asc' }],
      take: batchSize,
      select: { did: true },
    })
    // Backstop for the `did` clause above: the system host must never be
    // resynced, so the guarantee holds at code level too, not only in the
    // query.
  ).filter((user) => user.did !== SYSTEM_HOST_DID);

  let succeeded = 0;
  for (const user of due) {
    try {
      // The bell list (issue #977) is read through the user's OAuth session;
      // a failed read just leaves the notify flags as they are. The resync
      // variant never refreshes the token and skips users whose token is
      // already stale, so a dormant user's grant is not kept alive (issue
      // #984).
      const [follows, belled] = await Promise.all([
        fetchFollowsFromBluesky(user.did, fetchImpl, FOLLOWS_MAX),
        fetchActivitySubscriptionsForResync(user.did),
      ]);
      await importHostFollows(user.did, follows, now, belled);
      succeeded += 1;
    } catch (err) {
      // name/code only, never .message: a Prisma validation error's message
      // embeds the batch's host DIDs (src/lib/db.ts's withQueryTelemetry).
      logger.warn('follow_import.resync_failed', {
        did: user.did,
        errorName: err instanceof Error ? err.name : typeof err,
        errorCode: (err as { code?: unknown })?.code,
      });
    } finally {
      // Stamp every attempt, success or failure: it is what moves a
      // chronically failing user to the back of the queue (issue #980).
      await prisma.user
        .update({ where: { did: user.did }, data: { followsResyncAttemptedAt: now } })
        .catch(() => undefined);
    }
  }
  return { attempted: due.length, succeeded };
}
