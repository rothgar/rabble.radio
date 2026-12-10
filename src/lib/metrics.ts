// src/lib/metrics.ts
//
// Show metrics. A Space ("station") can go live many times; each run is a
// ShowSession ("show"). While a session is open we track who is in the room
// (ShowParticipation), reactions and likes. When it ends we roll the totals
// up into the Space, the host's per-topic leaderboard rows (HostTopicStats)
// and the per-topic totals (TopicStats).
//
// Everything here is best-effort from the caller's point of view: a metrics
// failure must never stop someone joining, reacting or going live, so the
// public entry points swallow and log Prisma errors. `markSessionClaimed`
// (issue #603) is the one exception: it throws, because its caller is the
// one place a swallowed failure here is not harmless (see its own doc
// comment).
//
// Sources of truth for presence:
//   - POST /api/spaces/[id]/join records the intent to join (so metrics work
//     even without webhooks).
//   - The LiveKit webhook (/api/livekit/webhook) records actual joins and
//     leaves, which is what makes peak and stage-time numbers accurate.
//   - Stage changes come from src/lib/stage.ts.

import { prisma, toSqliteIso } from '@/lib/db';
import { isAnonymousIdentity } from '@/lib/anonymous';
import { logger } from '@/lib/logger';
import { flushSpaceReactions } from '@/lib/reaction-buffer';
import { SPACE_AUDIENCE } from '@/lib/audience';
import { classifyTier, isHostTier, type Tier } from '@/lib/tiers';
import type { Prisma, ShowSession } from '@prisma/client';

/** An open session with its tag rows flattened to strings. */
export type OpenSession = ShowSession & { tags: string[] };

const sessionInclude = { tags: { select: { tag: true } } } as const;

function flattenSession<T extends { tags?: Array<{ tag: string } | string> }>(
  row: T
): Omit<T, 'tags'> & { tags: string[] } {
  const { tags, ...rest } = row;
  return { ...rest, tags: (tags ?? []).map((t) => (typeof t === 'string' ? t : t.tag)) };
}

export type ParticipantRole = 'listener' | 'speaker' | 'host';

/** Tag used for a host's all-topics HostTopicStats row. */
export const ALL_TOPICS = '*';

const ROLE_RANK: Record<ParticipantRole, number> = {
  listener: 0,
  speaker: 1,
  host: 2,
};

function asRole(value: string): ParticipantRole {
  return value === 'host' || value === 'speaker' ? value : 'listener';
}

function higherRole(a: string, b: ParticipantRole): ParticipantRole {
  const current = asRole(a);
  return ROLE_RANK[b] > ROLE_RANK[current] ? b : current;
}

function onStage(role: ParticipantRole): boolean {
  return role !== 'listener';
}

function secondsBetween(from: Date | null | undefined, to: Date): number {
  if (!from) return 0;
  return Math.max(0, Math.floor((to.getTime() - from.getTime()) / 1000));
}

function swallow(event: string, fields: Record<string, unknown>): (err: unknown) => undefined {
  return (err) => {
    logger.warn(event, { ...fields, err });
    return undefined;
  };
}

/**
 * The accepted co-host DIDs for a space (issue #864). Combined with the
 * owner (`ShowSession.hostDid`) these are the show's hosts, the people a
 * metric must leave out of its listener and guest counts: a co-host's time on
 * a show they co-host is hosting, not guesting or listening.
 */
