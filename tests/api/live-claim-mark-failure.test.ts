// tests/api/live-claim-mark-failure.test.ts
//
// #603: a transient failure of the `markSessionClaimed` D1 write — after
// `claimWeeklyShowSlot` already succeeded — must not leave a paid, airing
// show with `claimed: false` in the DB. `endOverlongShows` ends any open,
// unclaimed session as an orphan, so within one sweep (~5 min) the paid
// show would otherwise be cut short even though its slot was already
// consumed. The fix fails the start instead, and releases the slot so the
// host isn't charged for a show that never aired.
//
// The REAL `markSessionClaimed` runs here (it now throws instead of
// swallowing, src/lib/metrics.ts); only the D1 write itself is made to fail.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const {
  mockSessionUpdateMany,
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
  mockStartRecording,
  mockFindActiveRecordingForSpace,
  mockCheckHostEligibility,
  mockCanUsePaidFeatures,
  mockGetOpenSession,
  mockGetSpaceById,
  mockStartShowSession,
  mockDiscardShowSession,
  mockWeeklyShowUsage,
  mockClaimWeeklyShowSlot,
  mockReleaseWeeklyShowSlot,
  mockGetRoomListenerIdentities,
  mockGetRoomSpeakerIdentities,
} = vi.hoisted(() => ({
  mockSessionUpdateMany: vi.fn(),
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
  mockStartRecording: vi.fn(async () => null),
  mockFindActiveRecordingForSpace: vi.fn(async () => null),
  mockCheckHostEligibility: vi.fn(),
  mockCanUsePaidFeatures: vi.fn(async () => true),
  mockGetOpenSession: vi.fn(),
  mockGetSpaceById: vi.fn(),
  mockStartShowSession: vi.fn(),
  mockDiscardShowSession: vi.fn(async () => true),
  mockWeeklyShowUsage: vi.fn(),
  mockClaimWeeklyShowSlot: vi.fn(),
  mockReleaseWeeklyShowSlot: vi.fn(async () => undefined),
  mockGetRoomListenerIdentities: vi.fn(async () => [] as string[]),
  mockGetRoomSpeakerIdentities: vi.fn(async () => [] as string[]),
}));

// The only prisma surface the real `markSessionClaimed` touches:
// `prisma.showSession.updateMany({ where: { id, claimed: false },
// data: { claimed: true } })` (issue #772: a single-winner conditional
// update, not a plain update).
vi.mock('@/lib/db', () => ({
  prisma: {
    showSession: { updateMany: mockSessionUpdateMany },
  },
}));

// The REAL metrics module (so the real `markSessionClaimed` runs against the
// failing D1 write above); only the session-lifecycle entry points the route
// also calls are stood in for.
vi.mock('@/lib/metrics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/metrics')>();
  return {
    ...actual,
    startShowSession: mockStartShowSession,
    getOpenSession: mockGetOpenSession,
    endShowSession: vi.fn(async () => undefined),
    discardShowSession: mockDiscardShowSession,
    recordJoin: vi.fn(async () => undefined),
    recordLeave: vi.fn(async () => undefined),
    recordStageChange: vi.fn(async () => undefined),
  };
});

vi.mock('@/lib/reaction-buffer', () => ({
  flushSpaceReactions: vi.fn(async () => undefined),
}));

vi.mock('@/lib/show-limits', () => ({
  showLimitsFor: vi.fn(async () => ({ maxListeners: 100, maxShowMinutes: 75, canRecord: true })),
}));

