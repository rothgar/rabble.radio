// src/lib/admin.ts
//
// Platform admin dashboard: overview counts, build version and per-user
// ban/kick actions. Reading /admin and acting through POST /api/admin/users
// is limited to the DIDs listed in the ADMIN_DIDS environment
// variable (comma separated) — the same allowlist shape as FEEDBACK_ADMIN_DIDS
// and REPORT_ADMIN_DIDS (src/lib/feedback.ts, src/lib/reports.ts).
//
// A ban is account-level: getCurrentUser (src/lib/session.ts) treats a
// banned DID as signed out everywhere, and the OAuth callback refuses to
// start a new session for one. Banning also disconnects the user from any
// room they are currently in; kicking alone does the disconnect without the
// persistent ban.
//
// Moderator (issue #459): MODERATOR_DIDS, a second allowlist, may ban, unban
// and kick, and read /admin's user list, moderation log and reports queue —
// nothing else. `isAdmin` keeps its current meaning everywhere and gains no
// new callers: a moderator is a separate predicate (`canModerate`) that
// never reaches the four other places `isAdmin` grants power outside
// /admin — the admin plan tier (src/lib/plans.ts), the host-eligibility
// bypass (src/lib/host-eligibility.ts) and the hostless-show/rate-limit
// bypasses (src/app/api/spaces/route.ts). Widening `isAdmin` itself, or
// making moderators a subset of it, would hand every moderator those too.

import { prisma, toSqliteIso } from '@/lib/db';
import { removeParticipant, roomNameForSpace, ROOM_MAX_PARTICIPANTS } from '@/lib/livekit';
import { recordLeave } from '@/lib/metrics';
import { endLiveShow } from '@/lib/live';
import { logger } from '@/lib/logger';
import { didAllowlist, isAllowlisted } from '@/lib/did-allowlist';
import { GIFTABLE_PLANS, type Plan } from '@/lib/plans';
import { REPORT_REASON_MAX } from '@/lib/reports';

/** Parse ADMIN_DIDS (DIDs, comma separated). */
export function adminDids(env: Record<string, string | undefined> = process.env): Set<string> {
  return didAllowlist(env.ADMIN_DIDS);
}

export function isAdmin(
  user: { did: string; handle: string } | null | undefined,
  env: Record<string, string | undefined> = process.env
): boolean {
  return isAllowlisted(user, adminDids(env));
}

/** Parse MODERATOR_DIDS (DIDs, comma separated). */
export function moderatorDids(env: Record<string, string | undefined> = process.env): Set<string> {
  return didAllowlist(env.MODERATOR_DIDS);
}

export function isModerator(
  user: { did: string; handle: string } | null | undefined,
  env: Record<string, string | undefined> = process.env
): boolean {
  return isAllowlisted(user, moderatorDids(env));
}

/** May read /admin and act on POST /api/admin/users: an admin or a moderator. */
export function canModerate(
  user: { did: string; handle: string } | null | undefined,
  env: Record<string, string | undefined> = process.env
): boolean {
  return isAdmin(user, env) || isModerator(user, env);
}

/**
 * A DID in either allowlist — a moderator may not ban, unban or kick one of
 * these unless they are themselves an admin (src/app/api/admin/users/route.ts).
 * A DID in both lists is an admin: `isAdmin` wins wherever the two differ,
 * so this only widens who counts as protected, never who may act.
 */
export function isProtectedTarget(did: string, env: Record<string, string | undefined> = process.env): boolean {
  const target = { did };
  return isAllowlisted(target, adminDids(env)) || isAllowlisted(target, moderatorDids(env));
}

export interface PlatformOverview {
  totalUsers: number;
  bannedUsers: number;
  totalShows: number;
  liveNow: number;
  totalSessions: number;
  /** Short git SHA baked into this build (next.config.js), or null. */
  buildId: string | null;
}

export async function getPlatformOverview(): Promise<PlatformOverview> {
  const [totalUsers, bannedUsers, totalShows, liveNow, totalSessions] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { bannedAt: { not: null } } }),
    prisma.space.count(),
    prisma.space.count({ where: { isLive: true } }),
    prisma.showSession.count(),
  ]);
  return {
    totalUsers,
    bannedUsers,
    totalShows,
    liveNow,
    totalSessions,
    buildId: process.env.NEXT_PUBLIC_BUILD_ID ?? null,
  };
}

export interface ActivityWindow {
  /** The last 7 days. */
  current: number;
  /** The 7 days before that. */
  previous: number;
}

export interface WeeklyActivityPoint {
  /** ISO date (yyyy-mm-dd) the 7-day bucket starts on. */
  weekStart: string;
  signUps: number;
  showsHosted: number;
  listenerJoins: number;
}

