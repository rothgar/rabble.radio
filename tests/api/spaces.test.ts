// tests/api/spaces.test.ts
//
// Exercises /api/spaces (GET + POST) and /api/spaces/[id] (GET) with mocked
// Prisma, session, LiveKit, ATProto, and recording helpers.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const {
  mockCreateSpace,
  mockGetSpaces,
  mockGetSpacesForUser,
  mockGetSpaceById,
  mockGetSpaceBySlug,
  mockTryExpireStaleSpaces,
  mockSetSpaceLive,
  mockToPublicSpace,
  mockFindDefaultHostedSpace,
  mockReopenSpace,
  mockResolveSpaceForUser,
  mockGetCurrentUser,
  mockFindUserByDid,
  mockPublishLiveStatus,
  mockPublishCalendarEvent,
  mockUpdateCalendarEventStatus,
  mockSetCalendarEvent,
  mockCreateHostToken,
  mockRoomNameForSpace,
  mockStartRecording,
  mockCreateRecording,
  mockFindActiveRecordingForSpace,
  mockBuildRecordingKey,
  mockGetAvailableRecordingsForSpaces,
  mockLogger,
  mockEnqueuePushEvent,
  mockIsAdmin,
  mockEnsureSystemHostUser,
  mockSpaceCount,
  mockSetShowInvites,
  mockListShowInvites,
  mockCanJoinRestrictedSpace,
  mockCheckHostEligibility,
  mockCanUsePaidFeatures,
  mockUpdateSpace,
  mockLimitsFor,
  mockIsBlocked,
  mockShowHostFindMany,
  mockPublishShowRecord,
  mockDeleteShowRecord,
} = vi.hoisted(() => ({
  mockCreateSpace: vi.fn(),
  mockGetSpaces: vi.fn(),
  mockGetSpacesForUser: vi.fn(),
  mockGetSpaceById: vi.fn(),
  mockGetSpaceBySlug: vi.fn(),
  mockTryExpireStaleSpaces: vi.fn(),
  mockSetSpaceLive: vi.fn(),
  mockToPublicSpace: vi.fn(),
  mockFindDefaultHostedSpace: vi.fn(),
  mockReopenSpace: vi.fn(),
  mockResolveSpaceForUser: vi.fn(),
  mockGetCurrentUser: vi.fn(),
  mockFindUserByDid: vi.fn(),
  mockPublishLiveStatus: vi.fn(),
  mockPublishCalendarEvent: vi.fn(),
  mockUpdateCalendarEventStatus: vi.fn(),
  mockSetCalendarEvent: vi.fn(),
  mockCreateHostToken: vi.fn(),
  mockRoomNameForSpace: vi.fn(),
  mockStartRecording: vi.fn(),
  mockCreateRecording: vi.fn(),
  mockFindActiveRecordingForSpace: vi.fn(),
  mockBuildRecordingKey: vi.fn(),
  mockGetAvailableRecordingsForSpaces: vi.fn(async () => new Map()),
  mockLogger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn(),
  },
  mockEnqueuePushEvent: vi.fn(),
  mockIsAdmin: vi.fn(),
  mockEnsureSystemHostUser: vi.fn(),
  mockSpaceCount: vi.fn(),
  mockSetShowInvites: vi.fn(),
  mockListShowInvites: vi.fn(async (): Promise<Array<{ did: string; handle: string | null }>> => []),
  mockCanJoinRestrictedSpace: vi.fn(async () => false),
  mockCheckHostEligibility: vi.fn(),
  // Paid by default: the tests below that schedule or restrict a show are
  // about those features, not the plan gate (tested on its own further down).
  mockCanUsePaidFeatures: vi.fn(async () => true),
  mockUpdateSpace: vi.fn(),
  // Recording allowed by default: hostCanRecord (issue #481) has its own tests further down.
  mockLimitsFor: vi.fn(async () => ({ canRecord: true })),
  mockIsBlocked: vi.fn(async () => false),
  mockShowHostFindMany: vi.fn<() => Promise<unknown[]>>(async () => []),
  mockPublishShowRecord: vi.fn(async () => ({ ok: true })),
  mockDeleteShowRecord: vi.fn(async () => ({ ok: true })),
}));

vi.mock('@/lib/paid-features', () => ({
  canUsePaidFeatures: mockCanUsePaidFeatures,
  PAID_FEATURE_MESSAGES: {
    schedule: 'Scheduling a show is part of a paid plan.',
    audience: 'Choosing who can join is part of a paid plan.',
    podcastPublish: 'Publishing episodes to your podcast feed is part of the Pro plan.',
  },
  PLAN_REQUIRED: 'plan_required',
}));

vi.mock('@/lib/plans', () => ({
  limitsFor: mockLimitsFor,
  PLAN_DISPLAY_NAMES: { free: 'Free', plus: 'Plus', pro: 'Pro', admin: 'Admin' },
  // src/lib/show-limits.ts reads PLAN_LIMITS.free.* at import time (not just
  // inside a function), so the mock needs it even though nothing here
  // exercises a show limit directly: @/app/api/spaces/[id]/route now pulls
  // in @/lib/live (issue #709), which imports show-limits.
  PLAN_LIMITS: { free: { maxListeners: 50, maxShowMinutes: 60 } },
}));

vi.mock('@/lib/audience', async () => {
  const actual = await vi.importActual<typeof import('@/lib/audience')>('@/lib/audience');
  return {
    ...actual,
    isValidDidString: (v: unknown) => typeof v === 'string' && v.startsWith('did:'),
    MAX_SHOW_INVITES: 500,
    setShowInvites: mockSetShowInvites,
    listShowInvites: mockListShowInvites,
    canJoinRestrictedSpace: mockCanJoinRestrictedSpace,
  };
});

vi.mock('@/lib/spaces', () => ({
  createSpace: mockCreateSpace,
  defaultShowTitle: (handle: string, displayName?: string | null) =>
    `The ${displayName?.trim() || `@${handle}`} show`,
  getSpaces: mockGetSpaces,
  getSpacesForUser: mockGetSpacesForUser,
  getSpaceById: mockGetSpaceById,
  getSpaceBySlug: mockGetSpaceBySlug,
  resolveSpace: async (id: string) => (await mockGetSpaceById(id)) ?? (await mockGetSpaceBySlug(id)),
  originFromRequest: (request: Request) => new URL(request.url).origin,
  defaultPublicOrigin: () => 'https://rabble.invalid',
  tryExpireStaleSpaces: mockTryExpireStaleSpaces,
  setSpaceLive: mockSetSpaceLive,
  toPublicSpace: mockToPublicSpace,
  findDefaultHostedSpace: mockFindDefaultHostedSpace,
  reopenSpace: mockReopenSpace,
  resolveSpaceForUser: mockResolveSpaceForUser,
  setCalendarEvent: mockSetCalendarEvent,
  updateSpace: mockUpdateSpace,
  SPACE_STATUS: { SCHEDULED: 'scheduled', ACTIVE: 'active', LIVE: 'live', ENDED: 'ended', EXPIRED: 'expired' },
}));

vi.mock('@/lib/show-records', () => ({
  publishShowRecord: mockPublishShowRecord,
  deleteShowRecord: mockDeleteShowRecord,
}));

vi.mock('@/lib/session', () => ({
  getCurrentUser: mockGetCurrentUser,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    user: {
      findUnique: mockFindUserByDid,
    },
    space: {
      count: mockSpaceCount,
    },
    showHost: {
      findMany: mockShowHostFindMany,
    },
  },
}));