vi.mock('@/lib/weekly-show-limit', () => ({
  weeklyShowUsage: mockWeeklyShowUsage,
  claimWeeklyShowSlot: mockClaimWeeklyShowSlot,
  releaseWeeklyShowSlot: mockReleaseWeeklyShowSlot,
  weeklyShowLimitMessage: (usage: { limit: number | null; resetsAt: string | null }) =>
    `You've aired ${usage.limit} shows this week, the most your plan allows.`,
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
  startRecording: mockStartRecording,
  stopRecording: vi.fn(async () => false),
  setAudienceSubscriptions: mockSetAudienceSubscriptions,
  broadcastRoomData: mockBroadcastRoomData,
  getRoomListenerIdentities: mockGetRoomListenerIdentities,
  getRoomSpeakerIdentities: mockGetRoomSpeakerIdentities,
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
  getSpaceById: mockGetSpaceById,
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

function makeSpace(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sp1',
    slug: 'room',
    title: 'My room',
    description: null,
    hostId: 'did:plc:host123',
    isLive: false,
    audience: 'public',
    createdAt: new Date('2025-01-02T00:00:00Z'),
    updatedAt: new Date('2025-01-02T00:00:00Z'),
    host: {
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
      displayName: null,
      avatarUrl: null,
    },
    ...overrides,
  };
}

function makeRequest(body: unknown) {
  return new NextRequest('http://localhost/api/spaces/sp1/live', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// The open session this start converges on: the slot was claimed, but the
// mark write below fails, so the row stays `claimed: false`.
const OPEN_SESSION = {
  id: 'sess1',
  spaceId: 'sp1',
  hostDid: 'did:plc:host123',
  startedAt: new Date('2025-01-02T00:00:00Z'),
  endedAt: null,
  claimed: false,
  tags: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  mockGetCurrentUser.mockResolvedValue({ did: 'did:plc:host123', handle: 'alice.bsky.social' });
  mockResolveSpaceForUser.mockResolvedValue({ space: makeSpace(), isHost: true });
  mockToPublicSpace.mockImplementation((space: unknown) => space);
  mockCheckHostEligibility.mockResolvedValue({ eligible: true, followers: 500, follows: 500 });
  mockPublishLiveStatus.mockResolvedValue({
    ok: true,
    uri: 'at://did:plc:host123/app.bsky.actor.status/self',
    record: { status: 'live' },
  });
  mockSetSpaceLive.mockImplementation(async (id: string, isLive: boolean) =>
    makeSpace({ id, isLive })
  );
  // A hint that a session is (or is being) open, so the route takes the
  // `created && !claimedUpfront` branch: claim first, mark afterwards.
  mockGetOpenSession.mockResolvedValue(OPEN_SESSION);
  mockGetSpaceById.mockResolvedValue(makeSpace());
  mockStartShowSession.mockResolvedValue({ session: OPEN_SESSION, created: true });
  mockWeeklyShowUsage.mockResolvedValue({ limit: null, used: 0, resetsAt: null });
  mockClaimWeeklyShowSlot.mockResolvedValue({ claimed: true, id: 'air-1' });
  // The transient D1 failure: every attempt to write the claim mark fails.
  mockSessionUpdateMany.mockRejectedValue(new Error('D1 transient: request timed out'));
});

describe('POST /api/spaces/[id]/live with a failed claim-mark write (#603)', () => {
  it('never leaves an airing show without its claim marked in the DB', async () => {
    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });

    // The slot was claimed...
    expect(mockClaimWeeklyShowSlot).toHaveBeenCalledWith('did:plc:host123', 'sp1', expect.any(Date));
    // ...but the mark never landed: every write attempt failed, so the row
    // in D1 is still `claimed: false`.
    expect(mockSessionUpdateMany).toHaveBeenCalled();

    const wentLive = mockSetSpaceLive.mock.calls.some(
      ([id, live]) => id === 'sp1' && live === true
    );

    // A show may only be live if its slot is marked claimed in the DB.
    // In this world the mark can never land, so the start must not have
    // gone live: otherwise `endOverlongShows` treats the paid, airing show
    // as an unclaimed orphan and ends it within one sweep (~5 minutes).
    expect(
      wentLive,
      'show went live although its claim mark could not be written: the overlong sweep will end this paid show as an orphan (#603)'
    ).toBe(false);

    // The session the failed mark would have left behind as a phantom
    // orphan is torn down...
    expect(mockDiscardShowSession).toHaveBeenCalledWith('sess1');
    // ...and the weekly slot already charged for it is handed back, by the
    // id `claimWeeklyShowSlot` reported, not the `(hostDid, spaceId,
    // startedAt)` triple (issue #607: that triple isn't unique, so deleting
    // by it could also refund a different, still-airing show's claim): the
    // host must not be billed for a show that never aired.
    expect(mockReleaseWeeklyShowSlot).toHaveBeenCalledWith('air-1');

    expect(res.status).toBe(500);
  });

  it('does not release the slot when the discard fails (issue #607)', async () => {
    // The session can't be confirmed gone, so it may still be open and
    // unclaimed — releasing the slot behind it would let the next "start"
    // reuse it for a show that's still charged for nothing.
    mockDiscardShowSession.mockResolvedValue(false);
    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });

    expect(mockDiscardShowSession).toHaveBeenCalledWith('sess1');
    expect(mockReleaseWeeklyShowSlot).not.toHaveBeenCalled();
  });
});