export interface PlatformActivity {
  signUps: ActivityWindow;
  showsHosted: ActivityWindow;
  hoursHosted: ActivityWindow;
  listenerJoins: ActivityWindow;
  distinctListeners: ActivityWindow;
  peakConcurrentListeners: ActivityWindow;
  reactions: ActivityWindow;
  likes: ActivityWindow;
  /** Last 12 weeks, most recent (last 7 days) first. */
  weeklySeries: WeeklyActivityPoint[];
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const WEEKS_OF_SERIES = 12;

function toNumber(value: unknown): number {
  return value === null || value === undefined ? 0 : Number(value);
}

/** Turns `{ week, count }` rows (week 0 = last 7 days, 11 = 12 weeks ago)
 * into a dense 12-length array in the same order, zero-filling gaps. */
function seriesFromBuckets(rows: { week: bigint | number; count: bigint | number }[]): number[] {
  const byWeek = new Map(rows.map((r) => [Number(r.week), toNumber(r.count)]));
  return Array.from({ length: WEEKS_OF_SERIES }, (_, i) => byWeek.get(i) ?? 0);
}

/**
 * Sign-ups, shows, listening and engagement for the last 7 days next to the
 * 7 days before that, plus a 12-week weekly series — the "is the platform
 * active right now" section above the user list (issue #178). Every query
 * is a single aggregate (conditional SUM/MAX/COUNT DISTINCT) over a range
 * scan on an indexed date column (`prisma/d1/0015_activity_indexes.sql`),
 * never a row scan reduced in JS.
 */
export async function getPlatformActivity(now: Date = new Date()): Promise<PlatformActivity> {
  const nowIso = toSqliteIso(now);
  const last7Iso = toSqliteIso(new Date(now.getTime() - WEEK_MS));
  const prev7Iso = toSqliteIso(new Date(now.getTime() - 2 * WEEK_MS));
  const seriesStartIso = toSqliteIso(new Date(now.getTime() - WEEKS_OF_SERIES * WEEK_MS));

  const [
    [signUpsRow],
    [sessionsRow],
    [participationRow],
    [reactionsRow],
    [likesRow],
    signUpWeeks,
    showWeeks,
    joinWeeks,
  ] = await Promise.all([
    prisma.$queryRaw<{ current: number; previous: number }[]>`
      SELECT
        COALESCE(SUM(CASE WHEN "createdAt" >= ${last7Iso} THEN 1 ELSE 0 END), 0) AS current,
        COALESCE(SUM(CASE WHEN "createdAt" < ${last7Iso} THEN 1 ELSE 0 END), 0) AS previous
      FROM "User"
      WHERE "createdAt" >= ${prev7Iso} AND "createdAt" < ${nowIso}
    `,
    prisma.$queryRaw<
      {
        showsCurrent: number;
        showsPrevious: number;
        secondsCurrent: number;
        secondsPrevious: number;
        peakCurrent: number | null;
        peakPrevious: number | null;
      }[]
    >`
      SELECT
        COALESCE(SUM(CASE WHEN "startedAt" >= ${last7Iso} THEN 1 ELSE 0 END), 0) AS showsCurrent,
        COALESCE(SUM(CASE WHEN "startedAt" < ${last7Iso} THEN 1 ELSE 0 END), 0) AS showsPrevious,
        COALESCE(SUM(CASE WHEN "startedAt" >= ${last7Iso} THEN "durationSeconds" ELSE 0 END), 0) AS secondsCurrent,
        COALESCE(SUM(CASE WHEN "startedAt" < ${last7Iso} THEN "durationSeconds" ELSE 0 END), 0) AS secondsPrevious,
        MAX(CASE WHEN "startedAt" >= ${last7Iso} THEN "peakListeners" END) AS peakCurrent,
        MAX(CASE WHEN "startedAt" < ${last7Iso} THEN "peakListeners" END) AS peakPrevious
      FROM "ShowSession"
      WHERE "startedAt" >= ${prev7Iso} AND "startedAt" < ${nowIso}
    `,
    prisma.$queryRaw<
      { joinsCurrent: number; joinsPrevious: number; distinctCurrent: number; distinctPrevious: number }[]
    >`
      SELECT
        COALESCE(SUM(CASE WHEN "joinedAt" >= ${last7Iso} THEN 1 ELSE 0 END), 0) AS joinsCurrent,
        COALESCE(SUM(CASE WHEN "joinedAt" < ${last7Iso} THEN 1 ELSE 0 END), 0) AS joinsPrevious,
        COUNT(DISTINCT CASE WHEN "joinedAt" >= ${last7Iso} AND "anonymous" = 0 THEN "identity" END) AS distinctCurrent,
        COUNT(DISTINCT CASE WHEN "joinedAt" < ${last7Iso} AND "anonymous" = 0 THEN "identity" END) AS distinctPrevious
      FROM "ShowParticipation"
      WHERE "role" = 'listener' AND "joinedAt" >= ${prev7Iso} AND "joinedAt" < ${nowIso}
    `,
    prisma.$queryRaw<{ current: number; previous: number }[]>`
      SELECT
        COALESCE(SUM(CASE WHEN "createdAt" >= ${last7Iso} THEN 1 ELSE 0 END), 0) AS current,
        COALESCE(SUM(CASE WHEN "createdAt" < ${last7Iso} THEN 1 ELSE 0 END), 0) AS previous
      FROM "ShowReaction"
      WHERE "createdAt" >= ${prev7Iso} AND "createdAt" < ${nowIso}
    `,
    prisma.$queryRaw<{ current: number; previous: number }[]>`
      SELECT
        COALESCE(SUM(CASE WHEN "createdAt" >= ${last7Iso} THEN 1 ELSE 0 END), 0) AS current,
        COALESCE(SUM(CASE WHEN "createdAt" < ${last7Iso} THEN 1 ELSE 0 END), 0) AS previous
      FROM "ShowLike"
      WHERE "createdAt" >= ${prev7Iso} AND "createdAt" < ${nowIso}
    `,
    prisma.$queryRaw<{ week: number; count: number }[]>`
      SELECT CAST((julianday(${nowIso}) - julianday("createdAt")) / 7 AS INTEGER) AS week, COUNT(*) AS count
      FROM "User"
      WHERE "createdAt" > ${seriesStartIso} AND "createdAt" < ${nowIso}
      GROUP BY week
    `,
    prisma.$queryRaw<{ week: number; count: number }[]>`
      SELECT CAST((julianday(${nowIso}) - julianday("startedAt")) / 7 AS INTEGER) AS week, COUNT(*) AS count
      FROM "ShowSession"
      WHERE "startedAt" > ${seriesStartIso} AND "startedAt" < ${nowIso}
      GROUP BY week
    `,
    prisma.$queryRaw<{ week: number; count: number }[]>`
      SELECT CAST((julianday(${nowIso}) - julianday("joinedAt")) / 7 AS INTEGER) AS week, COUNT(*) AS count
      FROM "ShowParticipation"
      WHERE "role" = 'listener' AND "joinedAt" > ${seriesStartIso} AND "joinedAt" < ${nowIso}
      GROUP BY week
    `,
  ]);

  const signUpSeries = seriesFromBuckets(signUpWeeks);
  const showSeries = seriesFromBuckets(showWeeks);
  const joinSeries = seriesFromBuckets(joinWeeks);
  const weeklySeries: WeeklyActivityPoint[] = Array.from({ length: WEEKS_OF_SERIES }, (_, i) => ({
    weekStart: new Date(now.getTime() - (i + 1) * WEEK_MS).toISOString().slice(0, 10),
    signUps: signUpSeries[i],
    showsHosted: showSeries[i],
    listenerJoins: joinSeries[i],
  }));

  return {
    signUps: { current: toNumber(signUpsRow?.current), previous: toNumber(signUpsRow?.previous) },
    showsHosted: { current: toNumber(sessionsRow?.showsCurrent), previous: toNumber(sessionsRow?.showsPrevious) },
    hoursHosted: {
      current: Math.round((toNumber(sessionsRow?.secondsCurrent) / 3600) * 10) / 10,
      previous: Math.round((toNumber(sessionsRow?.secondsPrevious) / 3600) * 10) / 10,
    },
    listenerJoins: {
      current: toNumber(participationRow?.joinsCurrent),
      previous: toNumber(participationRow?.joinsPrevious),
    },
    distinctListeners: {
      current: toNumber(participationRow?.distinctCurrent),
      previous: toNumber(participationRow?.distinctPrevious),
    },
    peakConcurrentListeners: {
      current: toNumber(sessionsRow?.peakCurrent),
      previous: toNumber(sessionsRow?.peakPrevious),
    },
    reactions: { current: toNumber(reactionsRow?.current), previous: toNumber(reactionsRow?.previous) },
    likes: { current: toNumber(likesRow?.current), previous: toNumber(likesRow?.previous) },
    weeklySeries,
  };
}

// ---------------------------------------------------------------------------
// Per-user hosting and listening stats, and leaderboards (issue #477)
// ---------------------------------------------------------------------------
//
// "Hosting" hours are a user's own involvement: every second their own
// ShowSession ran (hostDid, an open one counted up to now) plus every second
// they spent on stage as a guest in someone else's (ShowParticipation.
// stageSeconds, plus the live stretch while stageSince is still open). Two
// users on the same show's stage each add their own hours, so summed across
// users this exceeds the show's own wall-clock length; that's intentional —
// it is a personal total, not room-time. "Listening" hours are
// ShowParticipation.listenSeconds (plus any open listenSince stretch): time
// in the room while off stage, accumulated the same way stageSeconds is so a
// leave-and-rejoin's away gap is never counted (src/lib/metrics.ts).
//
// Anonymous identities never surface here individually — getListeningLeaderboard
// excludes them, and getUserStatsForAdmin only ever joins against signed-in
// User rows — but DO feed the platform-wide anonymous listening total in
// getPlatformStatsTotals, since cost estimates need every listener counted
// somewhere.

const DAY_MS = 24 * 60 * 60 * 1000;

export type StatsWindow = '7d' | '30d' | 'all';

export const STATS_WINDOWS: readonly StatsWindow[] = ['7d', '30d', 'all'];

/** Before the platform existed: an "all time" lower bound every row's
 * `startedAt` always clears, so every query below can stay one unconditional
 * range scan instead of branching its SQL text per window. */
const EPOCH_ISO = '0000-01-01T00:00:00+00:00';

function windowStartIso(window: StatsWindow, now: Date): string {
  if (window === 'all') return EPOCH_ISO;
  const days = window === '7d' ? 7 : 30;
  return toSqliteIso(new Date(now.getTime() - days * DAY_MS));
}

export interface StatsLeaderboardRow {
  did: string;
  handle: string;
  displayName: string | null;
  avatarUrl: string | null;
  bannedAt: Date | null;
  hours: number;
  shows: number;
}

async function joinUserProfiles(
  rows: { did: string; seconds: unknown; shows: unknown }[]
): Promise<StatsLeaderboardRow[]> {
  if (rows.length === 0) return [];
  const users = await prisma.user.findMany({
    where: { did: { in: rows.map((r) => r.did) } },
    select: { did: true, handle: true, displayName: true, avatarUrl: true, bannedAt: true },
  });
  const byDid = new Map(users.map((u) => [u.did, u]));
  return rows.map((r) => {
    const u = byDid.get(r.did);
    return {
      did: r.did,
      handle: u?.handle ?? '',
      displayName: u?.displayName ?? null,
      avatarUrl: u?.avatarUrl ?? null,
      bannedAt: u?.bannedAt ?? null,
      hours: Math.round((toNumber(r.seconds) / 3600) * 10) / 10,
      shows: toNumber(r.shows),
    };
  });
}

/**
 * Top hosts by hours (own shows, up to `now` for an open one, plus guest
 * stage time elsewhere) within `window`. "Shows" counts only sessions they
 * hosted, matching the "shows hosted" column in `getUserStatsForAdmin`.
 *
 * A session counts as hosted by its owner *and* by each accepted co-host of
 * its Space (issue #864); a co-host's own-show stage time is hosting, not
 * guest stage time, so it is excluded from the guest branch below.
 */
export async function getHostingLeaderboard(
  window: StatsWindow,
  now: Date = new Date(),
  limit = 10
): Promise<StatsLeaderboardRow[]> {
  const nowIso = toSqliteIso(now);
  const startIso = windowStartIso(window, now);
  const take = Math.min(Math.max(limit, 1), 100);

  const rows = await prisma.$queryRaw<{ did: string; seconds: unknown; shows: unknown }[]>`
    SELECT did, SUM(seconds) AS seconds, SUM(shows) AS shows FROM (
      SELECT "hostDid" AS did,
        SUM(CASE WHEN "endedAt" IS NULL
          THEN CAST((julianday(${nowIso}) - julianday("startedAt")) * 86400 AS INTEGER)
          ELSE "durationSeconds" END) AS seconds,
        COUNT(*) AS shows
      FROM "ShowSession"
      WHERE "startedAt" >= ${startIso} AND "startedAt" < ${nowIso}
      GROUP BY "hostDid"
      UNION ALL
      SELECT sh."did" AS did,
        SUM(CASE WHEN s."endedAt" IS NULL
          THEN CAST((julianday(${nowIso}) - julianday(s."startedAt")) * 86400 AS INTEGER)
          ELSE s."durationSeconds" END) AS seconds,
        COUNT(*) AS shows
      FROM "ShowHost" sh
      JOIN "ShowSession" s ON s."spaceId" = sh."spaceId"
      WHERE sh."status" = 'accepted'
        AND s."startedAt" >= ${startIso} AND s."startedAt" < ${nowIso}
      GROUP BY sh."did"
      UNION ALL
      SELECT p."identity" AS did,
        SUM(p."stageSeconds" + CASE WHEN p."stageSince" IS NOT NULL
          THEN CAST((julianday(${nowIso}) - julianday(p."stageSince")) * 86400 AS INTEGER)
          ELSE 0 END) AS seconds,
        0 AS shows
      FROM "ShowParticipation" p
      JOIN "ShowSession" s ON s."id" = p."sessionId"
      WHERE s."hostDid" != p."identity"
        AND NOT EXISTS (SELECT 1 FROM "ShowHost" sh WHERE sh."spaceId" = s."spaceId" AND sh."did" = p."identity" AND sh."status" = 'accepted')
        AND p."role" != 'listener'
        AND s."startedAt" >= ${startIso} AND s."startedAt" < ${nowIso}
      GROUP BY p."identity"
    )
    GROUP BY did
    ORDER BY seconds DESC
    LIMIT ${take}
  `;
  return joinUserProfiles(rows);
}

/**
 * Top listeners by hours in the room off stage (`listenSeconds`, plus a
 * still-open stretch) within `window`. Anonymous identities never appear
 * here (issue #477) — their total is in `getPlatformStatsTotals` instead.
 */
export async function getListeningLeaderboard(
  window: StatsWindow,
  now: Date = new Date(),
  limit = 10
): Promise<StatsLeaderboardRow[]> {
  const nowIso = toSqliteIso(now);
  const startIso = windowStartIso(window, now);
  const take = Math.min(Math.max(limit, 1), 100);

  const rows = await prisma.$queryRaw<{ did: string; seconds: unknown; shows: unknown }[]>`
    SELECT p."identity" AS did,
      SUM(p."listenSeconds" + CASE WHEN p."listenSince" IS NOT NULL
        THEN CAST((julianday(${nowIso}) - julianday(p."listenSince")) * 86400 AS INTEGER)
        ELSE 0 END) AS seconds,
      COUNT(*) AS shows
    FROM "ShowParticipation" p
    JOIN "ShowSession" s ON s."id" = p."sessionId"
    WHERE s."hostDid" != p."identity" AND p."anonymous" = 0
      AND NOT EXISTS (SELECT 1 FROM "ShowHost" sh WHERE sh."spaceId" = s."spaceId" AND sh."did" = p."identity" AND sh."status" = 'accepted')
      AND s."startedAt" >= ${startIso} AND s."startedAt" < ${nowIso}
    GROUP BY p."identity"
    ORDER BY seconds DESC
    LIMIT ${take}
  `;
  return joinUserProfiles(rows);
}

export interface PlatformStatsTotals {
  hoursHosted: number;
  signedInListeningHours: number;
  anonymousListeningHours: number;
  /** False when `ShowParticipation` has no rows at all — the LiveKit webhook
   * (src/app/api/livekit/webhook/route.ts) isn't configured on every
   * project, so zero here means "no data", not "nobody listened". */
  hasParticipationData: boolean;
}

export async function getPlatformStatsTotals(
  window: StatsWindow,
  now: Date = new Date()
): Promise<PlatformStatsTotals> {
  const nowIso = toSqliteIso(now);
  const startIso = windowStartIso(window, now);

  const [[hostedRow], [listenRow], [presenceRow]] = await Promise.all([
    prisma.$queryRaw<{ seconds: unknown }[]>`
      SELECT COALESCE(SUM(CASE WHEN "endedAt" IS NULL
        THEN CAST((julianday(${nowIso}) - julianday("startedAt")) * 86400 AS INTEGER)
        ELSE "durationSeconds" END), 0) AS seconds
      FROM "ShowSession"
      WHERE "startedAt" >= ${startIso} AND "startedAt" < ${nowIso}
    `,
    prisma.$queryRaw<{ signedIn: unknown; anon: unknown }[]>`
      SELECT
        COALESCE(SUM(CASE WHEN p."anonymous" = 0 THEN p."listenSeconds" + CASE WHEN p."listenSince" IS NOT NULL
          THEN CAST((julianday(${nowIso}) - julianday(p."listenSince")) * 86400 AS INTEGER) ELSE 0 END
          ELSE 0 END), 0) AS signedIn,
        COALESCE(SUM(CASE WHEN p."anonymous" = 1 THEN p."listenSeconds" + CASE WHEN p."listenSince" IS NOT NULL
          THEN CAST((julianday(${nowIso}) - julianday(p."listenSince")) * 86400 AS INTEGER) ELSE 0 END
          ELSE 0 END), 0) AS anon
      FROM "ShowParticipation" p
      JOIN "ShowSession" s ON s."id" = p."sessionId"
      WHERE s."hostDid" != p."identity"
        AND NOT EXISTS (SELECT 1 FROM "ShowHost" sh WHERE sh."spaceId" = s."spaceId" AND sh."did" = p."identity" AND sh."status" = 'accepted')
        AND s."startedAt" >= ${startIso} AND s."startedAt" < ${nowIso}
    `,
    prisma.$queryRaw<{ hasRows: unknown }[]>`SELECT EXISTS(SELECT 1 FROM "ShowParticipation") AS hasRows`,
  ]);

  return {
    hoursHosted: Math.round((toNumber(hostedRow?.seconds) / 3600) * 10) / 10,
    signedInListeningHours: Math.round((toNumber(listenRow?.signedIn) / 3600) * 10) / 10,
    anonymousListeningHours: Math.round((toNumber(listenRow?.anon) / 3600) * 10) / 10,
    hasParticipationData: toNumber(presenceRow?.hasRows) > 0,
  };
}

export interface AdminUserStatsRow {
  hoursHosted: number;
  hoursGuested: number;
  hoursListened: number;
  showsHosted: number;
  lastActiveAt: Date | null;
}

/**
 * All-time per-user totals backing the admin users table's extra columns
 * (issue #477), keyed by DID. One query, aggregated in SQL across every
 * user, rather than one round trip per row.
 */
export async function getUserStatsForAdmin(now: Date = new Date()): Promise<Map<string, AdminUserStatsRow>> {
  const nowIso = toSqliteIso(now);

  const rows = await prisma.$queryRaw<
    {
      did: string;
      hostedSeconds: unknown;
      showsHosted: unknown;
      guestSeconds: unknown;
      listenedSeconds: unknown;
      lastActiveAt: string | null;
    }[]
  >`
    SELECT
      u."did" AS did,
      COALESCE(hosted.seconds, 0) AS hostedSeconds,
      COALESCE(hosted.shows, 0) AS showsHosted,
      COALESCE(guested.seconds, 0) AS guestSeconds,
      COALESCE(listened.seconds, 0) AS listenedSeconds,
      lastActive.lastActiveAt AS lastActiveAt
    FROM "User" u
    LEFT JOIN (
      -- Hosting = the owner's own sessions plus every session of a space the
      -- user is an accepted co-host of (issue #864): a co-host's time on a show
      -- they co-host is hosting, not guesting or listening.
      SELECT did, SUM(seconds) AS seconds, SUM(shows) AS shows FROM (
        SELECT "hostDid" AS did,
          SUM(CASE WHEN "endedAt" IS NULL
            THEN CAST((julianday(${nowIso}) - julianday("startedAt")) * 86400 AS INTEGER)
            ELSE "durationSeconds" END) AS seconds,
          COUNT(*) AS shows
        FROM "ShowSession"
        GROUP BY "hostDid"
        UNION ALL
        SELECT sh."did" AS did,
          SUM(CASE WHEN s."endedAt" IS NULL
            THEN CAST((julianday(${nowIso}) - julianday(s."startedAt")) * 86400 AS INTEGER)
            ELSE s."durationSeconds" END) AS seconds,
          COUNT(*) AS shows
        FROM "ShowHost" sh
        JOIN "ShowSession" s ON s."spaceId" = sh."spaceId"
        WHERE sh."status" = 'accepted'
        GROUP BY sh."did"
      ) AS host_rows
      GROUP BY did
    ) hosted ON hosted.did = u."did"
    LEFT JOIN (
      SELECT p."identity" AS did,
        SUM(p."stageSeconds" + CASE WHEN p."stageSince" IS NOT NULL
          THEN CAST((julianday(${nowIso}) - julianday(p."stageSince")) * 86400 AS INTEGER)
          ELSE 0 END) AS seconds
      FROM "ShowParticipation" p
      JOIN "ShowSession" s ON s."id" = p."sessionId"
      WHERE s."hostDid" != p."identity"
        AND NOT EXISTS (SELECT 1 FROM "ShowHost" sh WHERE sh."spaceId" = s."spaceId" AND sh."did" = p."identity" AND sh."status" = 'accepted')
        AND p."role" != 'listener'
      GROUP BY p."identity"
    ) guested ON guested.did = u."did"
    LEFT JOIN (
      SELECT p."identity" AS did,
        SUM(p."listenSeconds" + CASE WHEN p."listenSince" IS NOT NULL
          THEN CAST((julianday(${nowIso}) - julianday(p."listenSince")) * 86400 AS INTEGER)
          ELSE 0 END) AS seconds
      FROM "ShowParticipation" p
      JOIN "ShowSession" s ON s."id" = p."sessionId"
      WHERE s."hostDid" != p."identity"
        AND NOT EXISTS (SELECT 1 FROM "ShowHost" sh WHERE sh."spaceId" = s."spaceId" AND sh."did" = p."identity" AND sh."status" = 'accepted')
      GROUP BY p."identity"
    ) listened ON listened.did = u."did"
    LEFT JOIN (
      SELECT "identity" AS did, MAX("joinedAt") AS lastActiveAt
      FROM "ShowParticipation"
      GROUP BY "identity"
    ) lastActive ON lastActive.did = u."did"
  `;

  return new Map(
    rows.map((r) => [
      r.did,
      {
        hoursHosted: Math.round((toNumber(r.hostedSeconds) / 3600) * 10) / 10,
        hoursGuested: Math.round((toNumber(r.guestSeconds) / 3600) * 10) / 10,
        hoursListened: Math.round((toNumber(r.listenedSeconds) / 3600) * 10) / 10,
        showsHosted: toNumber(r.showsHosted),
        lastActiveAt: r.lastActiveAt ? new Date(r.lastActiveAt) : null,
      },
    ])
  );
}

export interface LocaleStatsRow {
  locale: string;
  users: number;
  hoursListened: number;
}

/**
 * How many users have each stored locale (`User.locale`, src/lib/locale.ts)
 * and their all-time listening hours (issue #500: judging whether the
 * Japanese trial works). Takes `getUserStatsForAdmin`'s per-user totals as
 * an input rather than recomputing them — the admin page already runs that
 * query once for its own user table, and it's the heaviest one on the page.
 */
export async function getLocaleStats(
  statsByDid: Map<string, AdminUserStatsRow>
): Promise<LocaleStatsRow[]> {
  const users = await prisma.user.findMany({ select: { did: true, locale: true } });
  const byLocale = new Map<string, { users: number; hours: number }>();
  for (const u of users) {
    const entry = byLocale.get(u.locale) ?? { users: 0, hours: 0 };
    entry.users += 1;
    entry.hours += statsByDid.get(u.did)?.hoursListened ?? 0;
    byLocale.set(u.locale, entry);
  }
  return Array.from(byLocale.entries())
    .map(([locale, { users: userCount, hours }]) => ({
      locale,
      users: userCount,
      hoursListened: Math.round(hours * 10) / 10,
    }))
    .sort((a, b) => b.users - a.users);
}

export interface AdminUserRow {
  did: string;
  handle: string;
  displayName: string | null;
  createdAt: Date;
  bannedAt: Date | null;
  banReason: string | null;
  /** Show-limit override (issue #476, src/lib/show-limits.ts). Null = default. */
  maxListeners: number | null;
  maxShowMinutes: number | null;
  /** Expiry for the override above; null means it never expires. */
  limitsUntil: Date | null;
  /** Admin-gifted plan (issue #478, src/lib/plans.ts). Null = no gift. */
  giftPlan: string | null;
  /** Expiry for the gift above; null means it never expires. */
  giftPlanUntil: Date | null;
}

const userSelect = {
  did: true,
  handle: true,
  displayName: true,
  createdAt: true,
  bannedAt: true,
  banReason: true,
  maxListeners: true,
  maxShowMinutes: true,
  limitsUntil: true,
  giftPlan: true,
  giftPlanUntil: true,
} as const;

/**
 * D1 throws `LIKE or GLOB pattern too complex` once `%<needle>%` passes 50
 * bytes, so the needle itself is capped at 48 (issue #596). Measured in
 * UTF-8 bytes, not UTF-16 code units: a pasted multibyte needle (CJK,
 * emoji) can be 48 characters long and still over 48 bytes (REVIEW.md).
 */
const MAX_LIKE_NEEDLE_BYTES = 48;

/** Truncates `s` to at most `maxBytes` of UTF-8, never splitting a multi-byte character. */
function truncateToUtf8Bytes(s: string, maxBytes: number): string {
  const bytes = new TextEncoder().encode(s);
  if (bytes.length <= maxBytes) return s;
  return new TextDecoder().decode(bytes.subarray(0, maxBytes), { stream: true });
}

/**
 * `limit` newest accounts, or, with `query` set, up to `limit` accounts
 * (still capped at 500) whose handle or DID contains it (issue #556: the
 * default list is capped, so an older account is otherwise unreachable from
 * `/admin` however well an admin knows its handle) — callers that want an
 * exhaustive search should pass a higher `limit` when `query` is set. A
 * leading `@` is stripped so a pasted handle still matches. `%` and `_`,
 * `contains`'s LIKE wildcards, are stripped rather than escaped (Prisma's
 * `contains` has no `ESCAPE` clause): an atproto handle or DID can never
 * contain either, so a query made only of them matches nothing and one
 * mixing them with other text is searched for without them (issue #596).
 * C0 control characters (including NUL) are stripped the same way: SQLite's
 * LIKE reads the pattern as a C string and stops at a NUL, so `%\0zzzz%`
 * would otherwise degrade to a bare `%` and match every account (issue #599).
 */
export async function listUsersForAdmin(limit = 50, query?: string): Promise<AdminUserRow[]> {
  const trimmed = query?.trim().replace(/^@/, '');
  const needle = trimmed
    ? truncateToUtf8Bytes(trimmed.replace(/[%_\x00-\x1f]/g, ''), MAX_LIKE_NEEDLE_BYTES)
    : undefined;
  if (trimmed && !needle) return [];
  return prisma.user.findMany({
    where: needle ? { OR: [{ handle: { contains: needle } }, { did: { contains: needle } }] } : undefined,
    orderBy: { createdAt: 'desc' },
    take: Math.max(1, Math.min(limit, 500)),
    select: userSelect,
  });
}

export class AdminActionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AdminActionError';
  }
}

