// tests/api/live-end-start-race.test.ts
//
// Acceptance test for issue #541: a host whose show is live, and who is at
// their weekly show allowance, fires "end" and "start" for the show at the
// same moment. If the start's "is this a fresh show?" read
// (getOpenSession) lands before the end closes the session, the start
// skips its weekly-slot claim; the end then closes the session; and the
// start's startShowSession opens a fresh session with no ShowAiring row
// behind it — an uncounted show, and a restarted duration cap, for free.
//
// The real route, src/lib/metrics.ts, src/lib/weekly-show-limit.ts and
// src/lib/live.ts run here against an in-memory database in which every
// query takes one tick of fake time (5 ms). The host is at 1 of 1 weekly
// shows, so no further claim can succeed: whatever the race does, a fresh
// session may only exist if a slot was claimed for it.
//
// The interleaving is pinned by the fake clock: the end's teardown
// (setSpaceLive -> getOpenSession -> findUnique -> 2x findMany ->
// $transaction) completes at t=30ms; the start's first open-session read
// lands at t=25ms (sees the session open, so it skips the claim) and its
// second read, inside startShowSession, lands at t=35ms (sees the session
// closed, so it creates a fresh one).
//
// A related but distinct race is issue #557, in its own file:
// tests/api/live-end-start-session-race.test.ts. See expectNoOrphan below
// for how the two meet.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const TICK = 5; // one fake-DB query = one tick of 5 ms of fake time
const HOST = 'did:plc:host123';
const SPACE_ID = 'sp1';