vi.mock('@/lib/admin', () => ({
  isAdmin: mockIsAdmin,
}));

vi.mock('@/lib/host-eligibility', () => ({
  checkHostEligibility: mockCheckHostEligibility,
  hostIneligibleMessage: (e: { followers: number; follows: number }) =>
    `Hosting needs 100 followers and 20 follows on Bluesky; you have ${e.followers} and ${e.follows}.`,
  MIN_FOLLOWERS: 100,
  MIN_FOLLOWS: 20,
}));

vi.mock('@/lib/system-host', () => ({
  ensureSystemHostUser: mockEnsureSystemHostUser,
  SYSTEM_HOST_DID: 'did:rabble:system',
}));

vi.mock('@/lib/atproto', () => ({
  publishLiveStatus: mockPublishLiveStatus,
  publishCalendarEvent: mockPublishCalendarEvent,
  updateCalendarEventStatus: mockUpdateCalendarEventStatus,
  CALENDAR_EVENT_STATUS: {
    scheduled: 'community.lexicon.calendar.event#scheduled',
    cancelled: 'community.lexicon.calendar.event#cancelled',
  },
}));

vi.mock('@/lib/recording', () => ({
  getLatestAvailableRecordings: vi.fn(async () => new Map()),
  getAvailableRecordingsForSpaces: mockGetAvailableRecordingsForSpaces,
  recordingDurationSeconds: vi.fn(() => null),
  createRecording: mockCreateRecording,
  findActiveRecordingForSpace: mockFindActiveRecordingForSpace,
  buildRecordingKey: mockBuildRecordingKey,
}));

vi.mock('@/lib/livekit', () => ({
  createHostToken: mockCreateHostToken,
  roomNameForSpace: mockRoomNameForSpace,
  startRecording: mockStartRecording,
}));

vi.mock('@/lib/logger', () => ({
  logger: mockLogger,
}));

vi.mock('@/lib/push-queue', () => ({
  enqueuePushEvent: mockEnqueuePushEvent,
}));

vi.mock('@/lib/stage', async () => {
  const actual = await vi.importActual<typeof import('@/lib/stage')>('@/lib/stage');
  return { ...actual, isBlocked: mockIsBlocked };
});

function makeSpaceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sp1',
    slug: 'my-room-abc12345',
    title: 'My room',
    description: null,
    hostId: 'did:plc:host123',
    isLive: false,
    audience: 'public',
    scheduledAt: null,
    expiresAt: null,
    createdAt: new Date('2025-01-02T00:00:00Z'),
    updatedAt: new Date('2025-01-02T00:00:00Z'),
    host: {
      id: 'u1',
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
      displayName: 'Alice',
      avatarUrl: null,
    },
    ...overrides,
  };
}

function publicSpaceFromRow(space: Record<string, unknown>) {
  return {
    id: space.id,
    slug: space.slug,
    title: space.title,
    description: space.description ?? null,
    isLive: space.isLive,
    status: space.status ?? 'active',
    scheduledAt: space.scheduledAt ?? null,
    expiresAt: space.expiresAt ?? null,
    createdAt: '2025-01-02T00:00:00.000Z',
    updatedAt: '2025-01-02T00:00:00.000Z',
    host: {
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
      displayName: 'Alice',
      avatarUrl: null,
    },
    shareableUrl: `http://localhost/show/${space.id}`,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  // Default toPublicSpace implementation: pull fields straight off the row.
  mockToPublicSpace.mockImplementation(
    (space: Record<string, unknown>) => publicSpaceFromRow(space)
  );
  // Default recording helpers to "no recording yet, Egress unavailable".
  mockFindActiveRecordingForSpace.mockResolvedValue(null);
  mockStartRecording.mockResolvedValue(null);
  mockBuildRecordingKey.mockImplementation(
    (roomName: string, startedAt: Date) =>
      `recordings/${roomName}-${startedAt.getTime()}.mp4`
  );
  mockRoomNameForSpace.mockImplementation(
    (spaceId: string) => `space-${spaceId}`
  );
  mockUpdateCalendarEventStatus.mockResolvedValue({ ok: true });
  // Default user profile lookup for the start-now flow.
  mockFindUserByDid.mockResolvedValue({
    displayName: 'Alice',
    avatarUrl: 'https://cdn.example/avatar.png',
  });
  // Default: a non-admin caller well under the per-hour create limit.
  mockIsAdmin.mockReturnValue(false);
  mockSpaceCount.mockResolvedValue(0);
  // Default: an established account that clears the host eligibility bar (issue #475).
  mockCheckHostEligibility.mockResolvedValue({ eligible: true, followers: 500, follows: 500 });
  mockLimitsFor.mockResolvedValue({ canRecord: true });
});