/** Who performed a ban, unban or kick — written into its ModerationAction row. */
export interface ModerationActor {
  did: string;
  handle: string;
}

export type ModerationActionType = 'ban' | 'unban' | 'kick';

export interface ModerationActionRow {
  id: string;
  actorDid: string;
  actorHandle: string | null;
  action: ModerationActionType;
  targetDid: string;
  targetHandle: string | null;
  reason: string | null;
  createdAt: Date;
}

/**
 * Writes the audit row before the action it describes is applied: D1 has no
 * real transactions (src/lib/db.ts), so of "logged but failed" and
 * "succeeded but unlogged", the first is the safe failure for an audit
 * trail (issue #459).
 */
async function recordModerationAction(
  actor: ModerationActor,
  action: ModerationActionType,
  target: { did: string; handle: string | null },
  reason: string | null = null
): Promise<void> {
  await prisma.moderationAction.create({
    data: {
      actorDid: actor.did,
      actorHandle: actor.handle,
      action,
      targetDid: target.did,
      targetHandle: target.handle,
      reason,
    },
  });
}

/**
 * Newest first, for /admin's moderation log (issue #459), optionally narrowed
 * to one `action` so a ban buried under newer rows from one actor's repeat
 * kicks can still surface (issue #645).
 */
export async function listModerationActions(
  limit = 100,
  action?: ModerationActionType
): Promise<ModerationActionRow[]> {
  const rows = await prisma.moderationAction.findMany({
    where: action ? { action } : undefined,
    orderBy: { createdAt: 'desc' },
    take: Math.max(1, Math.min(limit, 500)),
  });
  return rows as unknown as ModerationActionRow[];
}

