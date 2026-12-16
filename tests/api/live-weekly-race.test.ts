// tests/api/live-weekly-race.test.ts
//
// Acceptance test for issue #531: concurrent "start" requests for different
// shows of the same host must never both pass the weekly show allowance.
// `@/lib/weekly-show-limit` is the real module here (only `@/lib/db` and
// `@/lib/show-limits` are mocked): the fix lives in `claimWeeklyShowSlot`'s
// single `INSERT ... SELECT ... WHERE` statement, not in this route, so the
// test exercises it for real.
//
// The fake `$executeRaw` below models exactly what SQLite (and so D1) does
// with that statement: one synchronous read-and-write per call, with no
// `await` in between, so two concurrent calls against the same counter can
// never both read it as under the limit before either claims.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const LIMIT = 3;
let sessionsInWindow = 2;

const fakePrisma = {
  showAiring: {
    count: async () => sessionsInWindow,
    findFirst: async () => null,
    create: async () => undefined,
    // A release deletes the ShowAiring row, so the in-window count drops by
    // one (releaseWeeklyShowSlot / releaseCoHostWeeklySlot both deleteMany).
    deleteMany: async () => {
      sessionsInWindow = Math.max(0, sessionsInWindow - 1);
      return { count: 1 };
    },
  },
  $executeRaw: (_strings: TemplateStringsArray, ...values: unknown[]) => {
    const limit = values[values.length - 1] as number;
    if (sessionsInWindow < limit) {
      sessionsInWindow += 1;
      return Promise.resolve(1);
    }
    return Promise.resolve(0);
  },
};

vi.mock('@/lib/db', () => ({
  prisma: fakePrisma,
  toSqliteIso: (d: Date) => d.toISOString().replace('Z', '+00:00'),
}));

// The go-live route re-arms the in-app due-poll (issue #972); these are no-ops
// here so the fake prisma above is never touched by the reset.
vi.mock('@/lib/host-follows', () => ({
  resetHostFollowNotifications: vi.fn(async () => undefined),
}));
vi.mock('@/lib/show-follows', () => ({
  resetShowFollowNotifications: vi.fn(async () => undefined),
}));

// The real weekly-show-limit module runs against the fake prisma above;
// only the plan lookup is mocked.
vi.mock('@/lib/show-limits', () => ({
  showLimitsFor: vi.fn(async () => ({ maxShowsPerWeek: LIMIT, maxShowMinutes: 75, canRecord: false })),
}));

const {
  mockGetCurrentUser,
  mockResolveSpaceForUser,
  mockSetSpaceLive,
  mockPublishLiveStatus,
  mockToPublicSpace,
  mockSetAudienceSubscriptions,
  mockBroadcastRoomData,
  mockPushRemindersOnAir,
  mockPushHostFollowersOnAir,
  mockPushShowFollowersOnAir,
  mockFindActiveRecordingForSpace,
  mockCheckHostEligibility,
  mockCanUsePaidFeatures,
  mockGetOpenSession,
  mockStartShowSession,
} = vi.hoisted(() => ({
  mockGetCurrentUser: vi.fn(),
  mockResolveSpaceForUser: vi.fn(),
  mockSetSpaceLive: vi.fn(),
  mockPublishLiveStatus: vi.fn(),
  mockToPublicSpace: vi.fn(),
  mockSetAudienceSubscriptions: vi.fn(async () => 0),
  mockBroadcastRoomData: vi.fn(async () => true),
  mockPushRemindersOnAir: vi.fn(async () => ({ users: 0, delivered: 0 })),
  mockPushHostFollowersOnAir: vi.fn(async () => ({ users: 0, delivered: 0 })),
  mockPushShowFollowersOnAir: vi.fn(async () => ({ users: 0, delivered: 0 })),
  mockFindActiveRecordingForSpace: vi.fn(async () => null),
  mockCheckHostEligibility: vi.fn(),
  mockCanUsePaidFeatures: vi.fn(async () => true),
  mockGetOpenSession: vi.fn(),
  mockStartShowSession: vi.fn(),
}));

vi.mock('@/lib/metrics', () => ({
  startShowSession: mockStartShowSession,
  endShowSession: vi.fn(async () => undefined),
  getOpenSession: mockGetOpenSession,
  getLiveSession: mockGetOpenSession,
  discardShowSession: vi.fn(async () => undefined),
  markSessionClaimed: vi.fn(async () => undefined),
  setSessionLiveStatusDid: vi.fn(async () => undefined),
  recordJoin: vi.fn(async () => undefined),
  recordLeave: vi.fn(async () => undefined),
  recordStageChange: vi.fn(async () => undefined),
}));

vi.mock('@/lib/paid-features', () => ({
  canUsePaidFeatures: mockCanUsePaidFeatures,
  PAID_FEATURE_MESSAGES: {
    schedule: 'Scheduling a show is part of a paid plan.',
    audience: 'Choosing who can join is part of a paid plan.',
  },
  PLAN_REQUIRED: 'plan_required',
}));

vi.mock('@/lib/push', () => ({
  pushRemindersOnAir: mockPushRemindersOnAir,
  pushHostFollowersOnAir: mockPushHostFollowersOnAir,
  pushShowFollowersOnAir: mockPushShowFollowersOnAir,
}));

vi.mock('@/lib/livekit', () => ({
  roomNameForSpace: (id: string) => `space-${id}`,
  startRecording: vi.fn(async () => null),
  stopRecording: vi.fn(async () => false),
  setAudienceSubscriptions: mockSetAudienceSubscriptions,
  broadcastRoomData: mockBroadcastRoomData,
  getRoomListenerIdentities: vi.fn(async () => [] as string[]),
  getRoomSpeakerIdentities: vi.fn(async () => [] as string[]),
}));