describe('GET /api/spaces', () => {
  it('returns the list of spaces', async () => {
    mockTryExpireStaleSpaces.mockResolvedValueOnce(0);
    mockGetCurrentUser.mockResolvedValueOnce(null);
    mockGetSpacesForUser.mockResolvedValueOnce([
      makeSpaceRow({ id: 'sp2' }),
      makeSpaceRow({ id: 'sp1' }),
    ]);
    const { GET } = await import('@/app/api/spaces/route');
    const res = await GET(new NextRequest('http://localhost/api/spaces'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.spaces).toHaveLength(2);
    expect(body.spaces[0].id).toBe('sp2');
    expect(body.spaces[0].shareableUrl).toBe('http://localhost/show/sp2');
  });
});

describe('POST /api/spaces', () => {
  it('requires auth', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(null);
    const { POST } = await import('@/app/api/spaces/route');
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Hi' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
    expect(mockCreateSpace).not.toHaveBeenCalled();
  });

  it('validates the title', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    const { POST } = await import('@/app/api/spaces/route');
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '   ' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('validation_error');
    expect(mockCreateSpace).not.toHaveBeenCalled();
  });

  it('creates a space and returns 201 with shareableUrl', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockCreateSpace.mockResolvedValueOnce(makeSpaceRow({ title: 'New room' }));

    const { POST } = await import('@/app/api/spaces/route');
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'New room',
        description: 'Talking about things',
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.space.id).toBe('sp1');
    expect(body.space.title).toBe('New room');
    expect(body.space.shareableUrl).toBe('http://localhost/show/sp1');
    expect(mockCreateSpace).toHaveBeenCalledWith({
      title: 'New room',
      description: 'Talking about things',
      tags: [],
      hostId: 'did:plc:host123',
      scheduledAt: null,
      isDefaultTitled: false,
      audience: 'public',
      // No cookie/header in the request, so the creator's locale resolves to
      // the default (issue #1004).
      language: 'en',
    });
    // The show's `radio.rabble.show` record is published to the host's repo
    // (issue #978).
    expect(mockPublishShowRecord).toHaveBeenCalledWith({
      hostDid: 'did:plc:host123',
      spaceId: 'sp1',
      name: 'New room',
      description: null,
      url: 'https://rabble.invalid/show/sp1',
      createdAt: '2025-01-02T00:00:00.000Z',
      artKey: null,
    });
  });

  it('stamps the show with the creator language regardless of the title (issue #1004)', async () => {
    const { POST } = await import('@/app/api/spaces/route');

    // From the Japanese site: the NEXT_LOCALE cookie is 'ja', and the title is
    // in English — the show is still Japanese, because the language follows the
    // creator, not the title.
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockCreateSpace.mockResolvedValueOnce(makeSpaceRow({ title: 'English titled show' }));
    const webReq = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'English titled show' }),
    });
    webReq.cookies.set('NEXT_LOCALE', 'ja');
    expect((await POST(webReq)).status).toBe(201);
    expect(mockCreateSpace).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: 'English titled show', language: 'ja' })
    );

    // From an app: the device locale rides in the body, again independent of
    // the (English) title.
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockCreateSpace.mockResolvedValueOnce(makeSpaceRow({ title: 'Another English title' }));
    const appReq = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Another English title', locale: 'ja' }),
    });
    expect((await POST(appReq)).status).toBe(201);
    expect(mockCreateSpace).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: 'Another English title', language: 'ja' })
    );
  });

  describe('audience (issue #331)', () => {
    it('rejects an unknown audience value', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:host123', handle: 'alice.bsky.social' });
      const { POST } = await import('@/app/api/spaces/route');
      const req = new NextRequest('http://localhost/api/spaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Hi', audience: 'secret' }),
      });
      const res = await POST(req);
      expect(res.status).toBe(400);
      expect(mockCreateSpace).not.toHaveBeenCalled();
    });

    it('refuses to schedule a restricted show', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:host123', handle: 'alice.bsky.social' });
      const { POST } = await import('@/app/api/spaces/route');
      const req = new NextRequest('http://localhost/api/spaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: 'Hi',
          audience: 'followers',
          scheduledAt: '2026-01-01T00:00:00.000Z',
        }),
      });
      const res = await POST(req);
      expect(res.status).toBe(400);
      expect(mockCreateSpace).not.toHaveBeenCalled();
    });

    it('creates a restricted show and saves the invite allowlist', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:host123', handle: 'alice.bsky.social' });
      mockCreateSpace.mockResolvedValueOnce(makeSpaceRow({ audience: 'invited' }));
      const { POST } = await import('@/app/api/spaces/route');
      const req = new NextRequest('http://localhost/api/spaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: 'Hi',
          audience: 'invited',
          inviteDids: [{ did: 'did:plc:friend', handle: 'friend.bsky.social' }],
        }),
      });
      const res = await POST(req);
      expect(res.status).toBe(201);
      expect(mockCreateSpace).toHaveBeenCalledWith(
        expect.objectContaining({ audience: 'invited' })
      );
      expect(mockSetShowInvites).toHaveBeenCalledWith('sp1', [
        { did: 'did:plc:friend', handle: 'friend.bsky.social' },
      ]);
    });

    it('normalizes a multi-select combo into canonical order and saves the invite allowlist (issue #675)', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:host123', handle: 'alice.bsky.social' });
      mockCreateSpace.mockResolvedValueOnce(makeSpaceRow({ audience: 'followers,invited' }));
      const { POST } = await import('@/app/api/spaces/route');
      const req = new NextRequest('http://localhost/api/spaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: 'Hi',
          // Sent out of canonical order; the server re-sorts it.
          audience: 'invited,followers',
          inviteDids: [{ did: 'did:plc:friend', handle: 'friend.bsky.social' }],
        }),
      });
      const res = await POST(req);
      expect(res.status).toBe(201);
      expect(mockCreateSpace).toHaveBeenCalledWith(
        expect.objectContaining({ audience: 'followers,invited' })
      );
      expect(mockSetShowInvites).toHaveBeenCalledWith('sp1', [
        { did: 'did:plc:friend', handle: 'friend.bsky.social' },
      ]);
    });

    it('rejects an invite entry with an invalid DID', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:host123', handle: 'alice.bsky.social' });
      const { POST } = await import('@/app/api/spaces/route');
      const req = new NextRequest('http://localhost/api/spaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: 'Hi',
          audience: 'invited',
          inviteDids: [{ did: 'not-a-did' }],
        }),
      });
      const res = await POST(req);
      expect(res.status).toBe(400);
      expect(mockCreateSpace).not.toHaveBeenCalled();
    });
  });

  it('returns 500 when createSpace throws', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockCreateSpace.mockRejectedValueOnce(new Error('db exploded'));

    const { POST } = await import('@/app/api/spaces/route');
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Hi' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe('create_failed');
  });

  it('rejects startNow that is not a boolean', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    const { POST } = await import('@/app/api/spaces/route');
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Hi', startNow: 'yes' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('validation_error');
    expect(mockCreateSpace).not.toHaveBeenCalled();
  });

  it('startNow: true + scheduledAt returns 400', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    const { POST } = await import('@/app/api/spaces/route');
    const future = new Date(
      Date.now() + 24 * 60 * 60 * 1000
    );
    // Snap to a valid 15-minute boundary so we exercise the combination
    // rule, not the boundary rule.
    future.setUTCMinutes(0, 0, 0);
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Hi',
        startNow: true,
        scheduledAt: future.toISOString(),
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('validation_error');
    expect(body.message).toMatch(/startNow/i);
    expect(mockCreateSpace).not.toHaveBeenCalled();
  });

  it('scheduledAt in the past returns 400', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    const { POST } = await import('@/app/api/spaces/route');
    const past = new Date(Date.now() - 60 * 60 * 1000);
    past.setUTCMinutes(0, 0, 0);
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Hi',
        scheduledAt: past.toISOString(),
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('validation_error');
    expect(body.message).toMatch(/future/i);
    expect(mockCreateSpace).not.toHaveBeenCalled();
  });

  it('scheduledAt more than 30 days in the future returns 400', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    const { POST } = await import('@/app/api/spaces/route');
    const farFuture = new Date(
      Date.now() + 31 * 24 * 60 * 60 * 1000
    );
    farFuture.setUTCMinutes(0, 0, 0);
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Hi',
        scheduledAt: farFuture.toISOString(),
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('validation_error');
    expect(body.message).toMatch(/30 days/i);
    expect(mockCreateSpace).not.toHaveBeenCalled();
  });

  it('scheduledAt not on a 15-minute boundary returns 400', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    const { POST } = await import('@/app/api/spaces/route');
    // 7 minutes past the hour is NOT on a 15-minute boundary.
    const offBoundary = new Date(Date.now() + 60 * 60 * 1000);
    offBoundary.setUTCMinutes(7, 0, 0);
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Hi',
        scheduledAt: offBoundary.toISOString(),
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('validation_error');
    expect(body.message).toMatch(/15-minute/);
    expect(mockCreateSpace).not.toHaveBeenCalled();
  });

  it('valid scheduledAt creates a scheduled space', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    const scheduled = new Date(
      Date.now() + 24 * 60 * 60 * 1000
    );
    scheduled.setUTCMinutes(0, 0, 0);
    mockCreateSpace.mockResolvedValueOnce(
      makeSpaceRow({
        id: 'sp_sched',
        title: 'Later',
        status: 'scheduled',
        scheduledAt: scheduled,
      })
    );
    mockPublishCalendarEvent.mockResolvedValueOnce({
      ok: true,
      uri: 'at://did:plc:host123/community.lexicon.calendar.event/sp_sched',
      cid: 'bafyreie1',
    });
    mockSetCalendarEvent.mockResolvedValueOnce(
      makeSpaceRow({
        id: 'sp_sched',
        title: 'Later',
        status: 'scheduled',
        scheduledAt: scheduled,
        calendarEventUri: 'at://did:plc:host123/community.lexicon.calendar.event/sp_sched',
        calendarEventCid: 'bafyreie1',
      })
    );

    const { POST } = await import('@/app/api/spaces/route');
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Later',
        scheduledAt: scheduled.toISOString(),
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.space.id).toBe('sp_sched');
    expect(body.space.status).toBe('scheduled');
    expect(mockCreateSpace).toHaveBeenCalledWith({
      title: 'Later',
      description: null,
      tags: [],
      hostId: 'did:plc:host123',
      scheduledAt: scheduled,
      isDefaultTitled: false,
      audience: 'public',
      language: 'en',
    });
    expect(mockPublishCalendarEvent).toHaveBeenCalledWith({
      session: { did: 'did:plc:host123', handle: 'alice.bsky.social' },
      spaceUrl: 'https://rabble.invalid/show/sp_sched',
      title: 'Later',
      description: null,
      startsAt: scheduled.toISOString(),
      rkey: 'sp_sched',
    });
    expect(mockSetCalendarEvent).toHaveBeenCalledWith('sp_sched', {
      uri: 'at://did:plc:host123/community.lexicon.calendar.event/sp_sched',
      cid: 'bafyreie1',
    });
    // Tell the host's followers right away (issue #240). Enqueued, not sent
    // inline: the fan-out runs in the queue consumer (issue #972).
    expect(mockEnqueuePushEvent).toHaveBeenCalledWith('scheduled', 'sp_sched', {
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
      displayName: 'Alice',
    });
  });

  it('still creates the scheduled space when the calendar event publish fails', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    const scheduled = new Date(Date.now() + 24 * 60 * 60 * 1000);
    scheduled.setUTCMinutes(0, 0, 0);
    mockCreateSpace.mockResolvedValueOnce(
      makeSpaceRow({ id: 'sp_sched', status: 'scheduled', scheduledAt: scheduled })
    );
    mockPublishCalendarEvent.mockResolvedValueOnce({
      ok: false,
      error: 'PDS unavailable',
    });

    const { POST } = await import('@/app/api/spaces/route');
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Later',
        scheduledAt: scheduled.toISOString(),
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.space.id).toBe('sp_sched');
    expect(mockSetCalendarEvent).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalledWith(
      'spaces.create.calendar_event_failed',
      expect.objectContaining({ spaceId: 'sp_sched', error: 'PDS unavailable' })
    );
  });

  it('startNow: true creates an off-air space and returns the host token', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
      displayName: 'Alice',
    });
    mockCreateSpace.mockResolvedValueOnce(
      makeSpaceRow({ status: 'active', isLive: false })
    );
    mockCreateHostToken.mockResolvedValueOnce({
      token: 'jwt.host.token',
      wsUrl: 'ws://livekit:7880',
      roomName: 'space-sp1',
      identity: 'did:plc:host123',
    });

    const { POST } = await import('@/app/api/spaces/route');
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Now', startNow: true }),
    });
    const res = await POST(req);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.startNow).toBe(true);
    expect(body.onAir).toBe(false);
    expect(body.token).toBe('jwt.host.token');
    expect(body.wsUrl).toBe('ws://livekit:7880');
    expect(body.role).toBe('host');
    expect(body.roomName).toBe('space-sp1');
    expect(body.identity).toBe('did:plc:host123');
    expect(body.handle).toBe('alice.bsky.social');
    expect(body.displayName).toBe('Alice');
    expect(body.avatarUrl).toBe('https://cdn.example/avatar.png');
    expect(body.space.status).toBe('active');

    // createSpace must be called with scheduledAt: null.
    expect(mockCreateSpace).toHaveBeenCalledWith({
      title: 'Now',
      description: null,
      tags: [],
      hostId: 'did:plc:host123',
      scheduledAt: null,
      isDefaultTitled: false,
      audience: 'public',
      language: 'en',
    });
    expect(mockCreateHostToken).toHaveBeenCalledWith('sp1', {
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    // startNow never schedules a show, so no "scheduled" push either.
    expect(mockEnqueuePushEvent).not.toHaveBeenCalled();
    expect(mockFindUserByDid).toHaveBeenCalledWith({
      where: { did: 'did:plc:host123' },
      select: { avatarUrl: true },
    });
    // Going on air is a separate step (POST /api/spaces/[id]/live): the
    // instant start publishes nothing and records nothing.
    expect(mockSetSpaceLive).not.toHaveBeenCalled();
    expect(mockPublishLiveStatus).not.toHaveBeenCalled();
    expect(mockStartRecording).not.toHaveBeenCalled();
  });

  it('startNow: true without a title uses a default built from the handle', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
      displayName: null,
    });
    mockCreateSpace.mockResolvedValueOnce(
      makeSpaceRow({ status: 'active', isLive: false, title: 'The @alice.bsky.social show' })
    );
    mockCreateHostToken.mockResolvedValueOnce({
      token: 'jwt.host.token',
      wsUrl: 'ws://livekit:7880',
      roomName: 'space-sp1',
      identity: 'did:plc:host123',
    });

    const { POST } = await import('@/app/api/spaces/route');
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ startNow: true }),
    });
    const res = await POST(req);
    expect(res.status).toBe(201);
    expect(mockCreateSpace).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'The @alice.bsky.social show',
        hostId: 'did:plc:host123',
        isDefaultTitled: true,
      })
    );
  });

  it('scheduledAt without a title uses the default show title', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
      displayName: null,
    });
    const scheduled = new Date(Date.now() + 24 * 60 * 60 * 1000);
    scheduled.setUTCMinutes(0, 0, 0);
    mockCreateSpace.mockResolvedValueOnce(
      makeSpaceRow({
        id: 'sp_sched_default',
        title: 'The @alice.bsky.social show',
        status: 'scheduled',
        scheduledAt: scheduled,
      })
    );
    mockPublishCalendarEvent.mockResolvedValueOnce({ ok: false });

    const { POST } = await import('@/app/api/spaces/route');
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scheduledAt: scheduled.toISOString() }),
    });
    const res = await POST(req);
    expect(res.status).toBe(201);
    expect(mockCreateSpace).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'The @alice.bsky.social show', scheduledAt: scheduled })
    );
  });

  it('startNow: true without a title prefers the display name over the handle (issue #23)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
      displayName: 'Alice Example',
    });
    mockCreateSpace.mockResolvedValueOnce(
      makeSpaceRow({ status: 'active', isLive: false, title: 'The Alice Example show' })
    );
    mockCreateHostToken.mockResolvedValueOnce({
      token: 'jwt.host.token',
      wsUrl: 'ws://livekit:7880',
      roomName: 'space-sp1',
      identity: 'did:plc:host123',
    });

    const { POST } = await import('@/app/api/spaces/route');
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ startNow: true }),
    });
    const res = await POST(req);
    expect(res.status).toBe(201);
    expect(mockCreateSpace).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'The Alice Example show',
        hostId: 'did:plc:host123',
        isDefaultTitled: true,
      })
    );
  });

  it('startNow without a title reopens the existing default show instead of creating one', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
      displayName: null,
    });
    mockFindDefaultHostedSpace.mockResolvedValueOnce(makeSpaceRow({ id: 'sp-old', status: 'expired' }));
    mockReopenSpace.mockResolvedValueOnce(makeSpaceRow({ id: 'sp-old', status: 'active', isLive: false }));
    mockCreateHostToken.mockResolvedValueOnce({
      token: 'jwt.host.token',
      wsUrl: 'ws://livekit:7880',
      roomName: 'space-sp-old',
      identity: 'did:plc:host123',
    });

    const { POST } = await import('@/app/api/spaces/route');
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ startNow: true }),
    });
    const res = await POST(req);
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(mockFindDefaultHostedSpace).toHaveBeenCalledWith('did:plc:host123');
    // The existing row's title ('My room') differs from the freshly computed
    // default for this host, so the reopen refreshes it.
    expect(mockReopenSpace).toHaveBeenCalledWith(
      'sp-old',
      undefined,
      'The @alice.bsky.social show'
    );
    expect(mockCreateSpace).not.toHaveBeenCalled();
    expect(body.reopened).toBe(true);
    expect(mockCreateHostToken).toHaveBeenCalledWith('sp-old', expect.anything());
  });

  it('startNow without a title refreshes a reopened default show after the host renames on Bluesky (issue #44)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
      displayName: 'Alice Renamed',
    });
    mockFindDefaultHostedSpace.mockResolvedValueOnce(
      makeSpaceRow({ id: 'sp-old', status: 'expired', title: 'The Alice show', isDefaultTitled: true })
    );
    mockReopenSpace.mockResolvedValueOnce(
      makeSpaceRow({ id: 'sp-old', status: 'active', isLive: false, title: 'The Alice Renamed show', isDefaultTitled: true })
    );
    mockCreateHostToken.mockResolvedValueOnce({
      token: 'jwt.host.token',
      wsUrl: 'ws://livekit:7880',
      roomName: 'space-sp-old',
      identity: 'did:plc:host123',
    });

    const { POST } = await import('@/app/api/spaces/route');
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ startNow: true }),
    });
    const res = await POST(req);
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(mockReopenSpace).toHaveBeenCalledWith('sp-old', undefined, 'The Alice Renamed show');
    expect(body.space.title).toBe('The Alice Renamed show');
  });

  it('startNow without a title does not re-write an already up-to-date default title', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
      displayName: 'Alice',
    });
    mockFindDefaultHostedSpace.mockResolvedValueOnce(
      makeSpaceRow({ id: 'sp-old', status: 'expired', title: 'The Alice show', isDefaultTitled: true })
    );
    mockReopenSpace.mockResolvedValueOnce(
      makeSpaceRow({ id: 'sp-old', status: 'active', isLive: false, title: 'The Alice show', isDefaultTitled: true })
    );
    mockCreateHostToken.mockResolvedValueOnce({
      token: 'jwt.host.token',
      wsUrl: 'ws://livekit:7880',
      roomName: 'space-sp-old',
      identity: 'did:plc:host123',
    });

    const { POST } = await import('@/app/api/spaces/route');
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ startNow: true }),
    });
    const res = await POST(req);
    expect(res.status).toBe(201);
    expect(mockReopenSpace).toHaveBeenCalledWith('sp-old');
  });

  it('startNow with a title always creates a new show', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:host123', handle: 'alice.bsky.social' });
    mockCreateSpace.mockResolvedValueOnce(makeSpaceRow({ id: 'sp-new', title: 'Second show' }));
    mockCreateHostToken.mockResolvedValueOnce({
      token: 't',
      wsUrl: 'ws://livekit:7880',
      roomName: 'space-sp-new',
      identity: 'did:plc:host123',
    });
    const { POST } = await import('@/app/api/spaces/route');
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ startNow: true, title: 'Second show' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(201);
    expect(mockFindDefaultHostedSpace).not.toHaveBeenCalled();
    expect(mockCreateSpace).toHaveBeenCalledWith(expect.objectContaining({ title: 'Second show' }));
    expect((await res.json()).reopened).toBe(false);
  });

  it('startNow with spaceId reopens that show for its host and 404s for anyone else', async () => {
    mockGetCurrentUser.mockResolvedValue({ did: 'did:plc:host123', handle: 'alice.bsky.social' });
    mockResolveSpaceForUser.mockResolvedValueOnce({ space: makeSpaceRow({ id: 'sp2' }), isHost: true });
    mockReopenSpace.mockResolvedValueOnce(makeSpaceRow({ id: 'sp2', status: 'active' }));
    mockCreateHostToken.mockResolvedValue({
      token: 't',
      wsUrl: 'ws://livekit:7880',
      roomName: 'space-sp2',
      identity: 'did:plc:host123',
    });
    const { POST } = await import('@/app/api/spaces/route');
    const make = () =>
      new NextRequest('http://localhost/api/spaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ startNow: true, spaceId: 'sp2' }),
      });
    const ok = await POST(make());
    expect(ok.status).toBe(201);
    expect(mockResolveSpaceForUser).toHaveBeenCalledWith('sp2', 'did:plc:host123');
    expect(mockReopenSpace).toHaveBeenCalledWith('sp2');

    mockResolveSpaceForUser.mockResolvedValueOnce({ space: makeSpaceRow({ id: 'sp2' }), isHost: false });
    const denied = await POST(make());
    expect(denied.status).toBe(404);
    expect(mockReopenSpace).toHaveBeenCalledTimes(1);
    expect(mockCreateSpace).not.toHaveBeenCalled();
  });

  it('deletes the show record when a reopened show is made restricted (issue #978)', async () => {
    // The show was public (so it has a `radio.rabble.show` record in the host's
    // PDS repo); reopening it as restricted must delete that record rather than
    // leave a stale public one behind.
    mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:host123', handle: 'alice.bsky.social' });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpaceRow({ id: 'sp2', audience: 'public' }),
      isHost: true,
    });
    mockReopenSpace.mockResolvedValueOnce(makeSpaceRow({ id: 'sp2', status: 'active' }));
    mockUpdateSpace.mockResolvedValueOnce(makeSpaceRow({ id: 'sp2', audience: 'followers' }));
    mockCreateHostToken.mockResolvedValueOnce({
      token: 't',
      wsUrl: 'ws://livekit:7880',
      roomName: 'space-sp2',
      identity: 'did:plc:host123',
    });

    const { POST } = await import('@/app/api/spaces/route');
    const res = await POST(
      new NextRequest('http://localhost/api/spaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ startNow: true, spaceId: 'sp2', audience: 'followers' }),
      })
    );
    expect(res.status).toBe(201);
    expect(mockDeleteShowRecord).toHaveBeenCalledWith('did:plc:host123', 'sp2');
    expect(mockPublishShowRecord).not.toHaveBeenCalled();
  });

  it('cancels a still-scheduled show\'s calendar event when it is reopened early (startNow + spaceId)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:host123', handle: 'alice.bsky.social' });
    const scheduledAt = new Date('2026-02-01T18:00:00.000Z');
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpaceRow({
        id: 'sp2',
        title: 'Later',
        status: 'scheduled',
        scheduledAt,
        calendarEventUri: 'at://did:plc:host123/community.lexicon.calendar.event/sp2',
      }),
      isHost: true,
    });
    mockReopenSpace.mockResolvedValueOnce(makeSpaceRow({ id: 'sp2', status: 'active' }));
    mockSetCalendarEvent.mockResolvedValueOnce(makeSpaceRow({ id: 'sp2', status: 'active' }));
    mockCreateHostToken.mockResolvedValueOnce({
      token: 't',
      wsUrl: 'ws://livekit:7880',
      roomName: 'space-sp2',
      identity: 'did:plc:host123',
    });

    const { POST } = await import('@/app/api/spaces/route');
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ startNow: true, spaceId: 'sp2' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(201);

    expect(mockUpdateCalendarEventStatus).toHaveBeenCalledWith({
      session: { did: 'did:plc:host123', handle: 'alice.bsky.social' },
      rkey: 'sp2',
      title: 'Later',
      description: null,
      spaceUrl: 'https://rabble.invalid/show/sp2',
      startsAt: scheduledAt.toISOString(),
      status: 'community.lexicon.calendar.event#cancelled',
    });
    expect(mockSetCalendarEvent).toHaveBeenCalledWith('sp2', null);
  });

  it('still reopens the show when cancelling its calendar event fails', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:host123', handle: 'alice.bsky.social' });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpaceRow({
        id: 'sp2',
        status: 'scheduled',
        scheduledAt: new Date('2026-02-01T18:00:00.000Z'),
        calendarEventUri: 'at://did:plc:host123/community.lexicon.calendar.event/sp2',
      }),
      isHost: true,
    });
    mockReopenSpace.mockResolvedValueOnce(makeSpaceRow({ id: 'sp2', status: 'active' }));
    mockSetCalendarEvent.mockResolvedValueOnce(makeSpaceRow({ id: 'sp2', status: 'active' }));
    mockUpdateCalendarEventStatus.mockResolvedValueOnce({ ok: false, error: 'PDS unavailable' });
    mockCreateHostToken.mockResolvedValueOnce({
      token: 't',
      wsUrl: 'ws://livekit:7880',
      roomName: 'space-sp2',
      identity: 'did:plc:host123',
    });

    const { POST } = await import('@/app/api/spaces/route');
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ startNow: true, spaceId: 'sp2' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(201);
    expect(mockSetCalendarEvent).toHaveBeenCalledWith('sp2', null);
    expect(mockLogger.warn).toHaveBeenCalledWith(
      'spaces.reopen.calendar_event_failed',
      expect.objectContaining({ spaceId: 'sp2' })
    );
  });

  it('a title is still required when not starting now', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    const { POST } = await import('@/app/api/spaces/route');
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '   ' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(mockCreateSpace).not.toHaveBeenCalled();
  });

  it('startNow: token-generation failure leaves space active and returns 500', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockCreateSpace.mockResolvedValueOnce(
      makeSpaceRow({ status: 'active', isLive: false })
    );
    mockCreateHostToken.mockRejectedValueOnce(
      new Error('livekit credentials missing')
    );

    const { POST } = await import('@/app/api/spaces/route');
    const req = new NextRequest('http://localhost/api/spaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Now', startNow: true }),
    });
    const res = await POST(req);
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe('token_failed');

    // createSpace was called (so the row exists in `active`) but the spec
    // says we must NOT call setSpaceLive when token minting fails.
    expect(mockCreateSpace).toHaveBeenCalledTimes(1);
    expect(mockSetSpaceLive).not.toHaveBeenCalled();
    expect(mockPublishLiveStatus).not.toHaveBeenCalled();
  });

  describe('paid features (scheduling and who can join)', () => {
    const host = { did: 'did:plc:host123', handle: 'alice.bsky.social' };
    function post(body: unknown) {
      return new NextRequest('http://localhost/api/spaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    }

    it('refuses to schedule a show for a host without a paid plan', async () => {
      mockGetCurrentUser.mockResolvedValueOnce(host);
      mockCanUsePaidFeatures.mockResolvedValueOnce(false);
      const scheduled = new Date(Date.now() + 24 * 60 * 60 * 1000);
      scheduled.setUTCMinutes(0, 0, 0);
      const { POST } = await import('@/app/api/spaces/route');
      const res = await POST(post({ title: 'Later', scheduledAt: scheduled.toISOString() }));
      expect(res.status).toBe(403);
      const body = (await res.json()) as { error: string; message: string };
      expect(body.error).toBe('plan_required');
      expect(body.message).toMatch(/Scheduling/);
      expect(mockCreateSpace).not.toHaveBeenCalled();
      expect(mockPublishCalendarEvent).not.toHaveBeenCalled();
    });

    it('refuses a restricted audience for a host without a paid plan', async () => {
      mockGetCurrentUser.mockResolvedValueOnce(host);
      mockCanUsePaidFeatures.mockResolvedValueOnce(false);
      const { POST } = await import('@/app/api/spaces/route');
      const res = await POST(post({ title: 'Hi', startNow: true, audience: 'followers' }));
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe('plan_required');
      expect(mockCreateSpace).not.toHaveBeenCalled();
      expect(mockReopenSpace).not.toHaveBeenCalled();
    });

    it('lets a free host start a public show now without asking about the plan', async () => {
      mockGetCurrentUser.mockResolvedValueOnce(host);
      mockCreateSpace.mockResolvedValueOnce(makeSpaceRow({}));
      const { POST } = await import('@/app/api/spaces/route');
      const res = await POST(post({ title: 'Hi', startNow: true, audience: 'public' }));
      expect(res.status).toBe(201);
      expect(mockCanUsePaidFeatures).not.toHaveBeenCalled();
    });

    it('applies the requested audience and topics when an untitled start reuses the default show', async () => {
      mockGetCurrentUser.mockResolvedValueOnce(host);
      mockFindDefaultHostedSpace.mockResolvedValueOnce(makeSpaceRow({ audience: 'public' }));
      mockReopenSpace.mockResolvedValueOnce(makeSpaceRow({ audience: 'public' }));
      mockUpdateSpace.mockResolvedValueOnce(makeSpaceRow({ audience: 'invited' }));
      const { POST } = await import('@/app/api/spaces/route');
      const res = await POST(
        post({
          startNow: true,
          tags: ['Music'],
          audience: 'invited',
          inviteDids: [{ did: 'did:plc:friend', handle: 'friend.bsky.social' }],
        })
      );
      expect(res.status).toBeLessThan(300);
      expect(mockUpdateSpace).toHaveBeenCalledWith('sp1', { audience: 'invited', tags: ['Music'] });
      expect(mockSetShowInvites).toHaveBeenCalledWith('sp1', [
        { did: 'did:plc:friend', handle: 'friend.bsky.social' },
      ]);
    });

    it('does not let a host without a paid plan reopen a restricted show by spaceId', async () => {
      mockGetCurrentUser.mockResolvedValueOnce(host);
      mockCanUsePaidFeatures.mockResolvedValue(false);
      mockResolveSpaceForUser.mockResolvedValueOnce({
        space: makeSpaceRow({ id: 'sp2', audience: 'followers' }),
        isHost: true,
      });
      mockReopenSpace.mockResolvedValueOnce(
        makeSpaceRow({ id: 'sp2', audience: 'followers', status: 'active', isLive: false })
      );
      mockCreateHostToken.mockResolvedValueOnce({
        token: 't',
        wsUrl: 'ws://livekit:7880',
        roomName: 'space-sp2',
        identity: 'did:plc:host123',
      });
      try {
        const { POST } = await import('@/app/api/spaces/route');
        const res = await POST(post({ startNow: true, spaceId: 'sp2' }));
        expect(res.status).toBe(403);
        expect(((await res.json()) as { error: string }).error).toBe('plan_required');
        expect(mockReopenSpace).not.toHaveBeenCalled();
      } finally {
        mockCanUsePaidFeatures.mockResolvedValue(true);
      }
    });

  });

  describe('hostless placeholder shows (issue #265)', () => {
    it('rejects a non-admin with 403 and never creates the row', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({
        did: 'did:plc:host123',
        handle: 'alice.bsky.social',
      });
      mockIsAdmin.mockReturnValue(false);

      const { POST } = await import('@/app/api/spaces/route');
      const req = new NextRequest('http://localhost/api/spaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'The big game', hostless: true }),
      });
      const res = await POST(req);
      expect(res.status).toBe(403);
      expect(mockEnsureSystemHostUser).not.toHaveBeenCalled();
      expect(mockCreateSpace).not.toHaveBeenCalled();
    });

    it('lets an admin create one, hosted by the reserved system account', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({
        did: 'did:plc:admin',
        handle: 'owner.bsky.social',
      });
      mockIsAdmin.mockReturnValue(true);
      mockCreateSpace.mockResolvedValueOnce(
        makeSpaceRow({ title: 'The big game', hostId: 'did:rabble:system' })
      );

      const { POST } = await import('@/app/api/spaces/route');
      const req = new NextRequest('http://localhost/api/spaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'The big game' , hostless: true }),
      });
      const res = await POST(req);
      expect(res.status).toBe(201);
      expect(mockEnsureSystemHostUser).toHaveBeenCalled();
      expect(mockCreateSpace).toHaveBeenCalledWith({
        title: 'The big game',
        description: null,
        tags: [],
        hostId: 'did:rabble:system',
        scheduledAt: null,
        language: 'en',
      });
      // No reopen/startNow/calendar-publish machinery runs for it.
      expect(mockPublishCalendarEvent).not.toHaveBeenCalled();
      expect(mockEnqueuePushEvent).not.toHaveBeenCalled();
    });

    it('rejects combining hostless with startNow', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({
        did: 'did:plc:admin',
        handle: 'owner.bsky.social',
      });
      mockIsAdmin.mockReturnValue(true);

      const { POST } = await import('@/app/api/spaces/route');
      const req = new NextRequest('http://localhost/api/spaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'The big game', hostless: true, startNow: true }),
      });
      const res = await POST(req);
      expect(res.status).toBe(400);
      expect(mockCreateSpace).not.toHaveBeenCalled();
    });
  });

  describe('per-hour create limit (issue #265)', () => {
    it('rejects a non-admin past the limit with 429', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({
        did: 'did:plc:host123',
        handle: 'alice.bsky.social',
      });
      mockSpaceCount.mockResolvedValueOnce(2);

      const { POST } = await import('@/app/api/spaces/route');
      const req = new NextRequest('http://localhost/api/spaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'One too many' }),
      });
      const res = await POST(req);
      expect(res.status).toBe(429);
      const body = await res.json();
      expect(body.error).toBe('rate_limited');
      expect(mockCreateSpace).not.toHaveBeenCalled();
    });

    it('does not rate-limit an admin', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({
        did: 'did:plc:admin',
        handle: 'owner.bsky.social',
      });
      mockIsAdmin.mockReturnValue(true);
      mockSpaceCount.mockResolvedValueOnce(99);
      mockCreateSpace.mockResolvedValueOnce(makeSpaceRow({ title: 'Still fine' }));

      const { POST } = await import('@/app/api/spaces/route');
      const req = new NextRequest('http://localhost/api/spaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Still fine' }),
      });
      const res = await POST(req);
      expect(res.status).toBe(201);
      expect(mockSpaceCount).not.toHaveBeenCalled();
    });

    it('does not count toward the limit when reopening an existing show', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({
        did: 'did:plc:host123',
        handle: 'alice.bsky.social',
      });
      mockFindDefaultHostedSpace.mockResolvedValueOnce(makeSpaceRow({ id: 'sp1', isDefaultTitled: true }));
      mockReopenSpace.mockResolvedValueOnce(makeSpaceRow({ id: 'sp1' }));
      mockCreateHostToken.mockResolvedValueOnce({
        token: 't',
        wsUrl: 'wss://x',
        roomName: 'space-sp1',
        identity: 'did:plc:host123',
      });

      const { POST } = await import('@/app/api/spaces/route');
      const req = new NextRequest('http://localhost/api/spaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ startNow: true }),
      });
      const res = await POST(req);
      expect(res.status).toBe(201);
      expect(mockSpaceCount).not.toHaveBeenCalled();
      expect(mockCreateSpace).not.toHaveBeenCalled();
    });
  });

  describe('host eligibility (issue #475)', () => {
    beforeEach(() => {
      mockGetCurrentUser.mockResolvedValue({
        did: 'did:plc:host123',
        handle: 'alice.bsky.social',
      });
    });

    it('refuses a non-admin below the thresholds with 403 host_ineligible', async () => {
      mockCheckHostEligibility.mockResolvedValueOnce({ eligible: false, followers: 42, follows: 18 });

      const { POST } = await import('@/app/api/spaces/route');
      const req = new NextRequest('http://localhost/api/spaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Not allowed' }),
      });
      const res = await POST(req);
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.error).toBe('host_ineligible');
      expect(body.followers).toBe(42);
      expect(body.follows).toBe(18);
      expect(body.minFollowers).toBe(100);
      expect(body.minFollows).toBe(20);
      expect(body.message).toBe(
        'Hosting needs 100 followers and 20 follows on Bluesky; you have 42 and 18.'
      );
      expect(mockCreateSpace).not.toHaveBeenCalled();
    });

    it('marks the 403 body "unknown" when the refusal came from a failed lookup, not real counts', async () => {
      mockCheckHostEligibility.mockResolvedValueOnce({
        eligible: false,
        followers: 0,
        follows: 0,
        unknown: true,
      });

      const { POST } = await import('@/app/api/spaces/route');
      const req = new NextRequest('http://localhost/api/spaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Not allowed' }),
      });
      const res = await POST(req);
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.unknown).toBe(true);
      expect(mockCreateSpace).not.toHaveBeenCalled();
    });

    it('creates the space for an eligible host', async () => {
      mockCheckHostEligibility.mockResolvedValueOnce({ eligible: true, followers: 150, follows: 40 });
      // Pin this explicitly: an earlier describe block's `mockResolvedValueOnce`
      // on the admin's never-taken count branch can otherwise leak into
      // whichever later test is first to actually call prisma.space.count.
      mockSpaceCount.mockReset().mockResolvedValue(0);
      mockCreateSpace.mockResolvedValueOnce(makeSpaceRow({ title: 'Allowed' }));

      const { POST } = await import('@/app/api/spaces/route');
      const req = new NextRequest('http://localhost/api/spaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Allowed' }),
      });
      const res = await POST(req);
      expect(res.status).toBe(201);
    });

    it('does not gate the admin-only hostless flow on the caller eligibility check', async () => {
      mockIsAdmin.mockReturnValue(true);
      mockEnsureSystemHostUser.mockResolvedValueOnce(undefined);
      mockCreateSpace.mockResolvedValueOnce(makeSpaceRow({ title: 'Placeholder', hostId: 'did:rabble:system' }));

      const { POST } = await import('@/app/api/spaces/route');
      const req = new NextRequest('http://localhost/api/spaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Placeholder', hostless: true }),
      });
      const res = await POST(req);
      expect(res.status).toBe(201);
      expect(mockCheckHostEligibility).not.toHaveBeenCalled();
    });
  });
});