interface DisconnectTargets {
  active: { spaceId: string }[];
  hosted: { id: string }[];
}

/** The rooms `did` currently holds an open presence in, and any show they
 * currently host live — what `disconnectFromPlatform` would act on. Split out
 * so `kickFromPlatform` can look before it logs (issue #645). */
async function findDisconnectTargets(did: string): Promise<DisconnectTargets> {
  const [active, hosted] = await Promise.all([
    prisma.showParticipation.findMany({
      where: { identity: did, leftAt: null },
      select: { spaceId: true },
    }),
    prisma.space.findMany({
      where: { hostId: did, isLive: true },
      select: { id: true },
    }),
  ]);
  return { active, hosted };
}

/**
 * Disconnects `did` from every room they currently hold an open presence in,
 * and ends any show they currently host live (src/lib/live.ts) — otherwise a
 * kicked or banned host's Space would stay isLive forever, since the normal
 * "end show" route requires the host's own, no-longer-usable session. Not
 * recorded itself: `banUser` calls this directly so a ban writes one `ban`
 * row, never also the kick it performs internally. `targets`, when the
 * caller already looked (`kickFromPlatform`), skips fetching them again.
 */
async function disconnectFromPlatform(did: string, targets?: DisconnectTargets): Promise<number> {
  const { active, hosted } = targets ?? (await findDisconnectTargets(did));
  let kicked = 0;
  for (const { spaceId } of active) {
    const removed = await removeParticipant(roomNameForSpace(spaceId), did);
    if (removed) kicked += 1;
    await recordLeave({ spaceId, identity: did });
  }

  for (const { id: spaceId } of hosted) {
    try {
      await endLiveShow(spaceId, { did });
    } catch (err) {
      logger.error('admin.end_live_show_failed', { err, spaceId, did });
    }
  }

  return kicked;
}