async function getCoHostDids(spaceId: string): Promise<Set<string>> {
  const rows = await prisma.showHost.findMany({
    where: { spaceId, status: 'accepted' },
    select: { did: true },
  });
  return new Set(rows.map((r) => r.did));
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

/**
 * The literal open session for a Space, regardless of whether it's
 * currently live. Used by `startShowSession`'s own reuse check and the live
 * route's "already open"/"still open" reads (issue #541): those decide
 * whether *this* session is the one to converge on or close, which must not
 * depend on `isLive` -- a session a concurrent "start" just created and
 * claimed is still open here even in the narrow window before that same
 * request's own `setSpaceLive(true)` lands, and treating it as absent there
 * would let a second racing "start" claim a second weekly slot and open a
 * second session for the same show. `getLiveSession` below is the
 * `isLive`-aware read for everyone else.
 */
export async function getOpenSession(spaceId: string): Promise<OpenSession | null> {
  const row = await prisma.showSession.findFirst({
    where: { spaceId, endedAt: null },
    orderBy: { startedAt: 'desc' },
    include: sessionInclude,
  });
  return row ? flattenSession(row) : null;
}

/**
 * The open session, or null while the Space isn't on air (issue #588): an
 * open row left behind by a failed claim rollback (the orphan, issue #555)
 * is never under an `isLive` Space by the time `startShowSession` itself
 * walked away from it, so it's never mistaken for a show actually in
 * progress here -- join/leave/stage/like, which must not accrue anything
 * against an orphan, whatever `getOpenSession` above would say. A session
 * under a live Space is always claimed (issue #603: route.ts's own
 * `created && !claimedUpfront` branch fails the start rather than flip
 * `isLive` true behind a claim mark that didn't land), so there is no
 * window left where this read would need to tell a genuinely airing,
 * unclaimed show apart from the orphan.
 *
 * Exported for route.ts's own re-checks around opening the audience's
 * subscriptions (issue #576): reading `isLive` together with the session in
 * one query catches an "end" the moment it flips `isLive` false, not only
 * once it has gone on to close the session row itself.
 */
export async function getLiveSession(spaceId: string): Promise<OpenSession | null> {
  const row = await prisma.showSession.findFirst({
    where: { spaceId, endedAt: null },
    orderBy: { startedAt: 'desc' },
    include: { ...sessionInclude, space: { select: { isLive: true } } },
  });
  // Fail closed on a missing join (`row.space` undefined/null, which a
  // Space's own FK should never actually allow): route.ts's own callers
  // (issue #576) use this as an enforcement gate deciding whether the
  // audience stays subscribed, not only to accrue a metric, so an
  // unreadable isLive must read as "not live" rather than "live".
  if (!row || row.space?.isLive !== true) return null;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- drop the joined `space` before returning a flat OpenSession
  const { space, ...rest } = row;
  return flattenSession(rest);
}

export interface StartShowSessionInput {
  spaceId: string;
  hostDid: string;
  tags: readonly string[];
  /**
   * Whether the weekly show slot for this session is already claimed
   * (issue #555) — the caller's own `claimedUpfront`, or `true` once it has
   * secured one after this call returned `created: true`. Only ever read
   * when this call is the one that creates the row; defaults to `false`.
   */
  claimed?: boolean;
  now?: Date;
}

export interface StartShowSessionResult {
  /** The open session afterward: the existing one, or the one just created. */
  session: OpenSession | undefined;
  /**
   * Whether this call is what created it. `false` either means an
   * already-open, claimed session was returned untouched, or the read/write
   * below failed (best-effort, like the rest of this file).
   */
  created: boolean;
}

/**
 * Open a session for a Space going live. Idempotent: an already-open,
 * claimed session is returned untouched so a double "start" never splits one
 * show in two.
 *
 * The weekly show allowance (issue #479, #531, #541) is claimed by the
 * caller, keyed off `created`, not off a separate earlier "is one already
 * open?" read: a concurrent "end" landing between that earlier read and this
 * function's own write could close the session the read saw, leaving this
 * call to create a fresh one behind a claim that had already been skipped.
 * Tying the claim to this function's own outcome instead closes that window
 * — whatever `created` is, it reflects the write that actually happened.
 *
 * An existing open session is always converged on, whether it's claimed or an
 * unclaimed orphan a failed claim rollback left behind (issue #555): the
 * conditional insert above blocks on ANY open row, so a racing "start" can
 * never open a second session alongside it. Converging on an unclaimed orphan
 * is not a free show — the caller must claim a weekly slot and mark the
 * session claimed before the show airs (route.ts does both), so the orphan is
 * charged for exactly like a freshly opened session.
 */
export async function startShowSession(
  input: StartShowSessionInput
): Promise<StartShowSessionResult> {
  const now = input.now ?? new Date();
  return (async (): Promise<StartShowSessionResult> => {
    // Fast path: an already-open, claimed session is reused untouched, so a
    // double "start" never splits one show in two.
    const existing = await getOpenSession(input.spaceId);
    if (existing?.claimed) return { session: existing, created: false };

    // No open claimed session (or only an unclaimed orphan). Open a new one as
    // ONE atomic conditional insert (issue #682 re-audit): the row is written
    // only if NO open session exists *at insert time*. D1 has no multi-statement
    // transactions, so the check and the insert must be one statement (the same
    // shape as claimCoHostWeeklySlot's count check) — a read-then-create would
    // let two racing "start"s each open a session and each keep a weekly slot.
    // The guard blocks on ANY open session, not just claimed ones: two starts
    // that both pass `claimed: false` (e.g. both saw the same unclaimed orphan)
    // would otherwise each open a session, since neither's row is `claimed = 1`.
    const id = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
    const inserted = await prisma.$executeRaw`
      INSERT INTO "ShowSession"
        ("id", "spaceId", "hostDid", "startedAt", "claimed", "updatedAt")
      SELECT ${id}, ${input.spaceId}, ${input.hostDid}, ${toSqliteIso(now)}, ${input.claimed ? 1 : 0}, ${toSqliteIso(now)}
      WHERE NOT EXISTS (
        SELECT 1 FROM "ShowSession"
        WHERE "spaceId" = ${input.spaceId} AND "endedAt" IS NULL
      )
    `;
    if (inserted === 0) {
      // An open session already exists: either a racing "start" won the race and
      // opened a claimed one, or an unclaimed orphan is open. Converge on it
      // instead of opening a second one — hand the winner's session back so the
      // caller can release any redundant upfront claim and key the co-host
      // charge off the real startedAt (issue #682 re-audit).
      const winner = await getOpenSession(input.spaceId);
      return { session: winner ?? undefined, created: false };
    }

    // We created it. Snapshot the tags (best-effort: a tag failure must not
    // lose the session itself).
    const tags = input.tags.filter((t) => t.length > 0);
    if (tags.length > 0) {
      await prisma.showSessionTag
        .createMany({ data: tags.map((tag) => ({ sessionId: id, tag })) })
        .catch((err: unknown) =>
          logger.warn('metrics.session.tags_failed', { sessionId: id, err })
        );
    }
    // Rebuild the row from the values we just inserted rather than reading it
    // back: the caller only needs the id and start time (both known here), and
    // skipping the read-back keeps this start's query count in step with the
    // prior read-then-create path (the race tests pin that interleaving).
    const session: OpenSession = {
      id,
      spaceId: input.spaceId,
      hostDid: input.hostDid,
      startedAt: now,
      endedAt: null,
      durationSeconds: 0,
      peakListeners: 0,
      uniqueListeners: 0,
      guestCount: 0,
      reactionCount: 0,
      likeCount: 0,
      claimed: input.claimed ?? false,
      liveStatusDid: null,
      createdAt: now,
      updatedAt: now,
      tags,
    };
    return { session, created: true };
  })().catch((err: unknown) => {
    swallow('metrics.session.start_failed', { spaceId: input.spaceId })(err);
    return { session: undefined, created: false };
  });
}

/**
 * Undo a session `startShowSession` just reported `created: true` for, when
 * the weekly-show claim for it (issue #541) failed: deletes the row outright
 * rather than `endShowSession`'s roll-up, or merely closing it — the show
 * never actually aired, so either would leave a phantom `ShowSession` with no
 * `ShowAiring` behind it, exactly the inconsistency this issue closes.
 *
 * Returns whether the delete actually happened. A failed delete (issue #555)
 * leaves the row behind unclaimed, which is enough on its own:
 * `startShowSession` never reuses an unclaimed session, so it can't be
 * replayed for a free show even though it's still open — but a caller that
 * also released something else on the session's behalf (issue #607: the
 * weekly-show-limit route releasing the slot behind it) must not do so
 * unless this reports the session is actually gone, since the session,
 * still open and still charged, is the fail-closed state.
 */
export async function discardShowSession(sessionId: string): Promise<boolean> {
  try {
    await prisma.showSession.delete({ where: { id: sessionId } });
    return true;
  } catch (err) {
    swallow('metrics.session.discard_failed', { sessionId })(err);
    return false;
  }
}

/**
 * Mark a session's weekly show slot as claimed (issue #555), once the claim
 * `startShowSession` deferred to the caller (because the session didn't
 * exist yet to key it off) has actually succeeded.
 *
 * Single-winner (issue #772): the UPDATE is conditional on the session still
 * being unclaimed (`claimed = 0`), so when several racing "start"s converge on
 * the same unclaimed orphan, exactly one of them flips the flag and the rest
 * update zero rows. It returns whether *this* call flipped it — the winner
 * keeps its weekly slot, the losers release theirs and ride along on the
 * winner's charge — rather than every racer believing it paid for the one
 * airing.
 *
 * Throws on a database failure, unlike the rest of this file (issue #603):
 * the caller's weekly slot was already charged by `claimWeeklyShowSlot`, so a
 * session left `claimed: false` here is not harmless bookkeeping debt — it
 * looks exactly like the orphan an unclaimed, failed-rollback session is
 * (issue #588), and `endOverlongShows` (src/lib/live.ts) ends it as one
 * within one cron sweep, cutting a genuinely airing, already-paid-for show
 * short. The caller (route.ts) must fail the start and release the slot
 * rather than let that happen, and can only do that if this throws instead of
 * swallowing.
 */
export async function markSessionClaimed(sessionId: string): Promise<boolean> {
  const { count } = await prisma.showSession.updateMany({
    where: { id: sessionId, claimed: false },
    data: { claimed: true },
  });
  return count > 0;
}

/**
 * Record who published this session's Bluesky live status (issue #682): the
 * DID that pressed "go live", which with co-hosts may differ from the one who
 * later ends the show. `endLiveShow` (src/lib/live.ts) deletes THAT person's
 * `app.bsky.actor.status/self` record, not the ending caller's. Best-effort,
 * like the rest of this file: a failure here just means the ender's own DID
 * is used as the fallback when the show is torn down.
 */
export async function setSessionLiveStatusDid(sessionId: string, did: string): Promise<void> {
  try {
    await prisma.showSession.update({ where: { id: sessionId }, data: { liveStatusDid: did } });
  } catch (err) {
    swallow('metrics.session.live_status_did_failed', { sessionId })(err);
  }
}

export interface EndShowSessionInput {
  spaceId: string;
  now?: Date;
  /**
   * The Space's `liveGeneration` (src/lib/spaces.ts#setSpaceLive) right
   * after this "end" flipped `isLive` false. Given, the actual close below
   * is one conditional `UPDATE` requiring the Space still be at this
   * generation: a concurrent "start" that reused this same open session
   * bumps the generation again when it flips `isLive` back true, so the
   * condition no longer matches and this end backs off (issue #557) —
   * closing a session a newer go-live already reclaimed would otherwise
   * leave the Space live with no open session. Omitted, this closes
   * unconditionally, as before — which is what every caller other than the
   * host's own direct "end" must do (src/lib/live.ts#EndLiveShowOptions,
   * issue #557 security follow-up): a system-initiated end must not be
   * swayed by a concurrent "start" the way the host's own end legitimately
   * can be.
   */
  expectedGeneration?: number;
}

/**
 * Close the open session for a Space and roll its totals up. No-op when the
 * Space has no open session (e.g. the sweep expiring a never-live Space),
 * or when `expectedGeneration` no longer matches (a concurrent "start" beat
 * this end to the close, issue #557). Discards rather than rolls up when the
 * session itself was never `claimed` (issue #588): an unclaimed session is
 * the orphan a failed claim rollback left behind (issue #555), and never
 * aired regardless of what the Space's own `isLive` flag says — a caller has
 * no need to work that out itself, this is the one place that has to get it
 * right.
 */
export async function endShowSession(
  input: EndShowSessionInput
): Promise<ShowSession | undefined> {
  const now = input.now ?? new Date();
  return (async () => {
    // Flush this isolate's own buffered reactions (waiting for one already
    // in flight, if there is one) so the roll-up below doesn't miss taps
    // this isolate is holding. It can't reach taps buffered in another
    // isolate for the same space — reaction-buffer.ts's state is
    // per-isolate — so this narrows the window where a reaction is lost to
    // the roll-up, it doesn't close it.
    await flushSpaceReactions(input.spaceId);
    // Not getLiveSession: its isLive guard (issue #588) would read even a
    // show that was genuinely on air a moment ago as off air, since this
    // same teardown already flipped the Space false before calling here.
    const session = await getOpenSession(input.spaceId);
    if (!session) return undefined;

    // A restricted show (issue #331) never feeds the public per-host/
    // per-topic leaderboards (HostTopicStats, TopicStats) below — only its
    // own lifetime totals on the Space row itself, which stay private to
    // its own page.
    const spaceRow = await prisma.space.findUnique({
      where: { id: input.spaceId },
      select: { audience: true },
    });
    const feedsLeaderboards = (spaceRow?.audience ?? SPACE_AUDIENCE.PUBLIC) === SPACE_AUDIENCE.PUBLIC;

    // Read-only: who was in the show. Deliberately not yet marking anyone's
    // leftAt — a generation guard below can still decide this end isn't the
    // one closing the session, and a loser must not touch ShowParticipation
    // at all (issue #557 review): doing so before the guard once froze the
    // stage/listen clocks of everyone a winning "start" was about to reuse
    // the session for, corrupting its metrics even though the live flag
    // itself came out right.
    const everyone = await prisma.showParticipation.findMany({
      where: { sessionId: session.id },
    });
    // Classify every participant into a tier (issue #864). The owner and the
    // co-hosts are the show's hosts and are left out of the listener and
    // guest counts below: a co-host's time on a show they co-host is hosting,
    // not listening or guesting.
    const coHostDids = await getCoHostDids(session.spaceId);
    const tierOf = (p: (typeof everyone)[number]): Tier =>
      classifyTier({
        isOwner: p.identity === session.hostDid,
        isCoHost: coHostDids.has(p.identity),
        onStage: asRole(p.role) !== 'listener',
      });
    const listeners = everyone.filter((p) => !isHostTier(tierOf(p)));
    const guests = listeners.filter((p) => tierOf(p) === 'guest' && !p.anonymous);
    const durationSeconds = secondsBetween(session.startedAt, now);
    const uniqueListeners = listeners.length;
    const topics = session.tags.filter((t) => t.length > 0);
    const hostRows = [ALL_TOPICS, ...topics];

    if (input.expectedGeneration !== undefined) {
      // One conditional UPDATE (same idiom as claimWeeklyShowSlot,
      // src/lib/weekly-show-limit.ts): D1 has no multi-statement
      // transactions, so a plain "read generation, then close" would leave
      // the same window open it's meant to close. Closes only while the
      // Space is still at the generation this end set when it flipped
      // isLive false; a concurrent "start" reusing this session bumps the
      // generation again, so the condition no longer matches here.
      const closed = await prisma.$executeRaw`
        UPDATE "ShowSession"
        SET "endedAt" = ${toSqliteIso(now)}, "durationSeconds" = ${durationSeconds},
            "uniqueListeners" = ${uniqueListeners}, "guestCount" = ${guests.length}
        WHERE "id" = ${session.id} AND "endedAt" IS NULL
          AND (SELECT "liveGeneration" FROM "Space" WHERE "id" = ${session.spaceId}) = ${input.expectedGeneration}
      `;
      if (closed === 0) {
        // Lost the race (issue #557): a "start" reused this session before
        // this end's close landed, so it isn't this end's to close, or to
        // roll up — that belongs to the show that's still running.
        return undefined;
      }
    }

    if (!session.claimed) {
      // Only past the generation guard above is this end's to act on (issue
      // #557), so this is the session it actually found, not one a racing
      // "start" has since reclaimed. An unclaimed session is the orphan a
      // failed claim rollback left behind (issue #555): it never secured its
      // weekly show slot, so it never aired, whatever the Space's own
      // `isLive` flag said when a caller found it (issue #588) -- discard it
      // outright rather than count a show that never happened. No caller
      // needs to work this out and pass it in; this is the one place that
      // reads the session, so it's the one place that has to get it right.
      await discardShowSession(session.id);
      return undefined;
    }

    // Only past the guard above is this end's to act on: everyone still in
    // the room leaves with the show.
    const stillPresent = everyone.filter((p) => p.leftAt === null);
    for (const p of stillPresent) {
      await prisma.showParticipation.update({
        where: { id: p.id },
        data: {
          leftAt: now,
          stageSeconds: p.stageSeconds + secondsBetween(p.stageSince, now),
          stageSince: null,
          listenSeconds: p.listenSeconds + secondsBetween(p.listenSince, now),
          listenSince: null,
        },
      });
    }

    const ops: Prisma.PrismaPromise<unknown>[] = [
      ...(input.expectedGeneration === undefined
        ? [
            prisma.showSession.update({
              where: { id: session.id },
              data: {
                endedAt: now,
                durationSeconds,
                uniqueListeners,
                guestCount: guests.length,
              },
            }),
          ]
        : []),
      prisma.space.update({
        where: { id: session.spaceId },
        data: {
          sessionCount: { increment: 1 },
          hostedSeconds: { increment: durationSeconds },
          totalListeners: { increment: uniqueListeners },
          lastLiveAt: now,
        },
      }),
    ];

    for (const tag of feedsLeaderboards ? hostRows : []) {
      ops.push(
        prisma.hostTopicStats.upsert({
          where: { hostDid_tag: { hostDid: session.hostDid, tag } },
          create: {
            hostDid: session.hostDid,
            tag,
            showsHosted: 1,
            listeners: uniqueListeners,
            reactions: session.reactionCount,
            likes: session.likeCount,
            hostedSeconds: durationSeconds,
            lastLiveAt: now,
          },
          update: {
            showsHosted: { increment: 1 },
            listeners: { increment: uniqueListeners },
            reactions: { increment: session.reactionCount },
            likes: { increment: session.likeCount },
            hostedSeconds: { increment: durationSeconds },
            lastLiveAt: now,
          },
        })
      );
      for (const guest of guests) {
        const guestSeconds = guest.stageSeconds + secondsBetween(guest.stageSince, now);
        ops.push(
          prisma.hostTopicStats.upsert({
            where: { hostDid_tag: { hostDid: guest.identity, tag } },
            create: {
              hostDid: guest.identity,
              tag,
              guestAppearances: 1,
              guestSeconds,
              lastLiveAt: now,
            },
            update: {
              guestAppearances: { increment: 1 },
              guestSeconds: { increment: guestSeconds },
              lastLiveAt: now,
            },
          })
        );
      }
    }

    for (const tag of feedsLeaderboards ? topics : []) {
      ops.push(
        prisma.topicStats.upsert({
          where: { tag },
          create: {
            tag,
            shows: 1,
            listeners: uniqueListeners,
            reactions: session.reactionCount,
            likes: session.likeCount,
            hostedSeconds: durationSeconds,
            lastLiveAt: now,
          },
          update: {
            shows: { increment: 1 },
            listeners: { increment: uniqueListeners },
            reactions: { increment: session.reactionCount },
            likes: { increment: session.likeCount },
            hostedSeconds: { increment: durationSeconds },
            lastLiveAt: now,
          },
        })
      );
    }

    await prisma.$transaction(ops);
    return { ...session, endedAt: now, durationSeconds, uniqueListeners, guestCount: guests.length };
  })().catch(swallow('metrics.session.end_failed', { spaceId: input.spaceId }));
}

// ---------------------------------------------------------------------------
// Presence
// ---------------------------------------------------------------------------

export interface PresenceInput {
  spaceId: string;
  identity: string;
  now?: Date;
}

export interface JoinInput extends PresenceInput {
  role: ParticipantRole;
}

/** Record a participant entering the room of a live show. */
export async function recordJoin(input: JoinInput): Promise<void> {
  const now = input.now ?? new Date();
  await (async () => {
    const session = await getLiveSession(input.spaceId);
    if (!session) return;
    const stage = onStage(input.role);
    const existing = await prisma.showParticipation.findUnique({
      where: { sessionId_identity: { sessionId: session.id, identity: input.identity } },
    });
    if (existing) {
      const finalStageSince = stage ? (existing.stageSince ?? now) : existing.stageSince;
      const turningOnStage = finalStageSince !== null && existing.stageSince === null;
      await prisma.showParticipation.update({
        where: { id: existing.id },
        data: {
          leftAt: null,
          role: higherRole(existing.role, input.role),
          stageSince: finalStageSince,
          listenSeconds: turningOnStage
            ? existing.listenSeconds + secondsBetween(existing.listenSince, now)
            : existing.listenSeconds,
          listenSince: finalStageSince ? null : (existing.listenSince ?? now),
        },
      });
    } else {
      await prisma.showParticipation.create({
        data: {
          sessionId: session.id,
          spaceId: session.spaceId,
          identity: input.identity,
          anonymous: isAnonymousIdentity(input.identity),
          role: input.role,
          joinedAt: now,
          stageSince: stage ? now : null,
          listenSince: stage ? null : now,
        },
      });
    }
    // Peak listeners leaves out every host (owner and co-hosts), not just the
    // owner (issue #864): a co-host on their own show is hosting, not listening.
    const hostDids = [session.hostDid, ...(await getCoHostDids(session.spaceId))];
    const present = await prisma.showParticipation.count({
      where: { sessionId: session.id, leftAt: null, NOT: { identity: { in: hostDids } } },
    });
    if (present > session.peakListeners) {
      await prisma.showSession.update({
        where: { id: session.id },
        data: { peakListeners: present },
      });
    }
  })().catch(swallow('metrics.join_failed', { spaceId: input.spaceId, identity: input.identity }));
}

/** Record a participant leaving the room (webhook, kick, or disconnect). */
export async function recordLeave(input: PresenceInput): Promise<void> {
  const now = input.now ?? new Date();
  await (async () => {
    const session = await getLiveSession(input.spaceId);
    if (!session) return;
    const existing = await prisma.showParticipation.findUnique({
      where: { sessionId_identity: { sessionId: session.id, identity: input.identity } },
    });
    if (!existing || existing.leftAt) return;
    await prisma.showParticipation.update({
      where: { id: existing.id },
      data: {
        leftAt: now,
        stageSeconds: existing.stageSeconds + secondsBetween(existing.stageSince, now),
        stageSince: null,
        listenSeconds: existing.listenSeconds + secondsBetween(existing.listenSince, now),
        listenSince: null,
      },
    });
  })().catch(swallow('metrics.leave_failed', { spaceId: input.spaceId, identity: input.identity }));
}

export interface StageChangeInput extends PresenceInput {
  onStage: boolean;
}

/** Record a participant stepping onto or off the stage. */
export async function recordStageChange(input: StageChangeInput): Promise<void> {
  const now = input.now ?? new Date();
  await (async () => {
    const session = await getLiveSession(input.spaceId);
    if (!session) return;
    const existing = await prisma.showParticipation.findUnique({
      where: { sessionId_identity: { sessionId: session.id, identity: input.identity } },
    });
    if (!existing) {
      if (!input.onStage) return;
      await prisma.showParticipation.create({
        data: {
          sessionId: session.id,
          spaceId: session.spaceId,
          identity: input.identity,
          anonymous: isAnonymousIdentity(input.identity),
          role: 'speaker',
          joinedAt: now,
          stageSince: now,
          listenSince: null,
        },
      });
      return;
    }
    if (input.onStage) {
      await prisma.showParticipation.update({
        where: { id: existing.id },
        data: {
          role: higherRole(existing.role, 'speaker'),
          stageSince: existing.stageSince ?? now,
          listenSeconds: existing.listenSeconds + secondsBetween(existing.listenSince, now),
          listenSince: null,
        },
      });
    } else if (existing.stageSince) {
      await prisma.showParticipation.update({
        where: { id: existing.id },
        data: {
          stageSeconds: existing.stageSeconds + secondsBetween(existing.stageSince, now),
          stageSince: null,
          listenSince: existing.listenSince ?? now,
        },
      });
    }
  })().catch(swallow('metrics.stage_failed', { spaceId: input.spaceId, identity: input.identity }));
}

export interface ListenWindowUsage {
  /** Listening time in the audience (off stage, never a session this
   * identity hosted) within the window, in seconds, including a
   * still-open `listenSince` stretch counted up to `now`. */
  secondsUsed: number;
  /** `joinedAt` of the oldest participation row counted above, clipped to
   * `since` for a row that was already open before the window started, or
   * null when none fall in the window. Used to tell a caller when some of
   * that usage ages back out of a rolling window. */
  oldestJoinedAt: Date | null;
}

/**
 * An identity's listening time since `since` (inclusive), summed the same
 * way `listenSeconds`/`listenSince` already accumulate it (issue #477):
 * stage time is never counted, and neither is a session this identity
 * itself hosted. Shared by the weekly listen limit (issue #480,
 * src/lib/listen-limit.ts) and nothing else — reuse this rather than
 * summing `ShowParticipation` again.
 *
 * `listenSeconds` is a cumulative total with no per-interval timestamps, so a
 * row that joined before `since` can't be clipped exactly: some of that total
 * may have banked before the window. There's no way to recover which part
 * did, so a row like that has its whole contribution (banked total plus any
 * open stretch) capped at the wall-clock time actually available to it
 * within the window — from `since` to `now`, or to `leftAt` if the row left
 * before `now` — since nobody can have listened for longer than they were
 * present
 * (issue #547). A row that joined inside the window needs no cap: its total
 * can't exceed its own wall-clock presence either way.
 */
export async function getListenWindowUsage(
  identity: string,
  since: Date,
  now: Date = new Date()
): Promise<ListenWindowUsage> {
  const rows = await prisma.showParticipation.findMany({
    where: {
      identity,
      OR: [{ leftAt: null }, { leftAt: { gte: since } }],
      session: { hostDid: { not: identity } },
    },
    select: { listenSeconds: true, listenSince: true, joinedAt: true, leftAt: true },
    orderBy: { joinedAt: 'asc' },
  });
  let secondsUsed = 0;
  let oldestJoinedAt: Date | null = null;
  for (const r of rows) {
    const openSince = r.listenSince && r.listenSince < since ? since : r.listenSince;
    let seconds = r.listenSeconds + secondsBetween(openSince, now);
    if (r.joinedAt < since) {
      const cap = secondsBetween(since, r.leftAt ?? now);
      seconds = Math.min(seconds, cap);
    }
    secondsUsed += seconds;
    const effectiveJoinedAt = r.joinedAt < since ? since : r.joinedAt;
    if (oldestJoinedAt === null || effectiveJoinedAt < oldestJoinedAt) oldestJoinedAt = effectiveJoinedAt;
  }
  return { secondsUsed, oldestJoinedAt };
}

/**
 * Cumulative unique listeners (excluding the host) who have joined each
 * space's currently open session, including ones who already left. Unlike
 * `listenerCount` (live occupancy), this never goes down while the show is
 * on air.
 */
export async function getTunedInCounts(spaceIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (spaceIds.length === 0) return out;
  const sessions = await prisma.showSession.findMany({
    where: { spaceId: { in: spaceIds }, endedAt: null },
    select: { id: true, spaceId: true, hostDid: true },
  });
  await Promise.all(
    sessions.map(async (session) => {
      const count = await prisma.showParticipation.count({
        where: { sessionId: session.id, NOT: { identity: session.hostDid } },
      });
      out.set(session.spaceId, count);
    })
  );
  return out;
}

export interface CumulativeCounts {
  /** Distinct identities who ever reached speaker/host, including the host themself. */
  hostsCount: number;
  /** Distinct identities other than the host who were ever in the room. */
  audienceCount: number;
}

/**
 * Hosts and audience across every session a space has ever run, not just the
 * currently open one: a `ShowParticipation` row is never deleted (leaves are
 * recorded by `recordLeave`, not removed) and carries the space's id
 * directly, so this reads straight off it rather than off the live-occupancy
 * fields. Unlike `Space.totalListeners` (summed per session, so a repeat
 * listener is counted again each time they tune back in) each identity is
 * counted once across the space's whole history; unlike `tunedInCount`
 * (open session only, falling back to live occupancy off air) this reads
 * the same regardless of whether a session is currently open.
 *
 * `groupBy` rather than `findMany`: a long-running show's participation rows
 * never get deleted, so pulling every one into app memory just to derive two
 * integers would grow unbounded with a popular show's history. Grouping by
 * identity has the database do the counting and return one row per distinct
 * identity instead.
 */
export async function getCumulativeCounts(
  spaces: { id: string; hostDid: string }[]
): Promise<Map<string, CumulativeCounts>> {
  const out = new Map<string, CumulativeCounts>();
  if (spaces.length === 0) return out;
  await Promise.all(
    spaces.map(async ({ id, hostDid }) => {
      const [audienceRows, hostRows] = await Promise.all([
        prisma.showParticipation.groupBy({
          by: ['identity'],
          where: { spaceId: id, NOT: { identity: hostDid } },
        }),
        prisma.showParticipation.groupBy({
          by: ['identity'],
          where: { spaceId: id, role: { in: ['speaker', 'host'] } },
        }),
      ]);
      out.set(id, { hostsCount: hostRows.length, audienceCount: audienceRows.length });
    })
  );
  return out;
}

// ---------------------------------------------------------------------------
// Likes
// ---------------------------------------------------------------------------
//
// Reactions themselves are recorded through src/lib/reaction-buffer.ts,
// which batches taps instead of writing one per request; endShowSession
// above flushes it so a show's reactionCount is accurate by the time the
// roll-up below reads it.

export interface LikeInput {
  spaceId: string;
  did: string;
  now?: Date;
}

export interface LikeResult {
  liked: boolean;
  likeCount: number;
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'P2002';
}

/**
 * Like a show on behalf of a signed-in user. Idempotent: liking twice keeps
 * one like. Throws on database errors (the caller returns a 500).
 */
export async function likeShow(input: LikeInput): Promise<LikeResult> {
  const now = input.now ?? new Date();
  const space = await prisma.space.findUnique({
    where: { id: input.spaceId },
    select: { id: true, hostId: true, tags: { select: { tag: true } }, likeCount: true },
  });
  if (!space) throw new Error('space_not_found');
  const spaceTags = space.tags.map((t) => (typeof t === 'string' ? t : t.tag));

  try {
    await prisma.showLike.create({
      data: { spaceId: space.id, did: input.did, createdAt: now },
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { liked: true, likeCount: space.likeCount };
    throw err;
  }

  const session = await getLiveSession(space.id);
  const ops: Prisma.PrismaPromise<unknown>[] = [
    prisma.space.update({
      where: { id: space.id },
      data: { likeCount: { increment: 1 } },
      select: { likeCount: true },
    }),
  ];
  if (session) {
    ops.push(
      prisma.showSession.update({
        where: { id: session.id },
        data: { likeCount: { increment: 1 } },
      })
    );
  } else {
    // Outside a live session the like still counts for the host's standing.
    for (const tag of [ALL_TOPICS, ...spaceTags]) {
      ops.push(
        prisma.hostTopicStats.upsert({
          where: { hostDid_tag: { hostDid: space.hostId, tag } },
          create: { hostDid: space.hostId, tag, likes: 1 },
          update: { likes: { increment: 1 } },
        })
      );
    }
    for (const tag of spaceTags) {
      ops.push(
        prisma.topicStats.upsert({
          where: { tag },
          create: { tag, likes: 1 },
          update: { likes: { increment: 1 } },
        })
      );
    }
  }
  const [updated] = (await prisma.$transaction(ops)) as [{ likeCount: number }, ...unknown[]];
  return { liked: true, likeCount: updated.likeCount };
}

/** Remove a user's like. Idempotent. */
export async function unlikeShow(input: LikeInput): Promise<LikeResult> {
  const space = await prisma.space.findUnique({
    where: { id: input.spaceId },
    select: { id: true, hostId: true, tags: { select: { tag: true } }, likeCount: true },
  });
  if (!space) throw new Error('space_not_found');
  const spaceTags = space.tags.map((t) => (typeof t === 'string' ? t : t.tag));

  const removed = await prisma.showLike.deleteMany({
    where: { spaceId: space.id, did: input.did },
  });
  if (removed.count === 0) return { liked: false, likeCount: space.likeCount };

  const session = await getLiveSession(space.id);
  const ops: Prisma.PrismaPromise<unknown>[] = [
    prisma.space.update({
      where: { id: space.id },
      data: { likeCount: { decrement: 1 } },
      select: { likeCount: true },
    }),
  ];
  if (session) {
    ops.push(
      prisma.showSession.update({
        where: { id: session.id },
        data: { likeCount: { decrement: 1 } },
      })
    );
  } else {
    for (const tag of [ALL_TOPICS, ...spaceTags]) {
      ops.push(
        prisma.hostTopicStats.updateMany({
          where: { hostDid: space.hostId, tag, likes: { gt: 0 } },
          data: { likes: { decrement: 1 } },
        })
      );
    }
    for (const tag of spaceTags) {
      ops.push(
        prisma.topicStats.updateMany({
          where: { tag, likes: { gt: 0 } },
          data: { likes: { decrement: 1 } },
        })
      );
    }
  }
  const [updated] = (await prisma.$transaction(ops)) as [{ likeCount: number }, ...unknown[]];
  return { liked: false, likeCount: Math.max(0, updated.likeCount) };
}

export async function hasLiked(spaceId: string, did: string): Promise<boolean> {
  const like = await prisma.showLike.findUnique({
    where: { spaceId_did: { spaceId, did } },
    select: { id: true },
  });
  return like !== null;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export type LeaderboardSort =
  | 'listeners'
  | 'hostedSeconds'
  | 'reactions'
  | 'likes'
  | 'showsHosted';

export interface LeaderboardQuery {
  /** A topic tag, or omit for the all-topics board. */
  tag?: string;
  sort?: LeaderboardSort;
  limit?: number;
}

export interface LeaderboardEntry {
  host: {
    did: string;
    handle: string;
    displayName: string | null;
    avatarUrl: string | null;
  };
  tag: string;
  showsHosted: number;
  guestAppearances: number;
  likes: number;
  reactions: number;
  listeners: number;
  hostedSeconds: number;
  guestSeconds: number;
  lastLiveAt: Date | null;
}

export async function getHostLeaderboard(
  query: LeaderboardQuery = {}
): Promise<LeaderboardEntry[]> {
  const tag = query.tag && query.tag.length > 0 ? query.tag : ALL_TOPICS;
  const sort: LeaderboardSort = query.sort ?? 'listeners';
  const limit = Math.min(Math.max(query.limit ?? 20, 1), 100);

  const rows = await prisma.hostTopicStats.findMany({
    where: { tag },
    orderBy: [{ [sort]: 'desc' }, { showsHosted: 'desc' }, { hostDid: 'asc' }],
    take: limit,
  });
  if (rows.length === 0) return [];

  const users = await prisma.user.findMany({
    where: { did: { in: rows.map((r) => r.hostDid) } },
    select: { did: true, handle: true, displayName: true, avatarUrl: true },
  });
  const byDid = new Map(users.map((u) => [u.did, u]));

  return rows.map((r) => {
    const u = byDid.get(r.hostDid);
    return {
      host: {
        did: r.hostDid,
        handle: u?.handle ?? '',
        displayName: u?.displayName ?? null,
        avatarUrl: u?.avatarUrl ?? null,
      },
      tag: r.tag,
      showsHosted: r.showsHosted,
      guestAppearances: r.guestAppearances,
      likes: r.likes,
      reactions: r.reactions,
      listeners: r.listeners,
      hostedSeconds: r.hostedSeconds,
      guestSeconds: r.guestSeconds,
      lastLiveAt: r.lastLiveAt,
    };
  });
}

export interface JoinedShow {
  sessionId: string;
  role: ParticipantRole;
  joinedAt: Date;
  leftAt: Date | null;
  stageSeconds: number;
  session: {
    startedAt: Date;
    endedAt: Date | null;
    durationSeconds: number;
    uniqueListeners: number;
  };
  space: {
    id: string;
    title: string;
    status: string;
    isLive: boolean;
    tags: string[];
    host: { did: string; handle: string; displayName: string | null; avatarUrl: string | null };
  };
}

/**
 * Shows a signed-in user took part in as a listener or guest (their own
 * hosted shows are excluded), newest first. Backs the account page.
 */
export async function getJoinedShows(
  did: string,
  limit: number = 50
): Promise<JoinedShow[]> {
  const rows = await prisma.showParticipation.findMany({
    where: { identity: did, anonymous: false, session: { hostDid: { not: did } } },
    orderBy: { joinedAt: 'desc' },
    take: Math.min(Math.max(limit, 1), 200),
    include: {
      session: {
        include: {
          tags: { select: { tag: true } },
          space: { include: { host: true } },
        },
      },
    },
  });
  return rows.map((p) => {
    const session = p.session;
    const space = session.space;
    return {
      sessionId: p.sessionId,
      role: asRole(p.role),
      joinedAt: p.joinedAt,
      leftAt: p.leftAt,
      stageSeconds: p.stageSeconds,
      session: {
        startedAt: session.startedAt,
        endedAt: session.endedAt,
        durationSeconds: session.durationSeconds,
        uniqueListeners: session.uniqueListeners,
      },
      space: {
        id: space.id,
        title: space.title,
        status: space.status,
        isLive: space.isLive,
        tags: (session.tags ?? []).map((t: { tag: string } | string) =>
          typeof t === 'string' ? t : t.tag
        ),
        host: {
          did: space.host.did,
          handle: space.host.handle,
          displayName: space.host.displayName ?? null,
          avatarUrl: space.host.avatarUrl ?? null,
        },
      },
    };
  });
}
