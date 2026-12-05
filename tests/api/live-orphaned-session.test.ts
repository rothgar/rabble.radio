// tests/api/live-orphaned-session.test.ts
//
// Regression test for #555: when the rollback delete of a refused claim
// fails, the open session it leaves behind must not be reusable for free
// by the next start.
//
// The real @/lib/metrics and @/lib/weekly-show-limit modules run here
// against a fake prisma: the first start's claim is refused (the host is at
// the weekly limit) and the rollback delete of the freshly created session
// throws, so the session row stays open. The next start must still be
// refused with weekly_show_limit, not go on air for free.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const HOST = 'did:plc:host123';

// S1: the session that was open when the first start began (a concurrent
// "end" closes it before startShowSession's own read). S2: the session the
// first start creates, whose rollback delete fails and which stays open.
const S1 = { id: 'S1', spaceId: 'sp1', hostDid: HOST, startedAt: new Date(), tags: [] as string[] };
const S2 = { id: 'S2', spaceId: 'sp1', hostDid: HOST, startedAt: new Date(), tags: [] as string[] };

// What getOpenSession's findFirst returns, in call order:
//   1. first start's early hint: S1 is still open
//   2. first start's startShowSession read: the concurrent "end" closed S1
//   3.-5. second start: the orphaned S2 is what's open
let findFirstQueue: Array<typeof S1 | null> = [];
let findFirstCalls = 0;

const fakePrisma = {
  showSession: {
    findFirst: async () => {
      const i = findFirstCalls++;
      return i < findFirstQueue.length ? findFirstQueue[i] : S2;
    },
    create: async () => S2,
    // The rollback delete fails: this is what orphans the session.
    delete: async () => {
      throw new Error('simulated D1 failure');
    },
  },
  showAiring: {
    count: async () => 3, // at the weekly limit
    findFirst: async () => null,
  },
  // The atomic claim never inserts: the host is at the weekly limit.
  $executeRaw: async () => 0,
};

vi.mock('@/lib/db', () => ({
  prisma: fakePrisma,
  toSqliteIso: (d: Date) => d.toISOString().replace('Z', '+00:00'),
}));

vi.mock('@/lib/show-limits', () => ({
  showLimitsFor: vi.fn(async () => ({ maxShowsPerWeek: 3, maxShowMinutes: 75, canRecord: false })),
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
    host: {
      did: HOST,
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
  findFirstCalls = 0;
  findFirstQueue = [S1, null, S2, S2, S2];
  mockGetCurrentUser.mockResolvedValue({ did: HOST, handle: 'alice.bsky.social' });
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
  mockFindActiveRecordingForSpace.mockResolvedValue(null);
  mockCheckHostEligibility.mockResolvedValue({ eligible: true, followers: 500, follows: 500 });
  mockCanUsePaidFeatures.mockResolvedValue(true);
});

describe('POST /api/spaces/[id]/live, failed discard must not leave a reusable session (#555)', () => {
  it('still refuses the next start with weekly_show_limit after a failed rollback delete', async () => {
    const { POST } = await import('@/app/api/spaces/[id]/live/route');

    // First start: S1 is open when the hint is read, but a concurrent "end"
    // closes it before startShowSession's own read, so a fresh session S2 is
    // created. The host is at the weekly limit, the claim is refused, and the
    // rollback delete of S2 fails (simulated D1 error) — S2 stays open.
    const first = await POST(makeRequest('sp1'), { params: Promise.resolve({ id: 'sp1' }) });
    expect(first.status).toBe(403);
    expect(await first.json()).toMatchObject({ error: 'weekly_show_limit' });

    // Second start: the orphaned S2 is still open. It must not be reusable
    // for free — the host is still at the weekly limit, so this start must
    // be refused the same way.
    const second = await POST(makeRequest('sp1'), { params: Promise.resolve({ id: 'sp1' }) });
    expect(second.status).toBe(403);
    expect(await second.json()).toMatchObject({ error: 'weekly_show_limit' });
  });
});
