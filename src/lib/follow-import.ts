// src/lib/follow-import.ts
//
// Silent Bluesky-follow import (issue #240): on signup, every account the
// user follows on Bluesky becomes a HostFollow row (`source: "import"`), so
// they're notified the moment any of them goes live without having to find
// and tap Follow on each one. Re-synced at most once a day by a cron tick
// (resyncDueFollowImports) so unfollows on Bluesky eventually drop the row
// here too. A manual follow (the Follow button, `source: "manual"`) is
// never touched by the sync in either direction.

import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import { runInBackground } from '@/lib/background';
import { fetchFollowsFromBluesky, FOLLOWS_MAX } from '@/lib/follows';

/** How long since the last import before a user is due for another. */
export const FOLLOW_IMPORT_RESYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** Users resynced per cron tick; the five-minute cadence covers far more than this many per day. */
export const FOLLOW_IMPORT_BATCH_SIZE = 25;

/**
 * Reconcile one user's imported HostFollow rows against `followedDids`:
 * add rows for newly-followed accounts and drop rows this import added for
 * accounts no longer followed. Never creates or removes a `source: "manual"`
 * row. Stamps `User.followsImportedAt` so the daily resync knows this user
 * is current.
 */
export async function importHostFollows(
  did: string,
  followedDids: string[],
  now: Date = new Date()
): Promise<{ added: number; removed: number }> {
  const wanted = new Set(followedDids.filter((hostDid) => hostDid !== did));
  const existing = await prisma.hostFollow.findMany({
    where: { did },
    select: { hostDid: true, source: true },
  });
  const existingDids = new Set(existing.map((r) => r.hostDid));

  // An in-app unfollow of an imported host deletes its row outright
  // (setHostFollow), so it looks identical here to a host never imported:
  // if the user still follows them on Bluesky, this re-creates it on the
  // next resync. That's the owner's call (issue #240) — resync mirrors the
  // Bluesky graph; to stop it for good, unfollow the host on Bluesky too.
  const toCreate = [...wanted].filter((hostDid) => !existingDids.has(hostDid));
  const toRemove = existing
    .filter((r) => r.source === 'import' && !wanted.has(r.hostDid))
    .map((r) => r.hostDid);

  if (toCreate.length > 0) {
    await prisma.hostFollow.createMany({
      data: toCreate.map((hostDid) => ({ hostDid, did, source: 'import' })),
    });
  }
  if (toRemove.length > 0) {
    await prisma.hostFollow.deleteMany({
      where: { did, hostDid: { in: toRemove }, source: 'import' },
    });
  }
  await prisma.user.update({ where: { did }, data: { followsImportedAt: now } }).catch(() => undefined);

  return { added: toCreate.length, removed: toRemove.length };
}

/**
 * Fetch a user's current Bluesky follows and import them. Best-effort and
 * non-blocking: called from the OAuth callback for a brand-new signup.
 */
export function importFollowsOnSignup(did: string, fetchImpl: typeof fetch = fetch): void {
  runInBackground(
    fetchFollowsFromBluesky(did, fetchImpl, FOLLOWS_MAX).then((follows) => importHostFollows(did, follows)),
    'follow_import.signup'
  );
}

/**
 * One cron tick of the daily resync: the `batchSize` users whose import is
 * oldest (or who have never been imported) get their Bluesky follows
 * re-fetched and reconciled. A failed fetch for one user is logged and
 * skipped — their `followsImportedAt` is left alone, so they're picked up
 * again on a later tick.
 */
export async function resyncDueFollowImports(
  now: Date = new Date(),
  fetchImpl: typeof fetch = fetch,
  batchSize: number = FOLLOW_IMPORT_BATCH_SIZE
): Promise<{ attempted: number; succeeded: number }> {
  const cutoff = new Date(now.getTime() - FOLLOW_IMPORT_RESYNC_INTERVAL_MS);
  const due = await prisma.user.findMany({
    where: { bannedAt: null, OR: [{ followsImportedAt: null }, { followsImportedAt: { lt: cutoff } }] },
    orderBy: [{ followsImportedAt: 'asc' }, { createdAt: 'asc' }],
    take: batchSize,
    select: { did: true },
  });

  let succeeded = 0;
  for (const user of due) {
    try {
      const follows = await fetchFollowsFromBluesky(user.did, fetchImpl, FOLLOWS_MAX);
      await importHostFollows(user.did, follows, now);
      succeeded += 1;
    } catch (err) {
      logger.warn('follow_import.resync_failed', {
        did: user.did,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { attempted: due.length, succeeded };
}
