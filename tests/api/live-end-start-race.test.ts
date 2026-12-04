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
    // The atomic claim from src/lib/weekly-show-limit.ts:
    // INSERT INTO "ShowAiring" (...) SELECT ... WHERE (COUNT in window) < limit
    $executeRaw: (_strings: TemplateStringsArray, ...values: unknown[]) => {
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

  return { db, prisma, mocks };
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
  db.sessions.length = 0;
  db.airings.length = 0;
  // The host is live right now and at their weekly limit: 1 of 1 shows.
  db.sessions.push({
    id: 'ss-seed',
    spaceId: SPACE_ID,
    hostDid: HOST,
    startedAt: new Date('2026-12-04T12:00:00Z'),
    endedAt: null,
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