/** Clamps a moderation reason to REPORT_REASON_MAX, the same cap `createReport`
 * enforces (src/lib/reports.ts) — truncated, not rejected: a ban or kick the
 * caller already approved should never fail just because its reason ran long. */
function clampReason(reason: string | null | undefined): string | null {
  const trimmed = reason?.trim();
  if (!trimmed) return null;
  return trimmed.length > REPORT_REASON_MAX ? trimmed.slice(0, REPORT_REASON_MAX) : trimmed;
}

/**
 * A kick's target must be a plausible identity — a known `User`, or one with
 * a `ShowParticipation` row (how an anonymous `anon:` listener is kicked) —
 * or the audit log would accept a kick of any made-up string (issue #591).
 * A target with no open presence and no live show has nothing to disconnect,
 * so it writes no row either: otherwise repeating a kick of a real, merely
 * absent target floods the log without bound (issue #645).
 */
export async function kickFromPlatform(did: string, actor: ModerationActor): Promise<number> {
  const target = await prisma.user.findUnique({ where: { did }, select: { handle: true } });
  if (!target) {
    const known = await prisma.showParticipation.findMany({ where: { identity: did }, select: { id: true }, take: 1 });
    if (known.length === 0) throw new AdminActionError('user_not_found');
  }
  const targets = await findDisconnectTargets(did);
  if (targets.active.length === 0 && targets.hosted.length === 0) return 0;
  await recordModerationAction(actor, 'kick', { did, handle: target?.handle ?? null });
  return disconnectFromPlatform(did, targets);
}

