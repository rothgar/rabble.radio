// tests/api/live.test.ts
//
// Exercises POST /api/spaces/[id]/live. Mocks the spaces/session/atproto
// modules so we can drive auth, host role, and start/end actions.

import { describe, it, expect, vi, beforeEach } from 'vitest';

// The modules under test pull in @/lib/db transitively; stub it so no real
// PrismaClient is constructed (its engine load rejects asynchronously).
vi.mock('@/lib/metrics', () => ({
  startShowSession: vi.fn(async () => ({ session: undefined, created: true })),
  endShowSession: vi.fn(async () => undefined),
  discardShowSession: mockDiscardShowSession,
  markSessionClaimed: vi.fn(async () => undefined),
  getOpenSession: mockGetOpenSession,
  getLiveSession: mockGetLiveSession,
  recordJoin: vi.fn(async () => undefined),
  recordLeave: vi.fn(async () => undefined),
  recordStageChange: vi.fn(async () => undefined),
  setSessionLiveStatusDid: vi.fn(async () => undefined),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    // endLiveShow's stage cleanup (issue #549): clearStageForSpace's
    // `DELETE ... RETURNING` finds nothing to revoke in this fixture.
    $queryRaw: vi.fn(async () => []),
    stageInvite: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    // isAcceptedCoHost / isShowHost (issue #682): no co-hosts in this fixture.
    showHost: { findUnique: vi.fn(async () => null) },
  },
}));
vi.mock('@/lib/show-limits', () => ({
  // canRecord true by default; the plan gate has its own tests below.
  showLimitsFor: vi.fn(async () => ({ maxListeners: 100, maxShowMinutes: 75, canRecord: true })),
}));
vi.mock('@/lib/weekly-show-limit', () => ({
  weeklyShowUsage: mockWeeklyShowUsage,
  claimWeeklyShowSlot: mockClaimWeeklyShowSlot,
  claimCoHostWeeklySlot: mockClaimCoHostWeeklySlot,
  releaseWeeklyShowSlot: mockReleaseWeeklyShowSlot,
  releaseCoHostWeeklySlot: mockReleaseCoHostWeeklySlot,
  weeklyShowLimitMessage: (usage: { limit: number | null; resetsAt: string | null }) =>
    `You've aired ${usage.limit} shows this week, the most your plan allows.`,
}));

import { NextRequest } from 'next/server';
import { recordJoin, startShowSession, type OpenSession } from '@/lib/metrics';
import { showLimitsFor as mockShowLimitsFor } from '@/lib/show-limits';

const {
  mockGetCurrentUser,
  mockResolveSpaceForUser,
  mockSetSpaceLive,
  mockPublishLiveStatus,
  mockDeleteLiveStatus,
  mockToPublicSpace,
  mockSetAudienceSubscriptions,
  mockBroadcastRoomData,
  mockEnqueuePushEvent,
  mockResetHostFollows,
  mockResetShowFollows,
  mockStartRecording,
  mockFindActiveRecordingForSpace,
  mockCheckHostEligibility,
  mockCanUsePaidFeatures,
  mockGetOpenSession,
  mockGetLiveSession,
  mockGetSpaceById,
  mockDiscardShowSession,
  mockWeeklyShowUsage,
  mockClaimWeeklyShowSlot,
  mockGetRoomListenerIdentities,
  mockGetRoomSpeakerIdentities,
  mockClaimCoHostWeeklySlot,
  mockReleaseCoHostWeeklySlot,
  mockReleaseWeeklyShowSlot,
  mockMuteParticipant,
  mockMayHostAiring,
  mockIsShowHost,
  mockListAcceptedCoHosts,
  mockWithCoHosts,
} = vi.hoisted(() => ({
  mockGetCurrentUser: vi.fn(),
  mockResolveSpaceForUser: vi.fn(),
  mockSetSpaceLive: vi.fn(),
  mockPublishLiveStatus: vi.fn(),
  mockDeleteLiveStatus: vi.fn(),
  mockToPublicSpace: vi.fn(),
  mockSetAudienceSubscriptions: vi.fn(async () => 0),
  mockBroadcastRoomData: vi.fn(async () => true),
  mockEnqueuePushEvent: vi.fn(),
  mockResetHostFollows: vi.fn(async () => undefined),
  mockResetShowFollows: vi.fn(async () => undefined),
  mockStartRecording: vi.fn(async () => null),
  mockFindActiveRecordingForSpace: vi.fn(async () => null),
  mockCheckHostEligibility: vi.fn(),
  // Paid by default; the plan gate has its own tests below.
  mockCanUsePaidFeatures: vi.fn(async () => true),
  mockGetOpenSession: vi.fn(),
  mockGetLiveSession: vi.fn(),
  mockGetSpaceById: vi.fn(),
  mockDiscardShowSession: vi.fn(async (): Promise<boolean | undefined> => undefined),
  mockWeeklyShowUsage: vi.fn(),
  mockClaimWeeklyShowSlot: vi.fn(),
  mockGetRoomListenerIdentities: vi.fn(async () => [] as string[]),
  mockGetRoomSpeakerIdentities: vi.fn(async () => [] as string[]),
  mockClaimCoHostWeeklySlot: vi.fn(
    async (
      _did: string
    ): Promise<{
      charged: boolean;
      overLimit: boolean;
      slotId?: string;
      fresh?: boolean;
    }> => ({
      charged: true,
      overLimit: false,
    })
  ),
  mockReleaseCoHostWeeklySlot: vi.fn(async () => undefined),
  mockReleaseWeeklyShowSlot: vi.fn(async () => undefined),
  mockMuteParticipant: vi.fn(async () => true),
  // Default: only the owner may host. Co-host tests override per-test.
  mockMayHostAiring: vi.fn(
    async (_space: { hostId: string }, did: string): Promise<{
      allowed: boolean;
      slotId?: string;
      fresh?: boolean;
    }> => ({
      allowed: did === 'did:plc:host123',
    })
  ),
  mockIsShowHost: vi.fn(async (_space: { hostId: string }, did: string) =>
    did === 'did:plc:host123'
  ),
  mockListAcceptedCoHosts: vi.fn(async () => [] as Array<{ did: string }>),
  // Mirrors the real helper: return the space unchanged plus a coHosts array
  // (empty in this fixture — no co-hosts in the test DB).
  mockWithCoHosts: vi.fn(
    async (space: Record<string, unknown>): Promise<Record<string, unknown>> => ({
      ...space,
      coHosts: [],
    })
  ),
}));

vi.mock('@/lib/paid-features', () => ({
  canUsePaidFeatures: mockCanUsePaidFeatures,
  PAID_FEATURE_MESSAGES: {
    schedule: 'Scheduling a show is part of a paid plan.',
    audience: 'Choosing who can join is part of a paid plan.',
  },
  PLAN_REQUIRED: 'plan_required',
}));

vi.mock('@/lib/push-queue', () => ({
  enqueuePushEvent: mockEnqueuePushEvent,
}));

vi.mock('@/lib/host-follows', () => ({
  resetHostFollowNotifications: mockResetHostFollows,
}));

vi.mock('@/lib/show-follows', () => ({
  resetShowFollowNotifications: mockResetShowFollows,
}));

vi.mock('@/lib/livekit', () => ({
  roomNameForSpace: (id: string) => `space-${id}`,
  startRecording: mockStartRecording,
  stopRecording: vi.fn(async () => false),
  setAudienceSubscriptions: mockSetAudienceSubscriptions,
  broadcastRoomData: mockBroadcastRoomData,
  getRoomListenerIdentities: mockGetRoomListenerIdentities,
  getRoomSpeakerIdentities: mockGetRoomSpeakerIdentities,
  muteParticipant: mockMuteParticipant,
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
  clearLiveIfNoOpenSession: vi.fn(async () => true),
  toPublicSpace: mockToPublicSpace,
  getSpaceById: mockGetSpaceById,
}));

