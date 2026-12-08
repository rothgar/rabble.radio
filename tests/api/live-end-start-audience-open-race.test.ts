// tests/api/live-end-start-audience-open-race.test.ts
//
// Reproduction for issue #576: an "end" that lands while a "start" is still
// working through its per-listener audience-open loop leaves the listeners
// the start has not reached yet subscribed, with isLive=false and no open
// session.
//
// The issue #560 fix (src/app/api/spaces/[id]/live/route.ts) re-checks the
// session is still open *before* the start opens the audience, but the
// re-check and the audience-open are still separate steps, and
// setAudienceSubscriptions (src/lib/livekit.ts) is itself a list-then-update:
// one LiveKit list call, then one update call per listener. An "end" whose
// session close lands just after the start's re-check lists the room while
// the start is still working through it. The listeners the start has not
// reached yet still read canSubscribe:false, so the end skips them
// (livekit.ts, `if (perms.canSubscribe === allowed) continue;`), and the
// start then opens them. The Space is left isLive=false with no open session
// and part of the audience subscribed -- outside both sweeps
// (endOverlongShows and the listen-limit backstop), which only look at
// isLive=true.
//
// The fix adds a second re-check *after* the open loop returns, reading
// `isLive` together with the session (getLiveSession, src/lib/metrics.ts) and
// closing the audience again if the show ended while the loop ran. That
// close is sequential with the open loop, so its own snapshot always sees
// every listener the start just opened, whatever the end's own close loop
// did or did not catch.
//
// This test makes the audience mock non-atomic the way the real
// setAudienceSubscriptions is (one list snapshot, then one update call per
// listener), seats 30 listeners in the pre-show hold, and sends the "end" 75
// ticks after the "start" -- inside the start's audience-open loop. It
// asserts the invariant the system must hold: when the show is over
// (isLive false and/or no open session), no listener is still subscribed.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const TICK = 5; // one fake-DB / LiveKit call = one tick of 5 ms of fake time
const HOST = 'did:plc:host123';
const SPACE_ID = 'sp1';