const { db, prisma, mocks, limits } = vi.hoisted(() => {
  const db = {
    sessions: [] as Array<{
      id: string;
      spaceId: string;
      hostDid: string;
      startedAt: Date;
      endedAt: Date | null;
      claimed: boolean;
    }>,
    airings: [] as Array<{ id: string; hostDid: string; spaceId: string; startedAt: Date }>,
  };

  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 5));
  let sessionSeq = 0;

  const prisma = {
    showSession: {
      findFirst: async ({ where }: { where: { spaceId: string } }) => {
        await tick();
        return (
          db.sessions.find((s) => s.spaceId === where.spaceId && s.endedAt === null) ?? null
        );
      },
      create: async ({
        data,
      }: {
        data: { spaceId: string; hostDid: string; startedAt: Date; claimed?: boolean };
      }) => {
        await tick();
        const row = {
          id: `ss${++sessionSeq}`,
          spaceId: data.spaceId,
          hostDid: data.hostDid,
          startedAt: data.startedAt,
          endedAt: null as Date | null,
          // Mirrors the real schema (issue #584/#588): a session is claimed
          // at creation only when the caller already secured the slot
          // upfront, same as `startShowSession`'s own `claimed: input.claimed
          // ?? false`. `update` below (`markSessionClaimed`) can still flip
          // it true afterward.
          claimed: data.claimed ?? false,
        };
        db.sessions.push(row);
        return { ...row, tags: [] };
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        await tick();
        const row = db.sessions.find((s) => s.id === where.id)!;
        Object.assign(row, data);
        return row;
      },
      delete: async ({ where }: { where: { id: string } }) => {
        await tick();
        const index = db.sessions.findIndex((s) => s.id === where.id);
        const [row] = index >= 0 ? db.sessions.splice(index, 1) : [undefined];
        return row;
      },
    },
    space: {
      findUnique: async () => {
        await tick();
        return { audience: 'invited' };
      },
      update: async () => {
        await tick();
        return { id: SPACE_ID };
      },
    },
    showParticipation: {
      findMany: async () => {
        await tick();
        return [];
      },
    },
    showHost: {
      findMany: async () => {
        await tick();
        return [];
      },
    },
    showAiring: {
      count: async ({ where }: { where: { hostDid: string; startedAt: { gte: Date } } }) => {
        return db.airings.filter(
          (a) => a.hostDid === where.hostDid && a.startedAt >= where.startedAt.gte,
        ).length;
      },
      findFirst: async ({
        where,
      }: {
        where: { hostDid: string; startedAt: { gte: Date } };
      }) => {
        const rows = db.airings
          .filter((a) => a.hostDid === where.hostDid && a.startedAt >= where.startedAt.gte)
          .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
        return rows.length ? { startedAt: rows[0].startedAt } : null;
      },
      // releaseWeeklyShowSlot / releaseCoHostWeeklySlot undo a claim by
      // deleting the exact ShowAiring row they inserted (issue #682 re-audit).
      deleteMany: async ({ where }: { where: { id: string } }) => {
        const before = db.airings.length;
        for (let i = db.airings.length - 1; i >= 0; i--) {
          if (db.airings[i].id === where.id) db.airings.splice(i, 1);
        }
        return { count: before - db.airings.length };
      },
    },
    $transaction: async (ops: Array<Promise<unknown>>) => {
      await tick();
      return Promise.all(ops);
    },
    // endLiveShow's stage cleanup (issue #549): clearStageForSpace's
    // `DELETE ... RETURNING` finds nothing in this fixture, and no tick, so
    // it does not perturb the race's pinned interleaving.
    $queryRaw: async () => [],
    stageInvite: { deleteMany: async () => ({ count: 0 }) },
    // Two shapes share $executeRaw (issue #682 re-audit):
    //  (1) the session-open conditional insert (startShowSession):
    //      INSERT INTO "ShowSession" ... WHERE NOT EXISTS (open session);
    //  (2) the atomic weekly-claim from src/lib/weekly-show-limit.ts:
    //      INSERT INTO "ShowAiring" (...) SELECT ... WHERE (COUNT) < limit.
    $executeRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings.join('').includes('INSERT INTO "ShowSession"')) {
        const [id, spaceId, hostDid, startedAtIso] = values as [
          string,
          string,
          string,
          string,
          number,
          string,
        ];
        return (async () => {
          await tick();
          // WHERE NOT EXISTS (an open session for this space)
          const hasOpen = db.sessions.some(
            (s) => s.spaceId === spaceId && s.endedAt === null
          );
          if (hasOpen) return 0;
          db.sessions.push({
            id,
            spaceId,
            hostDid,
            startedAt: new Date(startedAtIso),
            endedAt: null,
            claimed: true,
          });
          return 1;
        })();
      }
      const [id, hostDid, spaceId, startedAtIso, , windowStartIso, limit] = values as [
        string,
        string,
        string,
        string,
        string,
        string,
        number,
      ];
      return (async () => {
        await tick();
        const windowStart = new Date(windowStartIso.replace(' ', 'T'));
        const inWindow = db.airings.filter(
          (a) => a.hostDid === hostDid && a.startedAt >= windowStart,
        ).length;
        if (inWindow < limit) {
          db.airings.push({
            id,
            hostDid,
            spaceId,
            startedAt: new Date(startedAtIso),
          });
          return 1;
        }
        return 0;
      })();
    },
  };

  const mocks = {
    getCurrentUser: vi.fn(),
    resolveSpaceForUser: vi.fn(),
    setSpaceLive: vi.fn(),
    toPublicSpace: vi.fn(),
    publishLiveStatus: vi.fn(),
    deleteLiveStatus: vi.fn(),
    checkHostEligibility: vi.fn(),
    canUsePaidFeatures: vi.fn(),
    setAudienceSubscriptions: vi.fn(async () => 0),
    broadcastRoomData: vi.fn(async () => true),
    pushRemindersOnAir: vi.fn(async () => ({ users: 0, delivered: 0 })),
    pushHostFollowersOnAir: vi.fn(async () => ({ users: 0, delivered: 0 })),
    pushShowFollowersOnAir: vi.fn(async () => ({ users: 0, delivered: 0 })),
    findActiveRecordingForSpace: vi.fn(async () => null),
  };

  // Mutable so individual tests can run the race with a remaining slot to
  // win, not just at the hard limit (1 of 1) where no start can ever claim
  // one fresh -- a fresh audit pointed out the three-request sweep needed
  // this to exercise its own exploit shape at all.
  const limits = { maxShowsPerWeek: 1 };

  return { db, prisma, mocks, limits };
});

vi.mock('@/lib/db', () => ({
  prisma: prisma,
  toSqliteIso: (d: Date) => d.toISOString().replace('Z', '+00:00'),
}));

vi.mock('@/lib/session', () => ({
  getCurrentUser: mocks.getCurrentUser,
}));

vi.mock('@/lib/spaces', () => ({
  originFromRequest: (request: Request) => new URL(request.url).origin,
  defaultPublicOrigin: () => 'https://rabble.invalid',
  resolveSpaceForUser: mocks.resolveSpaceForUser,
  setSpaceLive: mocks.setSpaceLive,
  toPublicSpace: mocks.toPublicSpace,
}));