vi.mock('@/lib/atproto', () => ({
  publishLiveStatus: mockPublishLiveStatus,
  deleteLiveStatus: mockDeleteLiveStatus,
}));

// The co-host predicate is driven per-test so the route's co-host branches can
// be exercised in isolation from the real (DB-backed) mayHostAiring logic,
// which is covered by tests/lib/stage.test.ts.
vi.mock('@/lib/cohosts', () => ({
  mayHostAiring: mockMayHostAiring,
  isShowHost: mockIsShowHost,
  listAcceptedCoHosts: mockListAcceptedCoHosts,
  withCoHosts: mockWithCoHosts,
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

beforeEach(() => {
  // resetAllMocks clears both call history AND queued implementations so
  // leftover mockResolvedValueOnce values from earlier tests do not leak.
  vi.resetAllMocks();
  mockToPublicSpace.mockImplementation((space: Record<string, unknown>) => ({
    id: space.id,
    isLive: space.isLive,
    title: space.title,
  }));
  mockFindActiveRecordingForSpace.mockResolvedValue(null);
  mockStartRecording.mockResolvedValue(null);
  mockCheckHostEligibility.mockResolvedValue({ eligible: true, followers: 500, follows: 500 });
  mockCanUsePaidFeatures.mockResolvedValue(true);
  mockGetOpenSession.mockResolvedValue(null);
  mockGetLiveSession.mockResolvedValue(null);
  mockGetSpaceById.mockResolvedValue(null);
  mockDiscardShowSession.mockResolvedValue(undefined);
  mockWeeklyShowUsage.mockResolvedValue({ limit: null, used: 0, resetsAt: null });
  mockClaimWeeklyShowSlot.mockResolvedValue({ claimed: true, id: 'air-1' });
  // Co-host (issue #682 audit): only the owner may host by default; co-host
  // tests override mayHostAiring per-test. The co-host slot claim/release and
  // in-room mute default to the happy path so owner-driven tests are unaffected.
  mockMayHostAiring.mockImplementation(async (_space, did) => ({
    allowed: did === 'did:plc:host123',
  }));
  mockIsShowHost.mockImplementation(async (_space, did) => did === 'did:plc:host123');
  mockListAcceptedCoHosts.mockResolvedValue([]);
  mockClaimCoHostWeeklySlot.mockResolvedValue({ charged: true, overLimit: false });
  mockReleaseCoHostWeeklySlot.mockResolvedValue(undefined);
  mockReleaseWeeklyShowSlot.mockResolvedValue(undefined);
  mockMuteParticipant.mockResolvedValue(true);
  // weekly-claim refusal, and the pre-existing atproto-failure refusal)
  // resolves instead of throwing when a test hasn't queued its own
  // mockResolvedValueOnce for that call.
  mockSetSpaceLive.mockImplementation(async (id: string, isLive: boolean) =>
    makeSpace({ id, isLive })
  );
});

function makeRequest(body: unknown) {
  return new NextRequest('http://localhost/api/spaces/sp1/live', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/spaces/[id]/live', () => {
  it('requires authentication', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(null);
    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(401);
    expect(mockPublishLiveStatus).not.toHaveBeenCalled();
  });

  it('rejects a non-host with 404, not 403 (issue #778)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:listener',
      handle: 'bob.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace(),
      isHost: false,
    });
    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    // 404, not 403: a non-host must not be able to confirm the show exists
    // (issue #778).
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe('not_found');
    expect(mockPublishLiveStatus).not.toHaveBeenCalled();
  });

  it('returns 400 for invalid action', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace(),
      isHost: true,
    });
    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'pause' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(400);
    expect(mockPublishLiveStatus).not.toHaveBeenCalled();
  });

  it('returns 404 when space not found', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce(null);
    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'missing' }),
    });
    expect(res.status).toBe(404);
  });

  it('start: flips isLive and publishes record', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockSetSpaceLive.mockResolvedValueOnce(makeSpace({ isLive: true }));
    mockPublishLiveStatus.mockResolvedValueOnce({
      ok: true,
      uri: 'at://did:plc:host123/app.bsky.actor.status/self',
      record: { status: 'live' },
    });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.uri).toBe(
      'at://did:plc:host123/app.bsky.actor.status/self'
    );
    expect(mockClaimWeeklyShowSlot).toHaveBeenCalledWith('did:plc:host123', 'sp1');
    expect(mockSetSpaceLive).toHaveBeenCalledWith('sp1', true);
    expect(mockPublishLiveStatus).toHaveBeenCalledTimes(1);
    expect(mockPublishLiveStatus.mock.calls[0][0].spaceUrl).toBe(
      'https://rabble.invalid/show/sp1'
    );
    // Going on air lets the audience hear the stage and tells the room.
    expect(mockSetAudienceSubscriptions).toHaveBeenCalledWith('space-sp1', true);
    expect(mockBroadcastRoomData).toHaveBeenCalledWith(
      'space-sp1',
      expect.objectContaining({
        type: 'on_air_changed',
        spaceId: 'sp1',
        onAir: true,
        maxShowMinutes: 75,
        endsAt: expect.any(String),
      })
    );
    // The go-live no longer fans out inline: it enqueues one on-air event and
    // returns (issue #972). Which fan-outs actually run (reminders always;
    // host/show followers only when the audience admits them) is decided by the
    // queue consumer, not here.
    expect(mockEnqueuePushEvent).toHaveBeenCalledWith('on_air', 'sp1', {
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
      displayName: null,
    });
    // A public show re-arms the in-app due-poll by clearing the followers'
    // notified flag (the queue consumer only marks it forward, never back).
    expect(mockResetHostFollows).toHaveBeenCalledWith('did:plc:host123');
    expect(mockResetShowFollows).toHaveBeenCalledWith('sp1');
  });

  it("start: publishes the live status in the host's own stored locale (issue #500)", async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
      locale: 'ja',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockSetSpaceLive.mockResolvedValueOnce(makeSpace({ isLive: true }));
    mockPublishLiveStatus.mockResolvedValueOnce({ ok: true, uri: 'at://x', record: {} });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    await POST(makeRequest({ action: 'start' }), { params: Promise.resolve({ id: 'sp1' }) });
    expect(mockPublishLiveStatus.mock.calls[0][0].locale).toBe('ja');
  });

  it('start: backfills recordJoin for listeners already in the room from the pre-show hold (issue #480 security audit)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockSetSpaceLive.mockResolvedValueOnce(makeSpace({ isLive: true }));
    mockPublishLiveStatus.mockResolvedValueOnce({ ok: true, uri: 'at://x', record: {} });
    mockGetRoomListenerIdentities.mockResolvedValueOnce(['did:plc:early1', 'anon:early2']);

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    expect(mockGetRoomListenerIdentities).toHaveBeenCalledWith('space-sp1');
    expect(recordJoin).toHaveBeenCalledWith({ spaceId: 'sp1', identity: 'did:plc:early1', role: 'listener' });
    expect(recordJoin).toHaveBeenCalledWith({ spaceId: 'sp1', identity: 'anon:early2', role: 'listener' });
  });

  it('start: backfills recordJoin for stage speakers already in the room from the pre-show hold (issue #539)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockSetSpaceLive.mockResolvedValueOnce(makeSpace({ isLive: true }));
    mockPublishLiveStatus.mockResolvedValueOnce({ ok: true, uri: 'at://x', record: {} });
    mockGetRoomListenerIdentities.mockResolvedValueOnce(['anon:early2']);
    mockGetRoomSpeakerIdentities.mockResolvedValueOnce(['did:plc:cohost1']);

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    expect(mockGetRoomSpeakerIdentities).toHaveBeenCalledWith('space-sp1');
    expect(recordJoin).toHaveBeenCalledWith({ spaceId: 'sp1', identity: 'did:plc:cohost1', role: 'speaker' });
  });

  it('start: backfills recordJoin with role host for the host themself already in the room (issue #539)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockSetSpaceLive.mockResolvedValueOnce(makeSpace({ isLive: true }));
    mockPublishLiveStatus.mockResolvedValueOnce({ ok: true, uri: 'at://x', record: {} });
    mockGetRoomSpeakerIdentities.mockResolvedValueOnce(['did:plc:host123', 'did:plc:cohost1']);

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    expect(recordJoin).toHaveBeenCalledWith({ spaceId: 'sp1', identity: 'did:plc:host123', role: 'host' });
    expect(recordJoin).toHaveBeenCalledWith({ spaceId: 'sp1', identity: 'did:plc:cohost1', role: 'speaker' });
  });

  it('start: on-air broadcast carries the fresh endsAt so staying listeners refresh their countdown (issue #503)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockSetSpaceLive.mockResolvedValueOnce(makeSpace({ isLive: true }));
    mockPublishLiveStatus.mockResolvedValueOnce({
      ok: true,
      uri: 'at://did:plc:host123/app.bsky.actor.status/self',
      record: { status: 'live' },
    });
    vi.mocked(startShowSession).mockResolvedValueOnce({
      session: { startedAt: new Date('2026-01-01T00:00:00.000Z') } as never,
      created: true,
    });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    expect(mockBroadcastRoomData).toHaveBeenCalledWith(
      'space-sp1',
      expect.objectContaining({
        onAir: true,
        endsAt: '2026-01-01T01:15:00.000Z',
        maxShowMinutes: 75,
      })
    );
  });

  it('start: refuses with 403 host_ineligible when the host no longer qualifies (issue #475)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockCheckHostEligibility.mockResolvedValueOnce({ eligible: false, followers: 42, follows: 18 });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe('host_ineligible');
    expect(body.followers).toBe(42);
    expect(body.follows).toBe(18);
    expect(mockSetSpaceLive).not.toHaveBeenCalled();
    expect(mockPublishLiveStatus).not.toHaveBeenCalled();
  });

  it('start: refuses with 403 weekly_show_limit at the weekly show cap (issue #479)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockClaimWeeklyShowSlot.mockResolvedValueOnce({ claimed: false });
    mockWeeklyShowUsage.mockResolvedValueOnce({
      limit: 3,
      used: 3,
      resetsAt: '2026-12-05T00:00:00.000Z',
    });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe('weekly_show_limit');
    expect(body.limit).toBe(3);
    expect(body.used).toBe(3);
    expect(body.resetsAt).toBe('2026-12-05T00:00:00.000Z');
    expect(mockSetSpaceLive).not.toHaveBeenCalled();
    expect(mockPublishLiveStatus).not.toHaveBeenCalled();
  });

  // --- Co-host go-live (issue #682 audit) ---------------------------------

  it('start: an out-of-allowance co-host is refused with weekly_show_limit before the show goes live (issue #682 audit)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:cohost',
      handle: 'co.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }), // hostId is did:plc:host123
      isHost: true,
    });
    // The co-host is accepted, so mayHostAiring lets them through the gate…
    mockMayHostAiring.mockResolvedValueOnce({ allowed: true });
    // …but they are out of their weekly allowance when the route claims
    // their slot before the show goes live.
    mockClaimCoHostWeeklySlot.mockResolvedValueOnce({ charged: false, overLimit: true });
    mockWeeklyShowUsage.mockResolvedValueOnce({
      limit: 3,
      used: 3,
      resetsAt: '2026-12-05T00:00:00.000Z',
    });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe('weekly_show_limit');
    expect(body.limit).toBe(3);
    expect(body.used).toBe(3);
    // The show must not go live and the co-host must not be charged.
    expect(mockSetSpaceLive).not.toHaveBeenCalled();
    expect(mockPublishLiveStatus).not.toHaveBeenCalled();
    expect(mockClaimCoHostWeeklySlot).toHaveBeenCalled();
    expect(mockReleaseCoHostWeeklySlot).not.toHaveBeenCalled();
  });

  it('start: a refused co-host releases the owner slot and discards the session it opened (issue #682 audit)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:cohost',
      handle: 'co.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    // The co-host is accepted (passes the gate) but is out of allowance.
    mockMayHostAiring.mockResolvedValueOnce({ allowed: true });
    mockClaimCoHostWeeklySlot.mockResolvedValueOnce({ charged: false, overLimit: true });
    mockWeeklyShowUsage.mockResolvedValueOnce({
      limit: 3,
      used: 3,
      resetsAt: '2026-12-05T00:00:00.000Z',
    });
    // The owner's slot was claimed upfront (no open session hint), and this
    // request opened a fresh session that must be torn down on refusal.
    (
      startShowSession as unknown as {
        mockResolvedValueOnce: (v: unknown) => void;
      }
    ).mockResolvedValueOnce({
      session: { id: 'sess-refused', startedAt: new Date() },
      created: true,
    });
    // The discard succeeds, so the owner's slot is released too.
    mockDiscardShowSession.mockResolvedValueOnce(true);

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe('weekly_show_limit');
    // The show must not go live.
    expect(mockSetSpaceLive).not.toHaveBeenCalled();
    expect(mockPublishLiveStatus).not.toHaveBeenCalled();
    // The opened session is discarded and the owner's slot released, so a
    // refused co-host neither orphans a session nor charges the owner.
    expect(mockDiscardShowSession).toHaveBeenCalledWith('sess-refused');
    expect(mockReleaseWeeklyShowSlot).toHaveBeenCalledWith('air-1');
  });

  it('start: an in-allowance co-host goes live and their slot is claimed (issue #682 audit)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:cohost',
      handle: 'co.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockMayHostAiring.mockResolvedValueOnce({ allowed: true });
    mockClaimCoHostWeeklySlot.mockResolvedValueOnce({ charged: true, overLimit: false });
    mockSetSpaceLive.mockResolvedValueOnce(makeSpace({ isLive: true }));
    mockPublishLiveStatus.mockResolvedValueOnce({ ok: true, uri: 'at://x', record: {} });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    // The acting co-host's own slot is claimed before the show goes live.
    expect(mockClaimCoHostWeeklySlot).toHaveBeenCalledWith(
      'did:plc:cohost',
      'sp1',
      expect.any(Date)
    );
    expect(mockReleaseCoHostWeeklySlot).not.toHaveBeenCalled();
  });

  it('start: releases the co-host slot when the atproto publish fails (issue #682 audit)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:cohost',
      handle: 'co.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockMayHostAiring.mockResolvedValueOnce({ allowed: true });
    // The claim inserted a fresh ShowAiring row; the release must target that
    // exact row by id, not a (host, space, time) range (issue #682 re-audit).
    mockClaimCoHostWeeklySlot.mockResolvedValueOnce({
      charged: true,
      overLimit: false,
      slotId: 'co-air-1',
      fresh: true,
    });
    mockSetSpaceLive
      .mockResolvedValueOnce(makeSpace({ isLive: true }))
      .mockResolvedValueOnce(makeSpace({ isLive: false }));
    mockPublishLiveStatus.mockResolvedValueOnce({ ok: false, error: 'PDS unavailable' });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe('atproto_failed');
    // The slot claimed before setSpaceLive is released again on the failed
    // start — by the exact row id this claim inserted, not a time range.
    expect(mockReleaseCoHostWeeklySlot).toHaveBeenCalledWith('co-air-1');
  });

  it('start: releases the owner slot when the atproto publish fails (issue #682 audit)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:cohost',
      handle: 'co.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockMayHostAiring.mockResolvedValueOnce({ allowed: true });
    mockClaimCoHostWeeklySlot.mockResolvedValueOnce({ charged: true, overLimit: false });
    // The owner's slot is claimed upfront (no open session hint).
    mockClaimWeeklyShowSlot.mockResolvedValueOnce({ claimed: true, id: 'air-owner' });
    mockSetSpaceLive
      .mockResolvedValueOnce(makeSpace({ isLive: true }))
      .mockResolvedValueOnce(makeSpace({ isLive: false }));
    mockPublishLiveStatus.mockResolvedValueOnce({ ok: false, error: 'PDS unavailable' });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe('atproto_failed');
    // The show never aired, so the owner's slot is refunded too — a co-host
    // must not be able to drain the owner's allowance by failing the publish.
    expect(mockReleaseWeeklyShowSlot).toHaveBeenCalledWith('air-owner');
  });

  it('start: releases the co-host slot when a 500 fails the start before the show airs (issue #777)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:cohost',
      handle: 'co.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockMayHostAiring.mockResolvedValueOnce({ allowed: true });
    // The co-host's slot is claimed (freshly, by this request) before the show
    // goes live…
    mockClaimCoHostWeeklySlot.mockResolvedValueOnce({
      charged: true,
      overLimit: false,
      slotId: 'co-air-777',
      fresh: true,
    });
    // This request creates the session the owner's charge is for; the 500 must
    // tear it down, and the discard confirming it is gone is what lets the
    // owner's slot be refunded (issue #777: release only once the paid-for
    // session is confirmed gone).
    vi.mocked(startShowSession).mockResolvedValueOnce({
      session: {
        id: 'sess-777-cohost',
        spaceId: 'sp1',
        hostDid: 'did:plc:cohost',
        startedAt: new Date(),
        claimed: true,
        tags: [] as string[],
      } as OpenSession,
      created: true,
    });
    mockDiscardShowSession.mockResolvedValueOnce(true);
    // …and a DB error on the isLive write fails the start with a 500 before
    // the show can air (the publish is never reached).
    mockSetSpaceLive.mockRejectedValueOnce(new Error('D1 transient failure'));

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe('live_failed');
    // The show demonstrably never aired, so neither slot may be left charged
    // for it: the co-host's…
    expect(mockReleaseCoHostWeeklySlot).toHaveBeenCalledWith('co-air-777');
    // …and the owner's, claimed up front for the same never-aired show
    // (issue #777 leaks both slots on the same 500).
    expect(mockReleaseWeeklyShowSlot).toHaveBeenCalledWith('air-1');
  });

  it('start: keeps the co-host slot when a 500 fails an already-airing show (issue #777)', async () => {
    // The show is already on air (a claimed live session exists), so a co-host
    // pressing start is charged for an airing that is demonstrably live.
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:cohost',
      handle: 'co.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: true }),
      isHost: true,
    });
    // The co-host is freshly charged for this airing…
    mockMayHostAiring.mockResolvedValueOnce({
      allowed: true,
      fresh: true,
      slotId: 'co-live-777',
    });
    // …and the show is demonstrably airing (a claimed live session exists).
    mockGetLiveSession.mockResolvedValueOnce({
      id: 'sess-live',
      claimed: true,
      startedAt: new Date(),
    });
    // A DB error in the fast path (after the liveness check) 500s the request.
    vi.mocked(mockShowLimitsFor).mockRejectedValueOnce(
      new Error('D1 transient failure')
    );

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe('live_failed');
    // The show IS airing (a claimed live session was confirmed), so the
    // co-host's charge must stand — a 500 here must NOT refund it.
    expect(mockReleaseCoHostWeeklySlot).not.toHaveBeenCalled();
  });

  it('start: a 500 before the show airs discards the session so a retry cannot air for free (issue #777)', async () => {
    // A plain start by the owner: no session is open yet, so the owner's slot
    // is claimed up front and a fresh session is created.
    mockGetCurrentUser.mockResolvedValue({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValue({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    // Model a real session: it exists once the start creates it and stops
    // existing once discarded. This is what makes the retry meaningful — a
    // discarded session cannot be ridden along on for free.
    const openSession = {
      id: 'sess-777',
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      startedAt: new Date(),
      claimed: true,
      tags: [] as string[],
    } as OpenSession;
    let sessionExists = false;
    mockGetOpenSession.mockImplementation(async () =>
      sessionExists ? openSession : null
    );
    vi.mocked(startShowSession).mockImplementation(async () => {
      if (sessionExists) return { session: openSession, created: false };
      sessionExists = true;
      return { session: openSession, created: true };
    });
    mockDiscardShowSession.mockImplementation(async () => {
      sessionExists = false;
      return true;
    });
    mockClaimWeeklyShowSlot.mockResolvedValue({ claimed: true, id: 'air-777' });
    mockPublishLiveStatus.mockResolvedValue({
      ok: true,
      uri: 'at://did:plc:host123/app.bsky.actor.status/self',
      record: { status: 'live' },
    });
    // The first start 500s on the isLive write; the retry's write succeeds.
    mockSetSpaceLive
      .mockRejectedValueOnce(new Error('D1 transient failure'))
      .mockResolvedValue(makeSpace({ isLive: true }));

    const { POST } = await import('@/app/api/spaces/[id]/live/route');

    // First attempt: the 500 must tear the freshly-created session down and,
    // because the discard confirms it is gone, refund the owner's slot.
    const first = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(first.status).toBe(500);
    expect(mockDiscardShowSession).toHaveBeenCalledWith('sess-777');
    expect(mockReleaseWeeklyShowSlot).toHaveBeenCalledWith('air-777');

    // Retry: the discarded session is gone, so the retry must claim a fresh
    // slot of its own rather than ride along on the abandoned session for free.
    const retry = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(retry.status).toBe(200);
    expect(mockClaimWeeklyShowSlot).toHaveBeenCalledTimes(2);
  });

  it('start: releases the owner slot claimed in the re-confirm branch when the publish fails (issue #682 audit)', async () => {
    // The upfront hint says a session is open, so no slot is claimed up front;
    // but by the time the re-confirm runs that session is gone, so a fresh
    // owner slot is claimed in the re-confirm branch (the third claim site).
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    // First getOpenSession (the upfront hint) sees an open session; the
    // re-confirm's getOpenSession finds nothing left.
    mockGetOpenSession
      .mockResolvedValueOnce({ id: 'hint', startedAt: new Date(), claimed: true })
      .mockResolvedValueOnce(null);
    // startShowSession first "reuses" the (now-gone) session, then starts a
    // fresh one in the re-confirm branch.
    vi.mocked(startShowSession)
      .mockResolvedValueOnce({
        session: { id: 'sess-1', startedAt: new Date() } as never,
        created: false,
      })
      .mockResolvedValueOnce({
        session: { id: 'sess-2', startedAt: new Date() } as never,
        created: true,
      });
    // The fallback opened sess-2 while isLive is still true (nothing cleared
    // it), so the issue #820 re-check sees a live session and proceeds to the
    // publish, which is where this test's failure is modelled.
    mockGetLiveSession.mockResolvedValueOnce({
      id: 'sess-2',
      startedAt: new Date(),
      claimed: true,
    });
    mockClaimWeeklyShowSlot.mockResolvedValueOnce({ claimed: true, id: 'air-reconfirm' });
    mockPublishLiveStatus.mockResolvedValueOnce({ ok: false, error: 'PDS unavailable' });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe('atproto_failed');
    // The slot claimed in the re-confirm branch must be refunded when the
    // publish fails, not orphaned (issue #682 audit, third claim site).
    expect(mockReleaseWeeklyShowSlot).toHaveBeenCalledWith('air-reconfirm');
  });

  it('start: releases the upfront owner slot when it reuses a session it did not create (issue #682 re-audit)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    // No open session at the upfront hint, so the owner slot is claimed up
    // front…
    mockGetOpenSession
      .mockResolvedValueOnce(null)
      // …but a concurrent "start" opened a session before this request's
      // startShowSession ran, so it reuses that one (created: false) rather
      // than opening its own.
      .mockResolvedValueOnce({ id: 'sess-race', startedAt: new Date(), claimed: true });
    mockClaimWeeklyShowSlot.mockResolvedValueOnce({ claimed: true, id: 'air-upfront' });
    vi.mocked(startShowSession).mockResolvedValueOnce({
      session: { id: 'sess-race', startedAt: new Date() } as never,
      created: false,
    });
    mockSetSpaceLive.mockResolvedValueOnce(makeSpace({ isLive: true }));
    mockPublishLiveStatus.mockResolvedValueOnce({ ok: true, uri: 'at://x', record: {} });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    // Reusing a session we did not create makes our upfront claim redundant,
    // so it is released and the owner is charged only once.
    expect(mockReleaseWeeklyShowSlot).toHaveBeenCalledWith('air-upfront');
  });

  it('start: releases the co-host slot when the owner is out of allowance on an unclaimed open session (issue #775)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:cohost',
      handle: 'co.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockMayHostAiring.mockResolvedValueOnce({ allowed: true });
    // An unclaimed orphan session is open (the orphan a failed claim
    // rollback left behind, issue #555): both the upfront hint and the
    // later re-confirm see it, and startShowSession reuses it.
    const orphan = { id: 'orphan-1', startedAt: new Date(), claimed: false };
    mockGetOpenSession.mockResolvedValue(orphan);
    (
      startShowSession as unknown as {
        mockResolvedValueOnce: (v: unknown) => void;
      }
    ).mockResolvedValueOnce({ session: orphan, created: false });
    // The co-host is charged for the airing…
    mockClaimCoHostWeeklySlot.mockResolvedValueOnce({
      charged: true,
      overLimit: false,
      slotId: 'co-air-775',
      fresh: true,
    });
    // …and the owner is out of weekly allowance, so the owner's claim is
    // refused and the start is refused with weekly_show_limit.
    mockClaimWeeklyShowSlot.mockResolvedValueOnce({ claimed: false });
    mockWeeklyShowUsage.mockResolvedValueOnce({
      limit: 3,
      used: 3,
      resetsAt: '2026-12-05T00:00:00.000Z',
    });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe('weekly_show_limit');
    // The show never aired, so the co-host's slot must be refunded too.
    expect(mockReleaseCoHostWeeklySlot).toHaveBeenCalledWith('co-air-775');
  });

  it('start: releases the co-host slot when the owner is out of allowance and nothing is open (issue #775)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:cohost',
      handle: 'co.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockMayHostAiring.mockResolvedValueOnce({ allowed: true });
    // The upfront hint sees an open (claimed) session, so no slot is claimed
    // up front — but by the post-setSpaceLive re-check nothing is open at all
    // (a concurrent "end" closed it), so a fresh owner claim is attempted.
    mockGetOpenSession
      .mockResolvedValueOnce({ id: 'sess-gone', startedAt: new Date(), claimed: true })
      .mockResolvedValueOnce(null);
    vi.mocked(startShowSession).mockResolvedValueOnce({
      session: { id: 'sess-gone', startedAt: new Date(), claimed: true } as never,
      created: false,
    });
    // The co-host is charged for the airing…
    mockClaimCoHostWeeklySlot.mockResolvedValueOnce({
      charged: true,
      overLimit: false,
      slotId: 'co-air-775b',
      fresh: true,
    });
    // …but the owner is out of allowance, so the owner's claim is refused.
    mockClaimWeeklyShowSlot.mockResolvedValueOnce({ claimed: false });
    mockWeeklyShowUsage.mockResolvedValueOnce({
      limit: 3,
      used: 3,
      resetsAt: '2026-12-05T00:00:00.000Z',
    });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe('weekly_show_limit');
    // The show never aired, so the co-host's slot must be refunded too.
    expect(mockReleaseCoHostWeeklySlot).toHaveBeenCalledWith('co-air-775b');
  });

  it('start: releases the co-host slot mayHostAiring charged when the host is ineligible (issue #775)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:cohost',
      handle: 'co.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    // mayHostAiring charged this co-host for an open session (issue #775):
    // the route must refund that slot if the start is then refused.
    mockMayHostAiring.mockResolvedValueOnce({
      allowed: true,
      slotId: 'co-air-elig',
      fresh: true,
    });
    // The co-host then fails the host-eligibility re-check, so the start is
    // refused before the show can air.
    mockCheckHostEligibility.mockResolvedValueOnce({
      eligible: false,
      followers: 3,
      follows: 2,
    });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe('host_ineligible');
    // The show never aired, so the slot mayHostAiring charged must be refunded.
    expect(mockReleaseCoHostWeeklySlot).toHaveBeenCalledWith('co-air-elig');
  });

  it('start: releases the co-host slot when the owner is out of allowance on the upfront claim (issue #775)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:cohost',
      handle: 'co.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    // mayHostAiring charged this co-host for an open session (issue #775).
    mockMayHostAiring.mockResolvedValueOnce({
      allowed: true,
      slotId: 'co-air-upfront',
      fresh: true,
    });
    // No open session at the upfront hint, so the owner's slot is claimed up
    // front — and the owner is out of allowance, so the claim is refused and
    // the show never airs. The co-host's slot must be refunded with it.
    mockClaimWeeklyShowSlot.mockResolvedValueOnce({ claimed: false });
    mockWeeklyShowUsage.mockResolvedValueOnce({
      limit: 3,
      used: 3,
      resetsAt: '2026-12-05T00:00:00.000Z',
    });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe('weekly_show_limit');
    // The show never aired, so the co-host's slot must be refunded too.
    expect(mockReleaseCoHostWeeklySlot).toHaveBeenCalledWith('co-air-upfront');
  });

  it('start: does NOT release a co-host slot that was only re-joined, not charged by this request (issue #775 follow-up)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:cohost',
      handle: 'co.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    // The co-host's charge is an IDEMPOTENT RE-JOIN: the ShowAiring row
    // pre-existed, charged by an earlier request, so mayHostAiring reports
    // fresh: false. This request did not create the charge, so it must not
    // release it (that would refund a charge that must stand).
    mockMayHostAiring.mockResolvedValueOnce({
      allowed: true,
      slotId: 'co-air-rejoin',
      fresh: false,
    });
    // No open session, so the owner's slot is claimed up front — and the
    // owner is out of allowance, so the start is refused.
    mockClaimWeeklyShowSlot.mockResolvedValueOnce({ claimed: false });
    mockWeeklyShowUsage.mockResolvedValueOnce({
      limit: 3,
      used: 3,
      resetsAt: '2026-12-05T00:00:00.000Z',
    });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe('weekly_show_limit');
    // The charge pre-existed (a re-join, not this request's own insert), so
    // this request must NOT release it: releasing would refund a charge that
    // belongs to the request that created it, letting a co-host defeat their
    // weekly cap (issue #775 follow-up).
    expect(mockReleaseCoHostWeeklySlot).not.toHaveBeenCalled();
  });

  it('start: releases the co-host slot when a co-host lands on an unclaimed open session and the owner is out of allowance (issue #775)', async () => {
    // A co-host (not the owner) presses On air on a space whose only open
    // session is an unclaimed orphan a failed claim rollback left behind.
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:cohost',
      handle: 'co.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: false,
    });
    // mayHostAiring charged the co-host for the open (unclaimed) session.
    mockMayHostAiring.mockResolvedValueOnce({
      allowed: true,
      slotId: 'co-orphan',
      fresh: true,
    });
    const orphan = { id: 'orphan-1', startedAt: new Date(), claimed: false };
    mockGetOpenSession.mockResolvedValueOnce(orphan);
    vi.mocked(startShowSession).mockResolvedValueOnce({
      session: orphan as never,
      created: false,
    });
    // The co-host's re-claim re-derives the same slot mayHostAiring charged.
    mockClaimCoHostWeeklySlot.mockResolvedValueOnce({
      charged: true,
      overLimit: false,
      slotId: 'co-orphan',
    });
    // The owner is out of allowance, so the claim for this start is refused.
    mockClaimWeeklyShowSlot.mockResolvedValueOnce({ claimed: false });
    mockWeeklyShowUsage.mockResolvedValueOnce({
      limit: 3,
      used: 3,
      resetsAt: '2026-12-05T00:00:00.000Z',
    });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe('weekly_show_limit');
    // The show never aired, so the co-host's slot must be refunded.
    expect(mockReleaseCoHostWeeklySlot).toHaveBeenCalledWith('co-orphan');
  });

  it('start: charges in-room co-hosts and mutes the ones out of allowance (issue #682 audit)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockSetSpaceLive.mockResolvedValueOnce(makeSpace({ isLive: true }));
    mockPublishLiveStatus.mockResolvedValueOnce({ ok: true, uri: 'at://x', record: {} });
    // Two accepted co-hosts are already on the stage in the room.
    mockGetRoomSpeakerIdentities.mockResolvedValueOnce([
      'did:plc:cohost1',
      'did:plc:cohost2',
    ]);
    mockListAcceptedCoHosts.mockResolvedValueOnce([
      { did: 'did:plc:cohost1' },
      { did: 'did:plc:cohost2' },
    ]);
    // cohost1 is in allowance; cohost2 is over it.
    mockClaimCoHostWeeklySlot.mockImplementation(async (did: string) =>
      did === 'did:plc:cohost1'
        ? { charged: true, overLimit: false }
        : { charged: false, overLimit: true }
    );

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    // Both in-room co-hosts are charged for the airing…
    expect(mockClaimCoHostWeeklySlot).toHaveBeenCalledWith(
      'did:plc:cohost1',
      'sp1',
      expect.any(Date)
    );
    expect(mockClaimCoHostWeeklySlot).toHaveBeenCalledWith(
      'did:plc:cohost2',
      'sp1',
      expect.any(Date)
    );
    // …and the one out of allowance is muted, the other is left alone.
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:cohost2', true);
    expect(mockMuteParticipant).not.toHaveBeenCalledWith(
      'space-sp1',
      'did:plc:cohost1',
      true
    );
  });

  it('start: refuses with 500 and never marks the show live when the weekly-slot claim fails (issue #533)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    // claimWeeklyShowSlot (issue #531) is the one write that counts a fresh
    // show against the weekly allowance; a failure there must refuse the
    // start before isLive is ever touched, not let it air uncounted.
    mockClaimWeeklyShowSlot.mockRejectedValueOnce(new Error('D1 transient failure'));

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(mockSetSpaceLive).not.toHaveBeenCalled();
    expect(mockPublishLiveStatus).not.toHaveBeenCalled();
  });

  it('start: refuses with 403 weekly_show_limit and deletes the session it opened, without ever writing isLive, when a concurrent "end" raced the open-session hint (issue #541)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    // The hint says a session is still open (so the upfront claim is
    // skipped), but startShowSession's own write finds none and creates a
    // fresh one — the race this issue closes. The claim attempted after
    // that creation fails: the host is at their limit.
    mockGetOpenSession.mockResolvedValueOnce({ id: 'stale', startedAt: new Date() });
    vi.mocked(startShowSession).mockResolvedValueOnce({
      session: { id: 'sess-fresh', startedAt: new Date('2026-12-04T00:00:00Z') } as never,
      created: true,
    });
    mockClaimWeeklyShowSlot.mockResolvedValueOnce({ claimed: false });
    mockWeeklyShowUsage.mockResolvedValueOnce({
      limit: 1,
      used: 1,
      resetsAt: '2026-12-05T00:00:00.000Z',
    });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe('weekly_show_limit');
    expect(mockClaimWeeklyShowSlot).toHaveBeenCalledTimes(1);
    expect(mockDiscardShowSession).toHaveBeenCalledWith('sess-fresh');
    expect(mockPublishLiveStatus).not.toHaveBeenCalled();
  });

  // The #541 audit's blocking finding: the refused start used to set isLive
  // before opening its session and clear it again on the refusal. A second,
  // concurrent "start" whose own claim had won marks the Space live for the
  // show it is airing, and this clear landing after that write left isLive
  // false over an open, audible session — out of reach of the duration-cap
  // and listen-limit sweeps, both gated on isLive. A refused start now owns
  // no write to that flag at all, so whatever the other request decided
  // stands.
  it('start: a start refused by the weekly cap writes no live flag in either direction, so a concurrent start that won its claim keeps the Space on air (issue #541 audit)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    // The other start in flight: it claimed the last slot and its session is
    // the one now airing.
    mockGetOpenSession
      .mockResolvedValueOnce({ id: 'stale', startedAt: new Date() })
      .mockResolvedValueOnce({ id: 'sess-winner', startedAt: new Date() });
    vi.mocked(startShowSession).mockResolvedValueOnce({
      session: { id: 'sess-fresh', startedAt: new Date('2026-12-04T00:00:00Z') } as never,
      created: true,
    });
    mockClaimWeeklyShowSlot.mockResolvedValueOnce({ claimed: false });
    mockWeeklyShowUsage.mockResolvedValueOnce({
      limit: 1,
      used: 1,
      resetsAt: '2026-12-05T00:00:00.000Z',
    });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: 'weekly_show_limit' });
    expect(mockDiscardShowSession).toHaveBeenCalledWith('sess-fresh');
    expect(mockSetSpaceLive).not.toHaveBeenCalledWith('sp1', true);
    expect(mockSetSpaceLive).not.toHaveBeenCalledWith('sp1', false);
    expect(mockSetSpaceLive).not.toHaveBeenCalled();
  });

  it('start: deletes the session it opened when the weekly-slot claim itself fails, rather than leaving it open and uncounted (issue #541)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockGetOpenSession.mockResolvedValueOnce({ id: 'stale', startedAt: new Date() });
    vi.mocked(startShowSession).mockResolvedValueOnce({
      session: { id: 'sess-fresh', startedAt: new Date('2026-12-04T00:00:00Z') } as never,
      created: true,
    });
    mockClaimWeeklyShowSlot.mockRejectedValueOnce(new Error('D1 transient failure'));

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ ok: false, error: 'live_failed' });
    expect(mockDiscardShowSession).toHaveBeenCalledWith('sess-fresh');
    expect(mockSetSpaceLive).not.toHaveBeenCalled();
    expect(mockPublishLiveStatus).not.toHaveBeenCalled();
  });

  it('start: re-going live in a session that is still open never checks the weekly cap', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    // Two `getOpenSession` reads see the same still-open, claimed session
    // (issue #555: an unclaimed one is never reused): the upfront hint and
    // the issue #541 follow-up's own re-check right after
    // `setSpaceLive(true)`. The issue #560/#576 re-checks right before and
    // right after the audience is opened go through `getLiveSession`
    // instead, confirming the same session is still the one actually open
    // both times. Well within the 75-minute cap (mocked above), so issue
    // #557's own reuse check (a session already past its cap) never fires
    // here.
    const sess1StartedAt = new Date(Date.now() - 5 * 60_000);
    mockGetOpenSession
      .mockResolvedValueOnce({ id: 'sess1', startedAt: sess1StartedAt, claimed: true })
      .mockResolvedValueOnce({ id: 'sess1', startedAt: sess1StartedAt, claimed: true });
    mockGetLiveSession
      .mockResolvedValueOnce({ id: 'sess1', startedAt: sess1StartedAt, claimed: true })
      .mockResolvedValueOnce({ id: 'sess1', startedAt: sess1StartedAt, claimed: true });
    vi.mocked(startShowSession).mockResolvedValueOnce({
      session: { id: 'sess1', startedAt: sess1StartedAt, claimed: true } as never,
      created: false,
    });
    mockSetSpaceLive.mockResolvedValueOnce(makeSpace({ isLive: true }));
    mockPublishLiveStatus.mockResolvedValueOnce({ ok: true, uri: 'at://x', record: {} });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    expect(mockClaimWeeklyShowSlot).not.toHaveBeenCalled();
    expect(mockWeeklyShowUsage).not.toHaveBeenCalled();
    expect(mockSetAudienceSubscriptions).toHaveBeenCalledWith('space-sp1', true);
  });

  it('start: re-going live, but the reused session closes right after isLive is written, claims a fresh slot instead of airing uncounted (issue #541 follow-up)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    // The hint and startShowSession's own read both still see the old
    // session open (created: false, well within the 75-minute cap mocked
    // above -- this isn't issue #557's reuse-past-cap case) -- but a
    // concurrent "end" closes it in between that and this request's own
    // `setSpaceLive(true)`. The post-write re-check finds nothing open at
    // all: this is a fresh show from here, whatever the earlier reads
    // skipped. The issue #560/#576 re-checks right before and right after
    // the audience is opened go through `getLiveSession` and both confirm
    // the fresh session is still the one open.
    const sessStaleStartedAt = new Date(Date.now() - 5 * 60_000);
    const sessFreshStartedAt = new Date('2026-12-04T01:00:00Z');
    mockGetOpenSession
      .mockResolvedValueOnce({ id: 'sess-stale', startedAt: sessStaleStartedAt })
      .mockResolvedValueOnce(null);
    mockGetLiveSession
      .mockResolvedValueOnce({ id: 'sess-fresh', startedAt: sessFreshStartedAt })
      .mockResolvedValueOnce({ id: 'sess-fresh', startedAt: sessFreshStartedAt });
    vi.mocked(startShowSession)
      .mockResolvedValueOnce({
        session: { id: 'sess-stale', startedAt: sessStaleStartedAt } as never,
        created: false,
      })
      .mockResolvedValueOnce({
        session: { id: 'sess-fresh', startedAt: new Date() } as never,
        created: true,
      });
    mockClaimWeeklyShowSlot.mockResolvedValueOnce({ claimed: true, id: 'air-1' });
    mockSetSpaceLive.mockResolvedValue(makeSpace({ isLive: true }));
    mockPublishLiveStatus.mockResolvedValueOnce({ ok: true, uri: 'at://x', record: {} });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    expect(mockClaimWeeklyShowSlot).toHaveBeenCalledTimes(1);
    expect(vi.mocked(startShowSession)).toHaveBeenCalledTimes(2);
    expect(mockSetAudienceSubscriptions).toHaveBeenCalledWith('space-sp1', true);
  });

  // A fresh audit found the first version of this fix still cleared isLive
  // here, gated on "nothing open right now" -- itself a check-then-write
  // race against a concurrent start's own session create, caught by this
  // exact three-request shape (route.ts:282-285 before this test's fix).
  // The corrected rule (028ed31, restored): a refused start writes isLive
  // in no direction at all, whatever it does or doesn't find open.
  it('start: re-going live, but the reused session closes right after isLive is written, refuses without touching isLive when the fresh claim also fails (issue #541 follow-up)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    // Well within the 75-minute cap (mocked above), so issue #557's reuse
    // check never fires here -- this test is about the #541 refusal path.
    const sessStaleStartedAt = new Date(Date.now() - 5 * 60_000);
    mockGetOpenSession
      .mockResolvedValueOnce({ id: 'sess-stale', startedAt: sessStaleStartedAt })
      .mockResolvedValueOnce(null); // the re-check after isLive=true: nothing open at all
    vi.mocked(startShowSession).mockResolvedValueOnce({
      session: { id: 'sess-stale', startedAt: sessStaleStartedAt } as never,
      created: false,
    });
    mockClaimWeeklyShowSlot.mockResolvedValueOnce({ claimed: false });
    mockWeeklyShowUsage.mockResolvedValueOnce({
      limit: 1,
      used: 1,
      resetsAt: '2026-12-05T00:00:00.000Z',
    });
    mockSetSpaceLive.mockResolvedValue(makeSpace({ isLive: true }));

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: 'weekly_show_limit' });
    // The claim is now checked BEFORE isLive is ever written (issue #772):
    // a refused claim must not flip isLive in either direction, so this
    // request never calls setSpaceLive at all (the old code wrote isLive
    // true first and only discovered the refusal afterwards).
    expect(mockSetSpaceLive).not.toHaveBeenCalled();
    // The claim is refused on the first getOpenSession hint, so the
    // post-write re-check (the second read) is never reached.
    expect(mockGetOpenSession).toHaveBeenCalledTimes(1);
    expect(mockPublishLiveStatus).not.toHaveBeenCalled();
  });

  it('start: a "followers" show skips the public go-live post but still pushes to followers', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false, audience: 'followers' }),
      isHost: true,
    });
    mockSetSpaceLive.mockResolvedValueOnce(makeSpace({ isLive: true, audience: 'followers' }));

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    expect(mockPublishLiveStatus).not.toHaveBeenCalled();
    // The route enqueues the on-air event; the consumer's planFanouts decides
    // that a followers/following audience gets the follower fan-outs.
    expect(mockEnqueuePushEvent).toHaveBeenCalledWith('on_air', 'sp1', {
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
      displayName: null,
    });
    // A followers audience admits the follower fan-outs, so the in-app
    // due-poll is re-armed too.
    expect(mockResetHostFollows).toHaveBeenCalledWith('did:plc:host123');
    expect(mockResetShowFollows).toHaveBeenCalledWith('sp1');
  });

  it('start: a "followers,invited" combo (issue #675) still pushes to followers since followers is OR\'d in', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false, audience: 'followers,invited' }),
      isHost: true,
    });
    mockSetSpaceLive.mockResolvedValueOnce(makeSpace({ isLive: true, audience: 'followers,invited' }));

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    expect(mockPublishLiveStatus).not.toHaveBeenCalled();
    // The route enqueues the on-air event; the consumer's planFanouts decides
    // that a followers/following audience gets the follower fan-outs.
    expect(mockEnqueuePushEvent).toHaveBeenCalledWith('on_air', 'sp1', {
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
      displayName: null,
    });
    // followers is OR'd in, so the in-app due-poll is re-armed too.
    expect(mockResetHostFollows).toHaveBeenCalledWith('did:plc:host123');
    expect(mockResetShowFollows).toHaveBeenCalledWith('sp1');
  });

  it('start: an "invited" show skips the public go-live post and the followers/show-followers push', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false, audience: 'invited' }),
      isHost: true,
    });
    mockSetSpaceLive.mockResolvedValueOnce(makeSpace({ isLive: true, audience: 'invited' }));

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    expect(mockPublishLiveStatus).not.toHaveBeenCalled();
    // The route enqueues the on-air event for every audience; it is the
    // consumer's planFanouts that drops the follower fan-outs for a restricted
    // "invited" show (reminders only), not the route. No follower fan-out means
    // the in-app due-poll is not re-armed either.
    expect(mockEnqueuePushEvent).toHaveBeenCalledWith('on_air', 'sp1', {
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
      displayName: null,
    });
    expect(mockResetHostFollows).not.toHaveBeenCalled();
    expect(mockResetShowFollows).not.toHaveBeenCalled();
  });

  it('start: an audience value this build does not recognise pushes to no one (issue #743)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    // A mode a newer build wrote that this one does not recognise (the
    // rollback/next-mode case from issue #740): audienceModes() reads it as
    // "no modes", which the route must not treat as "public".
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false, audience: 'public,streaming' }),
      isHost: true,
    });
    mockSetSpaceLive.mockResolvedValueOnce(
      makeSpace({ isLive: true, audience: 'public,streaming' })
    );

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    // The route enqueues unconditionally; failing closed on an unrecognised
    // audience (reminders only, no follower fan-outs) is the consumer's
    // planFanouts job, which re-reads the audience and fails closed the same
    // way the old inline gate did. No follower fan-out, so the in-app due-poll
    // is not re-armed either.
    expect(mockEnqueuePushEvent).toHaveBeenCalledWith('on_air', 'sp1', {
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
      displayName: null,
    });
    expect(mockResetHostFollows).not.toHaveBeenCalled();
    expect(mockResetShowFollows).not.toHaveBeenCalled();
  });

  it('start: refuses with 403 plan_required for a restricted show whose host has no paid plan (issue #515)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false, audience: 'followers' }),
      isHost: true,
    });
    mockCanUsePaidFeatures.mockResolvedValueOnce(false);

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe('plan_required');
    expect(mockSetSpaceLive).not.toHaveBeenCalled();
    expect(mockPublishLiveStatus).not.toHaveBeenCalled();
  });

  it('start: a paid co-host cannot start a restricted show whose owner has no paid plan (issue #760)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:cohost',
      handle: 'co.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false, audience: 'followers' }),
      isHost: true,
    });
    mockMayHostAiring.mockResolvedValueOnce({ allowed: true });
    // The acting co-host is paid; the owner is not. The gate must read the
    // owner's plan, not the caller's.
    mockCanUsePaidFeatures.mockImplementation(async (user?: { did: string }) =>
      user?.did === 'did:plc:cohost'
    );

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe('plan_required');
    expect(mockSetSpaceLive).not.toHaveBeenCalled();
    expect(mockPublishLiveStatus).not.toHaveBeenCalled();
  });

  it('start: a free co-host can start a restricted show whose owner has a paid plan (issue #760)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:cohost',
      handle: 'co.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false, audience: 'followers' }),
      isHost: true,
    });
    mockMayHostAiring.mockResolvedValueOnce({ allowed: true });
    // The owner is paid; the acting co-host is not. The gate must read the
    // owner's plan, not the caller's.
    mockCanUsePaidFeatures.mockImplementation(async (user?: { did: string }) =>
      user?.did === 'did:plc:host123'
    );
    mockSetSpaceLive.mockResolvedValueOnce(
      makeSpace({ isLive: true, audience: 'followers' })
    );
    mockPublishLiveStatus.mockResolvedValueOnce({ ok: true, uri: 'at://x', record: {} });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
  });

  it('start: a recording failure never leaks the upstream error into the 200 body', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockSetSpaceLive.mockResolvedValueOnce(makeSpace({ isLive: true }));
    mockPublishLiveStatus.mockResolvedValueOnce({ ok: true, uri: 'at://x', record: {} });
    mockStartRecording.mockRejectedValueOnce(
      new Error('egress: connection refused at 10.0.0.1:7880')
    );

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.recordingError).toBe('recording_failed');
    expect(JSON.stringify(body)).not.toContain('10.0.0.1');
  });

  it('start: never starts an egress for a Free host, and leaves no recordingError (issue #481)', async () => {
    (mockShowLimitsFor as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      maxListeners: 100,
      maxShowMinutes: 75,
      canRecord: false,
    });
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockSetSpaceLive.mockResolvedValueOnce(makeSpace({ isLive: true }));
    mockPublishLiveStatus.mockResolvedValueOnce({ ok: true, uri: 'at://x', record: {} });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.recordingError).toBeUndefined();
    expect(mockStartRecording).not.toHaveBeenCalled();
  });

  it('end: closes the audience subscriptions again', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: true }),
      isHost: true,
    });
    mockSetSpaceLive.mockResolvedValueOnce(makeSpace({ isLive: false }));
    mockDeleteLiveStatus.mockResolvedValueOnce({ ok: true });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'end' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    expect(mockSetAudienceSubscriptions).toHaveBeenCalledWith('space-sp1', false);
    expect(mockBroadcastRoomData).toHaveBeenCalledWith('space-sp1', {
      type: 'on_air_changed',
      spaceId: 'sp1',
      onAir: false,
      endsAt: null,
      maxShowMinutes: null,
    });
  });

  it('start: rolls back isLive when publish fails', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace(),
      isHost: true,
    });
    mockSetSpaceLive
      .mockResolvedValueOnce(makeSpace({ isLive: true }))
      .mockResolvedValueOnce(makeSpace({ isLive: false }));
    mockPublishLiveStatus.mockResolvedValueOnce({
      ok: false,
      error: 'PDS unavailable',
    });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.error).toBe('atproto_failed');
    // Rollback called
    expect(mockSetSpaceLive).toHaveBeenNthCalledWith(2, 'sp1', false);
  });

  it('start: already on air is a no-op that answers success, without publishing or touching the session (issue #575)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: true }),
      isHost: true,
    });
    mockGetLiveSession.mockResolvedValueOnce({
      id: 'ss1',
      spaceId: 'sp1',
      startedAt: new Date('2025-01-02T00:00:00Z'),
      endedAt: null,
      claimed: true,
      tags: [],
    });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'start' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.space.isLive).toBe(true);
    expect(body.endsAt).toBe(new Date('2025-01-02T01:15:00Z').toISOString());
    expect(body.maxShowMinutes).toBe(75);
    expect(mockPublishLiveStatus).not.toHaveBeenCalled();
    expect(mockSetSpaceLive).not.toHaveBeenCalled();
    expect(mockClaimWeeklyShowSlot).not.toHaveBeenCalled();
    expect(mockSetAudienceSubscriptions).not.toHaveBeenCalled();
    expect(mockBroadcastRoomData).not.toHaveBeenCalled();
  });

  it('end: flips isLive and deletes record', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: true }),
      isHost: true,
    });
    mockSetSpaceLive.mockResolvedValueOnce(makeSpace({ isLive: false }));
    mockDeleteLiveStatus.mockResolvedValueOnce({ ok: true });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest({ action: 'end' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.atproto).toBe(true);
    expect(mockSetSpaceLive).toHaveBeenCalledWith('sp1', false);
    expect(mockDeleteLiveStatus).toHaveBeenCalledWith({
      session: {
        did: 'did:plc:host123',
        handle: 'alice.bsky.social',
      },
    });
  });
});