export async function banUser(did: string, reason: string | null, actor: ModerationActor): Promise<AdminUserRow> {
  if (!did) throw new AdminActionError('did is required.');
  const existing = await prisma.user.findUnique({ where: { did }, select: { did: true, handle: true, bannedAt: true } });
  if (!existing) throw new AdminActionError('user_not_found');
  // A ban of an already-banned account changes nothing: it writes no audit
  // row, and must not silently rewrite the recorded reason or date either —
  // that would let a moderator overwrite another's ban reason with no trace
  // in the log (issue #653 security audit). The disconnect still runs, in
  // case the account reconnected since its first ban.
  if (existing.bannedAt) {
    await disconnectFromPlatform(did);
    const row = await prisma.user.findUnique({ where: { did }, select: userSelect });
    if (!row) throw new AdminActionError('user_not_found');
    return row;
  }
  const normalizedReason = clampReason(reason);
  await recordModerationAction(actor, 'ban', existing, normalizedReason);
  const row = await prisma.user.update({
    where: { did },
    data: { bannedAt: new Date(), banReason: normalizedReason },
    select: userSelect,
  });
  await disconnectFromPlatform(did);
  return row;
}

export async function unbanUser(did: string, actor: ModerationActor): Promise<AdminUserRow> {
  if (!did) throw new AdminActionError('did is required.');
  const existing = await prisma.user.findUnique({ where: { did }, select: { did: true, handle: true, bannedAt: true } });
  if (!existing) throw new AdminActionError('user_not_found');
  // Symmetric with banUser: an unban of an account that isn't banned writes
  // no row, and must not run the clearing update either — a ban landing
  // between this read and that update would otherwise be silently cleared
  // with no audit row (issue #653 security audit, issue #659).
  if (!existing.bannedAt) {
    const row = await prisma.user.findUnique({ where: { did }, select: userSelect });
    if (!row) throw new AdminActionError('user_not_found');
    return row;
  }
  await recordModerationAction(actor, 'unban', existing);
  return prisma.user.update({
    where: { did },
    data: { bannedAt: null, banReason: null },
    select: userSelect,
  });
}

