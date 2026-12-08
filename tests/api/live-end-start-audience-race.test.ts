// tests/api/live-end-start-audience-race.test.ts
//
// Acceptance test for issue #560: a "start" that is still publishing its
// going-live status when an "end" lands must not reopen the audience
// afterward. The start writes isLive=true and then awaits its (slow)
// Bluesky status publish; an "end" that lands in that window clears
// isLive, closes the session and closes the audience's subscriptions.
// When the start resumes it must not reopen the subscriptions or
// broadcast on-air for a show that is over: both sweeps
// (endOverlongShows, the listen-limit backstop) only look at
// isLive=true, so an audience left open under isLive=false is invisible
// to them until the Space's 24-hour TTL.
//
// The real route, src/lib/metrics.ts, src/lib/weekly-show-limit.ts and
// src/lib/live.ts run here against an in-memory database in which every
// query takes one tick of fake time (5 ms). The status publish takes 60
// ticks and the "end" is sent 10 ticks after the "start", so it lands
// inside the publish window, every time.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const TICK = 5; // one fake-DB query = one tick of 5 ms of fake time
const HOST = 'did:plc:host123';
const SPACE_ID = 'sp1';

const { db, prisma, mocks } = vi.hoisted(() => {
  const db = {
    sessions: [] as Array<{
      id: string;
      spaceId: string;
      hostDid: string;
      startedAt: Date;
      endedAt: Date | null;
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
    // endLiveShow's stage cleanup (issue #549): clearStageForSpace's
    // `DELETE ... RETURNING` finds nothing in this fixture, and no tick, so
    // it does not perturb this race's pinned interleaving.
    $queryRaw: async () => [],
    stageInvite: { deleteMany: async () => ({ count: 0 }) },
    // Two shapes share $executeRaw (issue #682 re-audit):
    //  (1) the session-open conditional insert (startShowSession):
    //      INSERT INTO "ShowSession" ... WHERE NOT EXISTS (open session);
    //  (2) the weekly-claim INSERT INTO "ShowAiring" ... (claimWeeklyShowSlot).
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
    setAudienceSubscriptions: vi.fn<(roomName: string, on: boolean) => Promise<number>>(
      async () => 1,
    ),
    broadcastRoomData: vi.fn<
      (roomName: string, data: { type: string; onAir?: boolean }) => Promise<boolean>
    >(async () => true),
    pushRemindersOnAir: vi.fn(async () => ({ users: 0, delivered: 0 })),
    pushHostFollowersOnAir: vi.fn(async () => ({ users: 0, delivered: 0 })),
    pushShowFollowersOnAir: vi.fn(async () => ({ users: 0, delivered: 0 })),
    findActiveRecordingForSpace: vi.fn(async () => null),
  };

  return { db, prisma, mocks };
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

// Advance the fake clock far past every timer the two requests can schedule
// (the whole race plays out inside the first ~70 ticks of fake time), so the
// promises are settled by the time this returns.
async function settle<T>(promise: Promise<T>): Promise<T> {
  for (let i = 0; i < 120; i++) {
    await vi.advanceTimersByTimeAsync(TICK);
  }
  return promise;
}

const isLiveWrites = (): boolean[] =>
  (mocks.setSpaceLive.mock.calls as Array<[string, boolean]>).map((c) => c[1]);

const subsWrites = (): boolean[] =>
  (mocks.setAudienceSubscriptions.mock.calls as Array<[string, boolean]>).map((c) => c[1]);

const onAirBroadcasts = (): boolean[] =>
  (mocks.broadcastRoomData.mock.calls as Array<[string, { type: string; onAir?: boolean }]>).filter(
    (c) => c[1]?.type === 'on_air_changed',
  ).map((c) => c[1].onAir as boolean);

beforeEach(() => {
  vi.useFakeTimers();
  db.sessions.length = 0;
  db.airings.length = 0;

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
    return { ...makeSpace(id), isLive };
  });
  mocks.checkHostEligibility.mockResolvedValue({ eligible: true, followers: 500, follows: 500 });
  mocks.canUsePaidFeatures.mockResolvedValue(true);
  // The slow step: the status publish is a write to the host's own PDS, which
  // the host can slow down arbitrarily. 60 ticks keeps the "end", sent 10
  // ticks in, comfortably inside the publish window.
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

describe('POST /api/spaces/[id]/live, an end landing inside a start\'s publish (#560)', () => {
  it('does not leave the audience open when the end lands inside the start\'s publish', async () => {
    const { POST } = await import('@/app/api/spaces/[id]/live/route');

    const pStart = POST(makeRequest('start'), { params: Promise.resolve({ id: SPACE_ID }) });
    // The end lands 10 ticks in: the start is still inside its 60-tick
    // publishLiveStatus, so the end's teardown lands in the middle of it.
    await vi.advanceTimersByTimeAsync(TICK * 10);
    const pEnd = POST(makeRequest('end'), { params: Promise.resolve({ id: SPACE_ID }) });
    const [rStart, rEnd] = await Promise.all([settle(pStart), settle(pEnd)]);

    // The start's own status code is a design choice for the fix (200 with
    // the off-air state, or an error); the invariant below is what matters.
    void rStart;
    // The end always works.
    expect(rEnd.status).toBe(200);

    // The race played out as intended: the start wrote isLive=true first,
    // then the end cleared it while the start was still publishing.
    expect(isLiveWrites()).toEqual([true, false]);

    const lastIsLive = isLiveWrites().at(-1);
    const openSessions = db.sessions.filter((s) => s.endedAt === null).length;
    const lastSubs = subsWrites().at(-1);
    const lastOnAir = onAirBroadcasts().at(-1);

    // The invariant: the audience is never left open for a show that is not
    // live. If the show is over (isLive false and/or no session open), the
    // last audience effect must have been a close, not an open. Both sweeps
    // (endOverlongShows, the listen-limit backstop) only look at
    // isLive=true, so an audience left open under isLive=false would run
    // uncapped until the Space's 24-hour TTL.
    if (lastIsLive !== true || openSessions === 0) {
      expect(lastSubs, 'audience subscriptions left open after the show ended').toBe(false);
      expect(lastOnAir, 'on-air broadcast left on after the show ended').toBe(false);
    }
  });
});