vi.mock('@/lib/recording', () => ({
  findActiveRecordingForSpace: mockFindActiveRecordingForSpace,
  createRecording: vi.fn(async () => undefined),
  buildRecordingKey: () => 'key',
}));

vi.mock('@/lib/session', () => ({
  getCurrentUser: mockGetCurrentUser,
}));

vi.mock('@/lib/spaces', () => ({
  originFromRequest: (request: Request) => new URL(request.url).origin,
  defaultPublicOrigin: () => 'https://rabble.invalid',
  resolveSpaceForUser: mockResolveSpaceForUser,
  setSpaceLive: mockSetSpaceLive,
  toPublicSpace: mockToPublicSpace,
}));

vi.mock('@/lib/atproto', () => ({
  publishLiveStatus: mockPublishLiveStatus,
  deleteLiveStatus: vi.fn(),
}));

vi.mock('@/lib/host-eligibility', () => ({
  checkHostEligibility: mockCheckHostEligibility,
  hostIneligibleMessage: (e: { followers: number; follows: number }) =>
    `Hosting needs 100 followers and 20 follows on Bluesky; you have ${e.followers} and ${e.follows}.`,
  MIN_FOLLOWERS: 100,
  MIN_FOLLOWS: 20,
}));

function makeSpace(id: string) {
  return {
    id,
    slug: id,
    title: `Show ${id}`,
    description: null,
    hostId: 'did:plc:host123',
    isLive: false,
    audience: 'public',
    tags: [],
    createdAt: new Date('2025-01-02T00:00:00Z'),
    updatedAt: new Date('2025-01-02T00:00:00Z'),
    host: {
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
      displayName: null,
      avatarUrl: null,
    },
  };
}

function makeRequest(id: string) {
  return new NextRequest(`http://localhost/api/spaces/${id}/live`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'start' }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionsInWindow = 2; // two shows already aired this week; limit is 3
  mockGetCurrentUser.mockResolvedValue({
    did: 'did:plc:host123',
    handle: 'alice.bsky.social',
  });
  mockResolveSpaceForUser.mockImplementation(async (id: string) => ({
    space: makeSpace(id),
    isHost: true,
  }));
  mockToPublicSpace.mockImplementation(
    (space: { id: string; isLive: boolean; title: string }) => ({
      id: space.id,
      isLive: space.isLive,
      title: space.title,
    })
  );
  mockSetSpaceLive.mockImplementation(async (id: string) => makeSpace(id));
  mockPublishLiveStatus.mockResolvedValue({
    ok: true,
    uri: 'at://did:plc:host123/app.bsky.actor.status/self',
    record: { status: 'live' },
  });
  mockGetOpenSession.mockResolvedValue(null);
  mockStartShowSession.mockImplementation(async () => ({ id: 'ss1', startedAt: new Date() }));
  mockFindActiveRecordingForSpace.mockResolvedValue(null);
  mockCheckHostEligibility.mockResolvedValue({ eligible: true, followers: 500, follows: 500 });
  mockCanUsePaidFeatures.mockResolvedValue(true);
});

describe('POST /api/spaces/[id]/live, weekly allowance under concurrency (#531)', () => {
  it('admits at most one of two concurrent starts when one weekly slot remains', async () => {
    const { POST } = await import('@/app/api/spaces/[id]/live/route');

    // Two of the host's shows go live at the same moment; one weekly slot
    // remains (2 of 3 used).
    const [r1, r2] = await Promise.all([
      POST(makeRequest('sp1'), { params: Promise.resolve({ id: 'sp1' }) }),
      POST(makeRequest('sp2'), { params: Promise.resolve({ id: 'sp2' }) }),
    ]);

    const outcomes = [r1, r2].map((r) => r.status).sort();
    // Exactly one start may succeed; the other must be refused with the
    // weekly-limit error. Both passing means the cap was exceeded.
    expect(outcomes).toEqual([200, 403]);
    const refused = [r1, r2].find((r) => r.status === 403);
    const body = await refused!.json();
    expect(body.error).toBe('weekly_show_limit');
    // The window now holds 3 shows, not 4.
    expect(sessionsInWindow).toBe(3);
  });

  it('releases the owner slot when a start converges on a session it did not create (#682 re-audit)', async () => {
    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    // Clean slate: no shows aired this week yet.
    sessionsInWindow = 0;
    // A session another start opened first: the request under test converges
    // onto it rather than opening a second one.
    const winnerSession = {
      id: 'ss1',
      spaceId: 'sp1',
      startedAt: new Date(),
      claimed: true,
      endedAt: null,
    };
    // First read (the upfront hint) sees nothing open, so the route claims an
    // owner slot up front; the later confirm read sees the session it converges
    // on, so it takes the "converge on someone else's session" path.
    mockGetOpenSession.mockResolvedValueOnce(null);
    mockGetOpenSession.mockResolvedValue(winnerSession);
    mockStartShowSession.mockResolvedValue({ session: winnerSession, created: false });

    const res = await POST(makeRequest('sp1'), { params: Promise.resolve({ id: 'sp1' }) });

    // The start succeeds by converging on the existing session…
    expect(res.status).toBe(200);
    // …and the owner slot it claimed up front is released again: a 200 means a
    // slot was claimed, and the window is back to zero, so that slot was
    // released rather than kept. A burst of such converging starts therefore
    // cannot drain the owner's weekly allowance (issue #682 re-audit).
    expect(sessionsInWindow).toBe(0);
  });
});