export interface SetShowLimitsInput {
  /** Gifted listener cap, or null/undefined for the default. */
  maxListeners?: number | null;
  /** Gifted show-length cap in minutes, or null/undefined for the default. */
  maxShowMinutes?: number | null;
  /** Expiry for the gift, or null/undefined for one that never expires. */
  limitsUntil?: Date | null;
}

function validatedPositiveInt(value: number | null | undefined, field: string, max?: number): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isInteger(value) || value <= 0 || (max !== undefined && value > max)) {
    throw new AdminActionError(
      max !== undefined ? `${field} must be an integer between 1 and ${max}.` : `${field} must be a positive integer.`
    );
  }
  return value;
}

/**
 * Gift (or edit) a host's show-limit override. Both fields are optional so
 * an admin can gift just a bigger audience, just a longer show, or both;
 * omitted fields fall back to the platform default (src/lib/show-limits.ts).
 */
export async function setShowLimits(did: string, input: SetShowLimitsInput): Promise<AdminUserRow> {
  if (!did) throw new AdminActionError('did is required.');
  const maxListeners = validatedPositiveInt(input.maxListeners, 'maxListeners', ROOM_MAX_PARTICIPANTS);
  const maxShowMinutes = validatedPositiveInt(input.maxShowMinutes, 'maxShowMinutes');
  const existing = await prisma.user.findUnique({ where: { did }, select: { did: true } });
  if (!existing) throw new AdminActionError('user_not_found');
  return prisma.user.update({
    where: { did },
    data: {
      maxListeners,
      maxShowMinutes,
      limitsUntil: input.limitsUntil ?? null,
    },
    select: userSelect,
  });
}