const { db, prisma, mocks, listeners } = vi.hoisted(() => {
  const db = {
    sessions: [] as Array<{
      id: string;
      spaceId: string;
      hostDid: string;
      startedAt: Date;
      endedAt: Date | null;
    }>,
    airings: [] as Array<{ id: string; hostDid: string; spaceId: string; startedAt: Date }>,
    // Tracks the Space's isLive flag so getLiveSession's join (real
    // src/lib/metrics.ts, not mocked here) sees it: `setSpaceLive` itself is
    // mocked below (it lives in @/lib/spaces, replaced wholesale), so this is
    // the one place that flag is kept.
    isLive: false,
  };

  // The pre-show hold: 30 listeners already in the room, none of them able to
  // hear the stage yet (canSubscribe false).
  const listeners = Array.from({ length: 30 }, (_, i) => ({
    identity: `listener${i + 1}`,
    canPublish: false,
    canSubscribe: false,
  }));

  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 5));
  let sessionSeq = 0;

  const prisma = {
    showSession: {
      findFirst: async ({
        where,
        include,
      }: {
        where: { spaceId: string };
        include?: { space?: unknown };
      }) => {
        await tick();
        const row =
          db.sessions.find((s) => s.spaceId === where.spaceId && s.endedAt === null) ?? null;
        if (!row) return null;
        // getLiveSession (issue #576) joins on isLive; getOpenSession's own
        // plain `sessionInclude` does not ask for it.
        return include?.space ? { ...row, space: { isLive: db.isLive } } : row;
      },
      create: async ({ data }: { data: { spaceId: string; hostDid: string; startedAt: Date } }) => {
        await tick();
        const row = {
          id: `ss${++sessionSeq}`,
          spaceId: data.spaceId,
          hostDid: data.hostDid,
          startedAt: data.startedAt,
          endedAt: null as Date | null,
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
        return { audience: 'public' };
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
    hostTopicStats: {
      upsert: async () => {
        await tick();
        return {};
      },
    },
    topicStats: {
      upsert: async () => {
        await tick();
        return {};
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
    },
    $transaction: async (ops: Array<Promise<unknown>>) => {
      await tick();
      return Promise.all(ops);
    },
    // endLiveShow's stage cleanup (issue #549): finds nothing, no tick.
    $queryRaw: async () => [],
    stageInvite: { deleteMany: async () => ({ count: 0 }) },
    // Three shapes share $executeRaw:
    //  (1) the session-open conditional insert (startShowSession, issue #682
    //      re-audit): INSERT INTO "ShowSession" ... WHERE NOT EXISTS(...);
    //  (2) the weekly-claim INSERT (claimWeeklyShowSlot) -- values[1] is the
    //      host DID (a string);
    //  (3) the end's conditional session-close UPDATE (endShowSession) --
    //      values[1] is durationSeconds (a number).
    $executeRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
      return (async () => {
        await tick();
        if (strings.join('').includes('INSERT INTO "ShowSession"')) {
          const [id, spaceId, hostDid, startedAtIso] = values as [
            string,
            string,
            string,
            string,
            number,
            string,
          ];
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
          });
          return 1;
        }
        if (typeof values[1] === 'number') {
          // UPDATE "ShowSession" SET "endedAt"=... WHERE "id"=...
          const sessionId = values[4] as string;
          const row = db.sessions.find((s) => s.id === sessionId);
          if (row && row.endedAt === null) {
            row.endedAt = new Date();
            return 1;
          }
          return 0;
        }
        // INSERT INTO "ShowAiring" ... (the weekly claim)
        const [id, hostDid, spaceId, startedAtIso, , windowStartIso, limit] = values as [
          string,
          string,
          string,
          string,
          string,
          string,
          number,
        ];
        const windowStart = new Date(String(windowStartIso).replace(' ', 'T'));
        const inWindow = db.airings.filter(
          (a) => a.hostDid === hostDid && a.startedAt >= windowStart,
        ).length;
        if (inWindow < limit) {
          db.airings.push({
            id: id as string,
            hostDid: hostDid as string,
            spaceId: spaceId as string,
            startedAt: new Date(startedAtIso as string),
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
    // Non-atomic, like the real setAudienceSubscriptions (src/lib/livekit.ts):
    // one list call (a snapshot, like LiveKit's listParticipants) followed by
    // one update call per listener, one tick each, skipping listeners already
    // at the target. This is what makes the race reproducible.
    setAudienceSubscriptions: vi.fn(
      async (_roomName: string, allowed: boolean): Promise<number> => {
        const snapshot = listeners.map((l) => ({
          identity: l.identity,
          canPublish: l.canPublish,
          canSubscribe: l.canSubscribe,
        }));
        await tick(); // listParticipants
        let updated = 0;
        for (const p of snapshot) {
          if (p.canPublish !== false) continue;
          if (p.canSubscribe === allowed) continue;
          await tick(); // updateParticipant
          const target = listeners.find((l) => l.identity === p.identity)!;
          target.canSubscribe = allowed;
          updated++;
        }
        return updated;
      }),
    broadcastRoomData: vi.fn<
      (roomName: string, data: { type: string; onAir?: boolean }) => Promise<boolean>
    >(async () => true),
    pushRemindersOnAir: vi.fn(async () => ({ users: 0, delivered: 0 })),
    pushHostFollowersOnAir: vi.fn(async () => ({ users: 0, delivered: 0 })),
    pushShowFollowersOnAir: vi.fn(async () => ({ users: 0, delivered: 0 })),
    findActiveRecordingForSpace: vi.fn(async () => null),
  };

  return { db, prisma, mocks, listeners };
});

vi.mock('@/lib/db', () => ({
  prisma,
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
  getSpaceById: async (id: string) => makeSpace(id),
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
    maxShowsPerWeek: 1,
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
    isLive: false,
    audience: 'public',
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

// Advance the fake clock far past every timer the two requests can schedule, so
// both are fully settled by the time this returns.
async function settle<T>(promise: Promise<T>): Promise<T> {
  for (let i = 0; i < 200; i++) {
    await vi.advanceTimersByTimeAsync(TICK);
  }
  return promise;
}

const isLiveWrites = (): boolean[] =>
  (mocks.setSpaceLive.mock.calls as Array<[string, boolean]>).map((c) => c[1]);

beforeEach(() => {
  vi.useFakeTimers();
  db.sessions.length = 0;
  db.airings.length = 0;
  db.isLive = false;
  for (const l of listeners) l.canSubscribe = false;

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
  mocks.setSpaceLive.mockImplementation(async (id: string, isLive: boolean) => {
    await new Promise((r) => setTimeout(r, TICK));
    db.isLive = isLive;
    return { ...makeSpace(id), isLive };
  });
  mocks.checkHostEligibility.mockResolvedValue({ eligible: true, followers: 500, follows: 500 });
  mocks.canUsePaidFeatures.mockResolvedValue(true);
  // The slow step: the status publish is a write to the host's own PDS, which
  // the host can slow down arbitrarily. 60 ticks keeps the "end" (sent 75
  // ticks in) landing inside the start's audience-open window.
  mocks.publishLiveStatus.mockImplementation(async () => {
    await new Promise((r) => setTimeout(r, TICK * 60));
    return {
      ok: true,
      uri: 'at://did:plc:host123/app.bsky.actor.status/self',
      record: { status: 'live' },
    };
  });
  mocks.deleteLiveStatus.mockResolvedValue({ ok: true, uri: '', record: null });
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('POST /api/spaces/[id]/live, an end landing inside the start\'s audience-open (#576)', () => {
  it('does not leave part of the audience subscribed after the show has ended', async () => {
    const { POST } = await import('@/app/api/spaces/[id]/live/route');

    const pStart = POST(makeRequest('start'), { params: Promise.resolve({ id: SPACE_ID }) });
    // The end lands 75 ticks in: the start is past its 60-tick publish and is
    // working through its per-listener audience-open loop, so the end's own
    // close lands in the middle of that loop.
    await vi.advanceTimersByTimeAsync(TICK * 75);
    const pEnd = POST(makeRequest('end'), { params: Promise.resolve({ id: SPACE_ID }) });
    const [rStart, rEnd] = await Promise.all([settle(pStart), settle(pEnd)]);

    // Both requests complete; the end wins the isLive flag.
    expect(rEnd.status).toBe(200);
    expect(rStart.status).toBe(200);
    const isLive = isLiveWrites();
    expect(isLive).toContainEqual(true);
    expect(isLive.at(-1)).toBe(false);

    const openSessions = db.sessions.filter((s) => s.endedAt === null).length;
    const stillSubscribed = listeners.filter((l) => l.canSubscribe).length;

    // The invariant: when the show is over (isLive false and/or no open
    // session), no listener may still be subscribed. Both sweeps
    // (endOverlongShows, the listen-limit backstop) only look at
    // isLive=true, so an audience left open under isLive=false runs
    // uncapped until the Space's 24-hour TTL.
    const showIsOver = isLive.at(-1) !== true || openSessions === 0;
    if (showIsOver) {
      expect(
        stillSubscribed,
        `${stillSubscribed} listener(s) still subscribed with isLive=${isLive.at(-1)} and ${openSessions} open session(s)`,
      ).toBe(0);
    }
  });
});
