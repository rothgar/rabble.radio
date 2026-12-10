// Limits on POST /api/subscriptions/play/verify. Every attempt that reaches
// Google costs a call on the shared Android Publisher quota, so both one
// account looping the route and a fleet of accounts each looping it must be
// kept from spending the quota that every real verification and RTDN sync
// depends on.
//
// The deployment-wide ceiling is a hard bound on the calls that reach Google,
// enforced in the same atomic INSERT as the per-account limit. Because a hard
// bound also caps honest buyers, part of it is reserved for accounts with no
// recent refused attempt: an account that has recently been refused (by Google
// or by this route) draws from a smaller share, leaving the rest of the bound
// available to honest buyers. A token Google rejects — or that this route
// refuses — is junk: a real purchase always verifies and is accepted, so an
// account that keeps producing it is backed off.

import { prisma, toSqliteIso } from '@/lib/db';
import { createLogger } from '@/lib/logger';

const log = createLogger({ base: { component: 'play-verify-limit' } });

/** Most verify calls one account may make per minute before getting 429. */
export const PLAY_VERIFY_LIMIT_PER_MINUTE = 5;

/**
 * Hard deployment-wide ceiling on the verify calls that may reach Google in a
 * minute, no matter how many accounts take part. Sized well under Google's
 * ~3,000/min bucket so RTDN sync and the other Android Publisher calls keep
 * headroom.
 */
export const MAX_GOOGLE_CALLS_PER_MINUTE = 300;

/**
 * Part of the deployment-wide ceiling reserved for accounts with no recent
 * refused attempt (honest buyers). Accounts with a recent refusal draw from the
 * remainder, so a fleet of looping accounts cannot spend the whole ceiling and
 * starve a real buyer out of verification.
 */
export const BUYER_RESERVED_CALLS_PER_MINUTE = 100;

/**
 * Refusals within the back-off window that put an account on back-off. A real
 * buyer's token verifies on the first try, but a user can also accumulate
 * refusals from route refusals (unknown product, unaccepted test purchase,
 * account mismatch), so repeated failed attempts of any kind back an account
 * off.
 */
export const BACKOFF_FAILURE_THRESHOLD = 3;

const WINDOW_MS = 60_000;
const BACKOFF_WINDOW_MS = 10 * 60_000;

/**
 * Record one verify attempt for `did` and report whether it may proceed to
 * Google. Three mechanisms keep a fleet of looping accounts from starving an
 * honest buyer:
 *
 *  1. An account that keeps being refused is backed off, so a looping account
 *     stops holding a slot in the per-account limit.
 *  2. The deployment-wide ceiling is a hard bound on the calls reaching
 *     Google. An account with a recent refusal draws from a smaller share of
 *     it, reserving the rest for accounts with no recent refused attempt.
 *  3. The buyer-reserved share of the ceiling (the top of the bound, above
 *     the reduced share) is drawn only by an account making its first call in
 *     the back-off window with no recent refusal. An account with a prior call
 *     in the window — a looping account — is always held to the reduced share,
 *     so it can never draw the reserved share.
 *
 * The per-account limit and the deployment-wide ceiling are enforced in one
 * atomic INSERT, so concurrent calls cannot race past either (D1 has no
 * transactions, so the count and the insert are one statement — same shape as
 * claimWeeklyShowSlot in src/lib/weekly-show-limit.ts).
 */
export async function allowPlayVerifyCall(did: string, now: Date = new Date()): Promise<boolean> {
  const since = new Date(now.getTime() - WINDOW_MS);
  const backoffSince = new Date(now.getTime() - BACKOFF_WINDOW_MS);

  // How many of this account's recent attempts were refused (by Google or by
  // this route).
  const recentFailures = await prisma.playVerifyFailure.count({
    where: { did, createdAt: { gte: backoffSince } },
  });

  // A looping account (several recent refusals) is backed off so it stops
  // holding a slot in the per-account limit.
  if (recentFailures >= BACKOFF_FAILURE_THRESHOLD) {
    return false;
  }

  // The ceiling an account may draw from is decided inside the INSERT itself,
  // not by a prior count: an account that is both clean (no recent refusal)
  // and making its first call in the back-off window draws from the full
  // ceiling, every other account draws from the reduced share. Deciding it in
  // the same statement as the insert (rather than a separate count) closes the
  // race where a fleet of fresh accounts could each claim the buyer-reserved
  // share before any of their calls was on record.
  const id = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
  const inserted = await prisma.$executeRaw`
    INSERT INTO "PlayVerifyCall" ("id", "did", "createdAt")
    SELECT ${id}, ${did}, ${toSqliteIso(now)}
    WHERE (
      SELECT COUNT(*) FROM "PlayVerifyCall"
      WHERE "did" = ${did} AND "createdAt" >= ${toSqliteIso(since)}
    ) < ${PLAY_VERIFY_LIMIT_PER_MINUTE}
    AND (
      SELECT COUNT(*) FROM "PlayVerifyCall"
      WHERE "createdAt" >= ${toSqliteIso(since)}
    ) < CASE
      WHEN (
        (SELECT COUNT(*) FROM "PlayVerifyFailure"
          WHERE "did" = ${did} AND "createdAt" >= ${toSqliteIso(backoffSince)}) = 0
        AND (SELECT COUNT(*) FROM "PlayVerifyCall"
             WHERE "did" = ${did} AND "createdAt" >= ${toSqliteIso(backoffSince)}) = 0
      )
      THEN ${MAX_GOOGLE_CALLS_PER_MINUTE}
      ELSE ${MAX_GOOGLE_CALLS_PER_MINUTE - BUYER_RESERVED_CALLS_PER_MINUTE}
    END
  `;
  return inserted > 0;
}

/**
 * Record that `did`'s token was refused — either rejected by Google or refused
 * by this route. Feeds the back-off and marks the account as one that draws
 * from the smaller share of the deployment-wide ceiling in
 * {@link allowPlayVerifyCall}.
 */
export async function recordPlayVerifyFailure(did: string, now: Date = new Date()): Promise<void> {
  // Best-effort: a failure to log a refusal must not turn the route's 4xx/502
  // response into a 500, so a D1 hiccup here degrades to "no back-off
  // recorded" rather than an error response.
  try {
    await prisma.playVerifyFailure.create({
      data: { did, createdAt: now },
    });
  } catch (err) {
    // Log the error name only, per the db.ts redaction rule: a Prisma/D1
    // error's message can embed query arguments (e.g. the did), so it must not
    // be logged verbatim.
    log.warn('play.verify_failure.record_failed', {
      did,
      err: err instanceof Error ? err.name : 'unknown',
    });
  }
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