/** Clear a host's show-limit override, dropping them back to the defaults. */
export async function clearShowLimits(did: string): Promise<AdminUserRow> {
  return setShowLimits(did, { maxListeners: null, maxShowMinutes: null, limitsUntil: null });
}

export interface SetGiftPlanInput {
  plan: Plan;
  /** Expiry for the gift, or null/undefined for one that never expires. */
  giftPlanUntil?: Date | null;
}

/**
 * Gift (or edit) a user's plan — Plus or Pro (src/lib/plans.ts); Free is
 * the baseline and is never gifted, it's what `clearGiftPlan` returns to.
 */
export async function setGiftPlan(did: string, input: SetGiftPlanInput): Promise<AdminUserRow> {
  if (!did) throw new AdminActionError('did is required.');
  if (!GIFTABLE_PLANS.includes(input.plan)) {
    throw new AdminActionError(`plan must be one of: ${GIFTABLE_PLANS.join(', ')}.`);
  }
  const existing = await prisma.user.findUnique({ where: { did }, select: { did: true } });
  if (!existing) throw new AdminActionError('user_not_found');
  return prisma.user.update({
    where: { did },
    data: { giftPlan: input.plan, giftPlanUntil: input.giftPlanUntil ?? null },
    select: userSelect,
  });
}

/** Clear a user's gifted plan, dropping them back to Free (or their subscription). */
export async function clearGiftPlan(did: string): Promise<AdminUserRow> {
  if (!did) throw new AdminActionError('did is required.');
  const existing = await prisma.user.findUnique({ where: { did }, select: { did: true } });
  if (!existing) throw new AdminActionError('user_not_found');
  return prisma.user.update({
    where: { did },
    data: { giftPlan: null, giftPlanUntil: null },
    select: userSelect,
  });
}