describe('GET /api/spaces/[id]', () => {
  it('returns the space when found by id', async () => {
    mockGetSpaceById.mockResolvedValueOnce(makeSpaceRow());
    mockGetSpaceBySlug.mockResolvedValueOnce(null);

    const { GET } = await import('@/app/api/spaces/[id]/route');
    const res = await GET(
      new NextRequest('http://localhost/api/spaces/sp1'),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.space.id).toBe('sp1');
    expect(mockGetSpaceById).toHaveBeenCalledWith('sp1');
  });

  it('attaches the show recording list for the show view (issue #965)', async () => {
    mockGetSpaceById.mockResolvedValueOnce(makeSpaceRow());
    mockGetAvailableRecordingsForSpaces.mockResolvedValueOnce(
      new Map([
        [
          'sp1',
          [
            {
              id: 'rec1',
              spaceId: 'sp1',
              egressId: 'eg1',
              status: 'available',
              startedAt: new Date('2026-11-07T00:00:00Z'),
              endedAt: new Date('2026-11-07T00:40:30Z'),
              expiresAt: new Date('2026-12-07T00:00:00Z'),
              s3Key: 'k',
              s3Bucket: 'b',
              contentType: 'audio/mp4',
              sizeBytes: 1234,
              downloadUrl: null,
              hostDid: 'did:plc:host123',
              published: true,
              publishedAt: null,
              pdsUploadStatus: null,
              pdsBlobCid: null,
              pdsSharedRecordUri: null,
              pdsRecordUri: null,
              pdsUploadError: null,
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ],
        ],
      ])
    );

    const { GET } = await import('@/app/api/spaces/[id]/route');
    const res = await GET(new NextRequest('http://localhost/api/spaces/sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(mockGetAvailableRecordingsForSpaces).toHaveBeenCalledWith(['sp1']);
    expect(body.space.recordings).toEqual([
      {
        recordingId: 'rec1',
        audioUrl: '/api/recordings/rec1/audio',
        contentType: 'audio/mp4',
        startedAt: '2026-11-07T00:00:00.000Z',
        endedAt: '2026-11-07T00:40:30.000Z',
        // recordingDurationSeconds is stubbed out in this file's recording
        // mock, so the duration comes back null here.
        durationSeconds: null,
        sizeBytes: 1234,
        published: true,
      },
    ]);
  });

  it('falls back to slug lookup and returns 404 if missing', async () => {
    mockGetSpaceById.mockResolvedValueOnce(null);
    mockGetSpaceBySlug.mockResolvedValueOnce(null);

    const { GET } = await import('@/app/api/spaces/[id]/route');
    const res = await GET(
      new NextRequest('http://localhost/api/spaces/missing'),
      { params: Promise.resolve({ id: 'missing' }) }
    );
    expect(res.status).toBe(404);
    expect(mockGetSpaceById).toHaveBeenCalledWith('missing');
    expect(mockGetSpaceBySlug).toHaveBeenCalledWith('missing');
  });

  describe('inviteDids (issue #331)', () => {
    it('fetches the invite allowlist for the host of an "invited" show', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:host123', handle: 'alice.bsky.social' });
      mockGetSpaceById.mockResolvedValueOnce(makeSpaceRow({ audience: 'invited' }));
      mockListShowInvites.mockResolvedValueOnce([{ did: 'did:plc:friend', handle: null }]);

      const { GET } = await import('@/app/api/spaces/[id]/route');
      await GET(new NextRequest('http://localhost/api/spaces/sp1'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      expect(mockListShowInvites).toHaveBeenCalledWith('sp1');
      expect(mockToPublicSpace).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
        inviteDids: [{ did: 'did:plc:friend', handle: null }],
      });
    });

    it('never fetches the allowlist for a non-host viewer', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:someone-else', handle: 'bob.bsky.social' });
      mockGetSpaceById.mockResolvedValueOnce(makeSpaceRow({ audience: 'invited' }));

      const { GET } = await import('@/app/api/spaces/[id]/route');
      await GET(new NextRequest('http://localhost/api/spaces/sp1'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      expect(mockListShowInvites).not.toHaveBeenCalled();
    });
  });

  describe('a blocked listener (issue #687)', () => {
    beforeEach(() => {
      mockGetSpaceById.mockResolvedValue(makeSpaceRow({ audience: 'followers' }));
      mockCanJoinRestrictedSpace.mockResolvedValue(true);
    });

    it('404s a viewer the host blocked even though they still clear the audience gate', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:blocked', handle: 'bob.bsky.social' });
      mockIsBlocked.mockResolvedValueOnce(true);

      const { GET } = await import('@/app/api/spaces/[id]/route');
      const res = await GET(new NextRequest('http://localhost/api/spaces/sp1'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      expect(res.status).toBe(404);
      expect(mockCanJoinRestrictedSpace).not.toHaveBeenCalled();
    });

    it('still allows an unblocked viewer who clears the gate', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:carol', handle: 'carol.bsky.social' });

      const { GET } = await import('@/app/api/spaces/[id]/route');
      const res = await GET(new NextRequest('http://localhost/api/spaces/sp1'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      expect(res.status).toBe(200);
    });

    it('never checks the host against their own block list', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:host123', handle: 'alice.bsky.social' });

      const { GET } = await import('@/app/api/spaces/[id]/route');
      const res = await GET(new NextRequest('http://localhost/api/spaces/sp1'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      expect(res.status).toBe(200);
      expect(mockIsBlocked).not.toHaveBeenCalled();
    });
  });

  describe('hostCanRecord (issue #481)', () => {
    it('tells the host their plan records shows', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:host123', handle: 'alice.bsky.social' });
      mockGetSpaceById.mockResolvedValueOnce(makeSpaceRow());
      mockLimitsFor.mockResolvedValueOnce({ canRecord: true });

      const { GET } = await import('@/app/api/spaces/[id]/route');
      const res = await GET(new NextRequest('http://localhost/api/spaces/sp1'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      const body = await res.json();
      expect(body.space.hostCanRecord).toBe(true);
    });

    it('tells the host their Free plan does not record shows', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:host123', handle: 'alice.bsky.social' });
      mockGetSpaceById.mockResolvedValueOnce(makeSpaceRow());
      mockLimitsFor.mockResolvedValueOnce({ canRecord: false });

      const { GET } = await import('@/app/api/spaces/[id]/route');
      const res = await GET(new NextRequest('http://localhost/api/spaces/sp1'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      const body = await res.json();
      expect(body.space.hostCanRecord).toBe(false);
    });

    it('is absent for a non-host viewer', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:someone-else', handle: 'bob.bsky.social' });
      mockGetSpaceById.mockResolvedValueOnce(makeSpaceRow({ audience: 'public' }));

      const { GET } = await import('@/app/api/spaces/[id]/route');
      const res = await GET(new NextRequest('http://localhost/api/spaces/sp1'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      const body = await res.json();
      expect(body.space.hostCanRecord).toBeUndefined();
      expect(mockLimitsFor).not.toHaveBeenCalled();
    });
  });

  describe('coHosts (issue #754)', () => {
    it('attaches the accepted co-hosts so the apps can recognise a co-host off air', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:cohost1', handle: 'cohost1.bsky.social' });
      mockGetSpaceById.mockResolvedValueOnce(makeSpaceRow());
      mockShowHostFindMany.mockResolvedValueOnce([
        {
          spaceId: 'sp1',
          did: 'did:plc:cohost1',
          handle: 'cohost1.bsky.social',
          status: 'accepted',
          invitedBy: 'did:plc:host123',
          createdAt: new Date('2025-01-01T00:00:00Z'),
          respondedAt: new Date('2025-01-01T00:00:00Z'),
        },
      ]);

      const { GET } = await import('@/app/api/spaces/[id]/route');
      const res = await GET(new NextRequest('http://localhost/api/spaces/sp1'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      const body = await res.json();
      // The co-host is not the owner, yet the accepted co-hosts are still
      // attached so a mobile client can recognise them as a host off air.
      expect(body.space.coHosts).toEqual([
        {
          did: 'did:plc:cohost1',
          handle: 'cohost1.bsky.social',
          displayName: null,
          avatarUrl: null,
          planBadge: null,
        },
      ]);
    });

    it('returns an empty list when the show has no accepted co-hosts', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:someone-else', handle: 'bob.bsky.social' });
      mockGetSpaceById.mockResolvedValueOnce(makeSpaceRow());
      mockShowHostFindMany.mockResolvedValueOnce([]);

      const { GET } = await import('@/app/api/spaces/[id]/route');
      const res = await GET(new NextRequest('http://localhost/api/spaces/sp1'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      const body = await res.json();
      expect(body.space.coHosts).toEqual([]);
    });
  });
});