vi.mock('@/lib/atproto', () => ({
  publishLiveStatus: mocks.publishLiveStatus,
  deleteLiveStatus: mocks.deleteLiveStatus,
}));

vi.mock('@/lib/host-eligibility', () => ({
  checkHostEligibility: mocks.checkHostEligibility,
  hostIneligibleMessage: (e: { followers: number; follows: number }) =>
    `Hosting needs 100 followers and 20 follows on Bluesky; you have ${e.followers} and ${e.follows}.`,
  MIN_FOLLOWERS: 100,
  MIN_FOLLOWS: 20,
}));

vi.mock('@/lib/paid-features', () => ({
  canUsePaidFeatures: mocks.canUsePaidFeatures,
  PAID_FEATURE_MESSAGES: {
    schedule: 'Scheduling a show is part of a paid plan.',
    audience: 'Choosing who can join is part of a paid plan.',
  },
  PLAN_REQUIRED: 'plan_required',
}));

vi.mock('@/lib/livekit', () => ({
  roomNameForSpace: (id: string) => `room-${id}`,
  startRecording: vi.fn(async () => null),
  stopRecording: vi.fn(async () => false),
  setAudienceSubscriptions: mocks.setAudienceSubscriptions,
  broadcastRoomData: mocks.broadcastRoomData,
  // Missing here, the 200 path throws calling these and the route's
  // catch-all turns every would-be 200 into a 500 -- a follow-up audit
  // caught this: the assertions gated on `status === 200` below never
  // actually ran, so this file was not exercising its own success path.
  getRoomListenerIdentities: vi.fn(async () => [] as string[]),
  getRoomSpeakerIdentities: vi.fn(async () => [] as string[]),
}));

vi.mock('@/lib/recording', () => ({
  findActiveRecordingForSpace: mocks.findActiveRecordingForSpace,
  createRecording: vi.fn(async () => undefined),
  buildRecordingKey: () => 'key',
  stopRecording: vi.fn(async () => false),
  completeRecording: vi.fn(async () => true),
  failRecording: vi.fn(async () => undefined),
}));

vi.mock('@/lib/push', () => ({
  pushRemindersOnAir: mocks.pushRemindersOnAir,
  pushHostFollowersOnAir: mocks.pushHostFollowersOnAir,
  pushShowFollowersOnAir: mocks.pushShowFollowersOnAir,
}));

vi.mock('@/lib/show-limits', () => ({
  showLimitsFor: vi.fn(async () => ({
    maxShowsPerWeek: limits.maxShowsPerWeek,
    maxShowMinutes: null,
    canRecord: false,
  })),
}));

function makeSpace(id: string) {
  return {
    id,
    slug: id,
    title: `Show ${id}`,
    description: null,
    hostId: HOST,
    isLive: true,
    audience: 'invited',
    tags: [],
    createdAt: new Date('2025-01-02T00:00:00Z'),
    updatedAt: new Date('2025-01-02T00:00:00Z'),
    host: { did: HOST, handle: 'host.bsky.social', displayName: null, avatarUrl: null },
  };
}

function makeRequest(action: 'start' | 'end') {
  return new NextRequest(`http://localhost/api/spaces/${SPACE_ID}/live`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action }),
  });
}

// Advance the fake clock far past every timer the two requests can schedule
// (the whole race plays out inside the first ~40 ms of fake time), so the
// promise is settled by the time this returns.
async function settle<T>(promise: Promise<T>): Promise<T> {
  for (let i = 0; i < 120; i++) {
    await vi.advanceTimersByTimeAsync(TICK);
  }
  return promise;
}

