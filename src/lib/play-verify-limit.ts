// Limits on POST /api/subscriptions/play/verify. Every attempt that reaches
// Google costs a call on the shared Android Publisher quota, so both one
// account looping the route and a fleet of accounts each looping it must be
// kept from spending the quota that every real verification and RTDN sync
// depends on.
//
// A token Google rejects is junk: a real purchase always verifies. So the
// deployment-wide ceiling is applied only to attempts Google rejected, and an
// account that keeps producing them is backed off. A real buyer's token
// verifies on the first try, so an honest buyer is never counted as junk and
// is never locked out by a fleet of looping accounts.

import { prisma, toSqliteIso } from '@/lib/db';

/** Most verify calls one account may make per minute before getting 429. */
export const PLAY_VERIFY_LIMIT_PER_MINUTE = 5;

/**
 * Deployment-wide ceiling on junk (Google-rejected) verify calls per minute,
 * held constant no matter how many accounts take part. Only attempts Google
 * rejected count against it, so a real purchase never competes with junk for
 * the shared Android Publisher quota. Sized well under Google's ~3,000/min
 * bucket so RTDN sync and the other Android Publisher calls keep headroom.
 */
export const MAX_GOOGLE_CALLS_PER_MINUTE = 300;

/**
 * Rejections within the back-off window that put an account on back-off. A
 * real buyer's token verifies on the first try, so only an account looping
// junk tokens ever reaches this.
 */
export const BACKOFF_FAILURE_THRESHOLD = 3;

const WINDOW_MS = 60_000;
const BACKOFF_WINDOW_MS = 10 * 60_000;

/**
 * Record one verify attempt for `did` and report whether it may proceed to
 * Google. Two layers keep a fleet of looping accounts from starving an honest
 * buyer:
 *
 *  1. An account that has been failing at Google is backed off, so a looping
 *     account stops holding a slot in the per-account limit.
 *  2. The deployment-wide ceiling is applied only to accounts that have
 *     already failed at Google, so a real purchase (which verifies) never
 *     competes with junk for the shared quota.
 *
 * The per-account limit itself is enforced atomically by the INSERT below, so
 * concurrent calls from one account cannot race past it (D1 has no
 * transactions, so the count and the insert are one statement — same shape as
 * claimWeeklyShowSlot in src/lib/weekly-show-limit.ts).
 */
export async function allowPlayVerifyCall(did: string, now: Date = new Date()): Promise<boolean> {
  const since = new Date(now.getTime() - WINDOW_MS);
  const backoffSince = new Date(now.getTime() - BACKOFF_WINDOW_MS);

  // How many of this account's recent attempts Google rejected.
  const recentFailures = await prisma.playVerifyFailure.count({
    where: { did, createdAt: { gte: backoffSince } },
  });

  // A looping account (several recent rejections) is backed off so it stops
  // holding a slot in the per-account limit.
  if (recentFailures >= BACKOFF_FAILURE_THRESHOLD) {
    return false;
  }

  // The deployment-wide ceiling applies only to accounts that have already
  // produced junk, so an honest buyer (no failures) is never locked out by a
  // fleet of looping accounts filling the shared pool.
  if (recentFailures > 0) {
    const junkThisMinute = await prisma.playVerifyFailure.count({
      where: { createdAt: { gte: since } },
    });
    if (junkThisMinute >= MAX_GOOGLE_CALLS_PER_MINUTE) {
      return false;
    }
  }

  const id = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
  const inserted = await prisma.$executeRaw`
    INSERT INTO "PlayVerifyCall" ("id", "did", "createdAt")
    SELECT ${id}, ${did}, ${toSqliteIso(now)}
    WHERE (
      SELECT COUNT(*) FROM "PlayVerifyCall"
      WHERE "did" = ${did} AND "createdAt" >= ${toSqliteIso(since)}
    ) < ${PLAY_VERIFY_LIMIT_PER_MINUTE}
  `;
  return inserted > 0;
}

/**
 * Record that `did`'s token was rejected by Google. Called by the verify route
 * after a failed verification; feeds the back-off and the deployment-wide junk
 * ceiling in {@link allowPlayVerifyCall}.
 */
export async function recordPlayVerifyFailure(did: string, now: Date = new Date()): Promise<void> {
  await prisma.playVerifyFailure.create({
    data: { did, createdAt: now },
  });
}

// Rows are only meaningful inside the limit/back-off windows; the cron sweep
// drops the rest so both tables stay at the size of one window of traffic.
const PRUNE_OLDER_THAN_MS = 10 * 60_000;

/**
 * Delete PlayVerifyCall and PlayVerifyFailure rows older than the prune
 * horizon. Called from the cron sweep
 * (src/app/api/subscriptions/play/verify/prune/route.ts). Returns the total
 * number of rows removed.
 */
export async function pruneOldPlayVerifyCalls(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - PRUNE_OLDER_THAN_MS);
  const { count: calls } = await prisma.playVerifyCall.deleteMany({
    where: { createdAt: { lt: cutoff } },
  });
  const { count: failures } = await prisma.playVerifyFailure.deleteMany({
    where: { createdAt: { lt: cutoff } },
  });
  return calls + failures;
}
