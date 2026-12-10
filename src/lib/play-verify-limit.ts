// Per-account limit on POST /api/subscriptions/play/verify. Every attempt
// costs one call to the Android Publisher API on the shared billing service
// account, so one account looping the route must not be able to spend the
// quota that every real verification and RTDN sync depends on.

import { prisma, toSqliteIso } from '@/lib/db';

/** Most verify calls one account may make per minute before getting 429. */
export const PLAY_VERIFY_LIMIT_PER_MINUTE = 5;

const WINDOW_MS = 60_000;

/**
 * Record one verify attempt for `did` and report whether it is within the
 * per-minute limit. The count and the insert are one statement — D1 has no
 * transactions, so a separate count-then-create would let concurrent calls
 * all read the count under the limit and all pass (same shape as
 * claimWeeklyShowSlot in src/lib/weekly-show-limit.ts).
 */
export async function allowPlayVerifyCall(did: string, now: Date = new Date()): Promise<boolean> {
  const since = new Date(now.getTime() - WINDOW_MS);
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

// Rows are only meaningful inside the limit window; the cron sweep drops the
// rest so the table stays at the size of one minute of traffic.
const PRUNE_OLDER_THAN_MS = 10 * 60_000;

/**
 * Delete PlayVerifyCall rows older than the prune horizon. Called from the
 * cron sweep (src/app/api/subscriptions/play/verify/prune/route.ts).
 */
export async function pruneOldPlayVerifyCalls(now: Date = new Date()): Promise<number> {
  const { count } = await prisma.playVerifyCall.deleteMany({
    where: { createdAt: { lt: new Date(now.getTime() - PRUNE_OLDER_THAN_MS) } },
  });
  return count;
}