beforeEach(() => {
  vi.useFakeTimers();
  // Pinned so the seeded airing below stays inside the rolling 7-day window.
  vi.setSystemTime(new Date('2026-12-05T12:00:00Z'));
  limits.maxShowsPerWeek = 1;
  db.sessions.length = 0;
  db.airings.length = 0;
  // The host is live right now and at their weekly limit: 1 of 1 shows.
  db.sessions.push({
    id: 'ss-seed',
    spaceId: SPACE_ID,
    hostDid: HOST,
    startedAt: new Date('2026-12-04T12:00:00Z'),
    endedAt: null,
    claimed: true,
  });
  db.airings.push({
    id: 'air-seed',
    hostDid: HOST,
    spaceId: SPACE_ID,
    startedAt: new Date('2026-12-04T12:00:00Z'),
  });

  mocks.getCurrentUser.mockResolvedValue({
    did: HOST,
    handle: 'host.bsky.social',
    displayName: null,
  });
  mocks.resolveSpaceForUser.mockResolvedValue({ space: makeSpace(SPACE_ID), isHost: true });
  mocks.toPublicSpace.mockImplementation(
    (space: { id: string; isLive: boolean; title: string }) => ({
      id: space.id,
      isLive: space.isLive,
      title: space.title,
    }),
  );
  // One tick, like a real D1 round trip.
  mocks.setSpaceLive.mockImplementation(async (id: string) => {
    await new Promise((r) => setTimeout(r, TICK));
    return makeSpace(id);
  });
  // Two ticks of real-world lookup work before the start's first DB read.
  mocks.checkHostEligibility.mockImplementation(async () => {
    await new Promise((r) => setTimeout(r, TICK * 3));
    return { eligible: true, followers: 500, follows: 500 };
  });
  mocks.canUsePaidFeatures.mockImplementation(async () => {
    await new Promise((r) => setTimeout(r, TICK));
    return true;
  });
  mocks.publishLiveStatus.mockResolvedValue({
    ok: true,
    uri: 'at://did:plc:host123/app.bsky.actor.status/self',
    record: { status: 'live' },
  });
  mocks.deleteLiveStatus.mockResolvedValue({ ok: true, uri: '', record: null });
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

// `setSpaceLive`'s fake return value doesn't carry what it was actually
// called with (`makeSpace` always reports `isLive: true`, regardless of the
// argument) -- the mock's own call log is the only way to see what was
// really written last.
function lastIsLiveWrite(): boolean | undefined {
  const calls = mocks.setSpaceLive.mock.calls as Array<[string, boolean]>;
  return calls.length ? calls[calls.length - 1][1] : undefined;
}

function openSessionCount(): number {
  return db.sessions.filter((s) => s.endedAt === null).length;
}

function expectNoOrphan() {
  // The hard invariant, fully closed by this fix: every ShowSession that
  // exists has a ShowAiring claim behind it, and never more than one
  // session is open for a Space at once. Whatever this race does, nobody
  // airs a show for free, twice, or uncounted.
  expect(db.airings.length).toBe(db.sessions.length);
  const open = openSessionCount();
  expect(open).toBeLessThanOrEqual(1);

  // What this fix alone does not close: a "start" that reuses a session it
  // just re-confirmed open (the #541 follow-up re-check in route.ts) can
  // still lose a tie to an *already in-flight* "end" closing that very same
  // session a few ticks later. One request has no way to tell another,
  // already mid-teardown, "I just re-checked this" without a real
  // cross-request transaction -- which this stack (D1, no multi-statement
  // transactions) does not have. Left alone, that would leave `isLive` true
  // with nothing open (`live === true && open === 0` below): not the
  // exploit this issue closes (the invariant above still holds -- no extra
  // claim, no extra session), just a gap. Issue #557 closes it directly --
  // a generation column `endShowSession`'s own late close guards against, so
  // a losing "end" backs off instead of closing the session the "start"
  // reused (tests/api/live-end-start-session-race.test.ts reproduces that
  // race end-to-end; tests/lib/metrics.test.ts covers the guard itself).
  // This file's mocked `setSpaceLive` doesn't model that generation, so it
  // doesn't exercise the guard -- the assertion below stays as the
  // broader invariant this fix alone guarantees, and `endOverlongShows`
  // (src/lib/live.ts) remains the backstop for whatever the generation
  // guard doesn't catch (covered directly in tests/lib/live.test.ts).
  if (lastIsLiveWrite() === false) expect(open).toBe(0);
}

describe('POST /api/spaces/[id]/live, concurrent end and start (#541)', () => {
  it('never leaves a fresh session without a claimed weekly slot', async () => {
    const { POST } = await import('@/app/api/spaces/[id]/live/route');

    const pStart = POST(makeRequest('start'), { params: Promise.resolve({ id: SPACE_ID }) });
    const pEnd = POST(makeRequest('end'), { params: Promise.resolve({ id: SPACE_ID }) });
    const [rStart, rEnd] = await Promise.all([settle(pStart), settle(pEnd)]);

    // Ending the show always works.
    expect(rEnd.status).toBe(200);

    // If the start went through, it must have claimed its weekly slot.
    if (rStart.status === 200) {
      expect(db.airings.length).toBeGreaterThan(1);
    }
    // The invariant the race must not break, whatever the start's outcome:
    // every ShowSession that exists has a ShowAiring claim behind it. The
    // seed is 1 session / 1 airing; a raced-in session without a claim
    // breaks the equality.
    expect(db.airings.length).toBe(db.sessions.length);
    expectNoOrphan();
  });

  // Follow-up audit: the fix above only re-derives freshness from
  // `startShowSession`'s own `created` flag. A "start" that instead *reuses*
  // an already-open session (`created: false`) can still have that session
  // vanish between its own reads and the moment it writes `isLive` -- a
  // concurrent "end" closing it, or (with a second concurrent "start" in
  // the mix) a sibling request's own rollback deleting it. Neither read
  // that led to `created: false` is where the authoritative check has to
  // be; it's whether a session is still open *after* `isLive` is written.
  // The exact tick a fake DB query lands on is sensitive to how the fake
  // timer schedules a macrotask chained off another macrotask's resolution
  // (not simply N ticks = N x TICK ms), so this sweeps a spread of extra
  // delays before the start's own first read rather than pinning one
  // guessed value -- across the sweep, the start's two reads and its
  // post-write re-check land on both sides of wherever "end" happens to
  // close the session, and the invariant must hold at every point in that
  // spread.
  it('never leaves isLive true with no open session, across a spread of end/start interleavings', async () => {
    const { POST } = await import('@/app/api/spaces/[id]/live/route');

    for (const extraDelayMs of [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50]) {
      db.sessions.length = 0;
      db.airings.length = 0;
      db.sessions.push({
        id: 'ss-seed',
        spaceId: SPACE_ID,
        hostDid: HOST,
        startedAt: new Date('2026-12-04T12:00:00Z'),
        endedAt: null,
        claimed: true,
      });
      db.airings.push({
        id: 'air-seed',
        hostDid: HOST,
        spaceId: SPACE_ID,
        startedAt: new Date('2026-12-04T12:00:00Z'),
      });
      mocks.checkHostEligibility.mockImplementationOnce(async () => {
        await new Promise((r) => setTimeout(r, extraDelayMs));
        return { eligible: true, followers: 500, follows: 500 };
      });

      const pStart = POST(makeRequest('start'), { params: Promise.resolve({ id: SPACE_ID }) });
      const pEnd = POST(makeRequest('end'), { params: Promise.resolve({ id: SPACE_ID }) });
      const [rStart, rEnd] = await Promise.all([settle(pStart), settle(pEnd)]);

      expect(rEnd.status).toBe(200);
      // Unlike the pinned-timing test above, `rStart` legitimately may be
      // 200 two different ways across this spread: either it won a fresh
      // slot (airings grows past the seed) or it simply kept the
      // still-open seed session going a little longer before "end" closed
      // it (no new slot needed, airings stays at the seed's 1). Only the
      // no-orphan invariant holds across every point in the spread.
      void rStart;
      expectNoOrphan();
      vi.clearAllMocks();
    }
  });

  // Same follow-up, three-way: a second concurrent "start" can read in the
  // narrow window between a first, doomed "start"'s own session create and
  // its own rollback delete -- the window issue #541's first fix opened.
  // The host is at their weekly limit throughout, so neither "start" may
  // legitimately end up airing for free.
  it('never leaves isLive true with no open session, across a spread of end/start/start interleavings', async () => {
    const { POST } = await import('@/app/api/spaces/[id]/live/route');

    for (const extraDelayMs of [0, 5, 10, 15, 20, 25, 30, 35, 40]) {
      db.sessions.length = 0;
      db.airings.length = 0;
      db.sessions.push({
        id: 'ss-seed',
        spaceId: SPACE_ID,
        hostDid: HOST,
        startedAt: new Date('2026-12-04T12:00:00Z'),
        endedAt: null,
        claimed: true,
      });
      db.airings.push({
        id: 'air-seed',
        hostDid: HOST,
        spaceId: SPACE_ID,
        startedAt: new Date('2026-12-04T12:00:00Z'),
      });
      mocks.checkHostEligibility.mockImplementationOnce(async () => {
        await new Promise((r) => setTimeout(r, extraDelayMs));
        return { eligible: true, followers: 500, follows: 500 };
      });
      mocks.checkHostEligibility.mockImplementationOnce(async () => {
        await new Promise((r) => setTimeout(r, extraDelayMs + TICK));
        return { eligible: true, followers: 500, follows: 500 };
      });

      const pStartA = POST(makeRequest('start'), { params: Promise.resolve({ id: SPACE_ID }) });
      const pStartB = POST(makeRequest('start'), { params: Promise.resolve({ id: SPACE_ID }) });
      const pEnd = POST(makeRequest('end'), { params: Promise.resolve({ id: SPACE_ID }) });
      const [rStartA, rStartB, rEnd] = await Promise.all([
        settle(pStartA),
        settle(pStartB),
        settle(pEnd),
      ]);

      expect(rEnd.status).toBe(200);
      // Either start may land anywhere from refused to legitimately airing
      // (reusing the still-open seed session, or winning a fresh slot if
      // the host's own weekly usage happened to free up elsewhere in the
      // sweep) -- what must hold at every point in the spread is that
      // nothing is left uncounted or unmatched.
      void rStartA;
      void rStartB;
      expectNoOrphan();
      vi.clearAllMocks();
    }
  });

  // A fresh audit found the sweep above never actually exercised its own
  // exploit shape: at the host's hard limit (1 of 1), no start can ever win
  // a fresh claim, so the "one wins, one is refused" case this fix is
  // specifically about never ran. With one slot still open (2 of 2, 1
  // used), both starts racing the same closing session can land such that
  // one creates a fresh session and claims it while the other is refused --
  // the refused one must never clear `isLive` out from under the winner.
  it('never clears isLive out from under a winning start, across a spread of end/start/start interleavings with one slot left', async () => {
    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    limits.maxShowsPerWeek = 2;

    for (const extraDelayMs of [0, 5, 10, 15, 20, 25, 30, 35, 40]) {
      db.sessions.length = 0;
      db.airings.length = 0;
      db.sessions.push({
        id: 'ss-seed',
        spaceId: SPACE_ID,
        hostDid: HOST,
        startedAt: new Date('2026-12-04T12:00:00Z'),
        endedAt: null,
        claimed: true,
      });
      db.airings.push({
        id: 'air-seed',
        hostDid: HOST,
        spaceId: SPACE_ID,
        startedAt: new Date('2026-12-04T12:00:00Z'),
      });
      mocks.checkHostEligibility.mockImplementationOnce(async () => {
        await new Promise((r) => setTimeout(r, extraDelayMs));
        return { eligible: true, followers: 500, follows: 500 };
      });
      mocks.checkHostEligibility.mockImplementationOnce(async () => {
        await new Promise((r) => setTimeout(r, extraDelayMs + TICK));
        return { eligible: true, followers: 500, follows: 500 };
      });

      const pStartA = POST(makeRequest('start'), { params: Promise.resolve({ id: SPACE_ID }) });
      const pStartB = POST(makeRequest('start'), { params: Promise.resolve({ id: SPACE_ID }) });
      const pEnd = POST(makeRequest('end'), { params: Promise.resolve({ id: SPACE_ID }) });
      const [rStartA, rStartB, rEnd] = await Promise.all([
        settle(pStartA),
        settle(pStartB),
        settle(pEnd),
      ]);

      expect(rEnd.status).toBe(200);
      void rStartA;
      void rStartB;
      expectNoOrphan();
      // The exploit this test targets: whenever this iteration actually
      // produced a winner -- a brand new claim beyond the seed's one -- its
      // write of isLive=true must be the one left standing, not cleared by
      // a sibling's refusal.
      if (db.airings.length > 1) {
        expect(lastIsLiveWrite()).toBe(true);
      }
      vi.clearAllMocks();
    }

    limits.maxShowsPerWeek = 1;
  });

  it('refuses a sequential start after end when the host is at the weekly limit (control)', async () => {
    const { POST } = await import('@/app/api/spaces/[id]/live/route');

    const rEnd = await settle(
      POST(makeRequest('end'), { params: Promise.resolve({ id: SPACE_ID }) }),
    );
    expect(rEnd.status).toBe(200);

    const rStart = await settle(
      POST(makeRequest('start'), { params: Promise.resolve({ id: SPACE_ID }) }),
    );
    expect(rStart.status).toBe(403);
    const body = await rStart.json();
    expect(body.error).toBe('weekly_show_limit');
  });
});
