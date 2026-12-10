// tests/api/join.test.ts
//
// Exercises POST /api/spaces/[id]/join with mocked session, spaces, and
// livekit modules.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { makeSpace } from '../helpers/factories';
import { jsonRequest } from '../helpers/request';
import { mockSession, prismaStub } from '../helpers/mocks';
import { ANONYMOUS_LISTEN_BUDGET_SECONDS } from '@/lib/anon-listen-limit';
import { identityForSecret } from '@/lib/anonymous';
import type { ListenLimitStatus } from '@/lib/listen-limit';

// The route is imported dynamically inside each test below, so these
// vi.mock factories run lazily at test time and can call the
// tests/helpers/mocks builders directly.
const mockGetCurrentUser = mockSession();
const prisma = prismaStub({
  user: ['findUnique'],
  subscription: ['findMany'],
  // isShowHost (issue #682) consults the ShowHost table for non-owners; no
  // co-hosts exist in these fixtures, so the row is always absent.
  showHost: ['findUnique'],
});

const {
  mockGetSpaceById,
  mockGetSpaceBySlug,
  mockCreateRoom,
  mockGenerateToken,
  mockGetLiveKitClient,
  mockGetIceServers,
  mockIsBlocked,
  mockIsSpeaker,
  mockListActiveSpeakers,
  mockCanJoinRestrictedSpace,
  mockGetRoomListenerCheck,
  mockGetOpenSession,
  mockGetListenWindowUsage,
  mockListenLimitStatusFor,
  mockRecordPlanLimitEvent,
} = vi.hoisted(() => ({
  mockGetSpaceById: vi.fn(),
  mockGetSpaceBySlug: vi.fn(),
  mockCreateRoom: vi.fn(),
  mockGenerateToken: vi.fn(),
  mockGetLiveKitClient: vi.fn(),
  mockGetIceServers: vi.fn(),
  mockIsBlocked: vi.fn(async () => false),
  mockIsSpeaker: vi.fn(async () => false),
  mockListActiveSpeakers: vi.fn(async (): Promise<string[]> => []),
  mockCanJoinRestrictedSpace: vi.fn(async () => true),
  mockGetRoomListenerCheck: vi.fn(
    async (): Promise<{ listenerCount: number; alreadyPresent: boolean } | null> => ({
      listenerCount: 0,
      alreadyPresent: false,
    })
  ),
  mockGetOpenSession: vi.fn(async (): Promise<{ startedAt: Date } | null> => null),
  mockGetListenWindowUsage: vi.fn(
    async (): Promise<{ secondsUsed: number; oldestJoinedAt: Date | null }> => ({
      secondsUsed: 0,
      oldestJoinedAt: null,
    })
  ),
  mockListenLimitStatusFor: vi.fn(
    async (): Promise<ListenLimitStatus> => ({
      limitSeconds: null,
      secondsUsed: 0,
      secondsLeft: null,
      overLimit: false,
      overBySeconds: 0,
      resetsAt: null,
      plan: 'free',
    })
  ),
  mockRecordPlanLimitEvent: vi.fn(async () => undefined),
}));

vi.mock('@/lib/listen-limit', () => ({
  listenLimitStatusFor: mockListenLimitStatusFor,
  BACKSTOP_GRACE_SECONDS: 5 * 60,
  ttlSecondsFor: (secondsLeft: number) => Math.min(60 * 60, secondsLeft + 5 * 60),
}));

vi.mock('@/lib/plan-limit-events', () => ({
  recordPlanLimitEvent: mockRecordPlanLimitEvent,
}));

vi.mock('@/lib/stage', () => ({
  isBlocked: mockIsBlocked,
  isSpeaker: mockIsSpeaker,
  listActiveSpeakers: mockListActiveSpeakers,
}));

vi.mock('@/lib/audience', () => ({
  canJoinRestrictedSpace: mockCanJoinRestrictedSpace,
  isRestrictedAudience: (audience: string) => audience !== 'public',
}));

vi.mock('@/lib/metrics', () => ({
  startShowSession: vi.fn(async () => undefined),
  endShowSession: vi.fn(async () => undefined),
  recordJoin: vi.fn(async () => undefined),
  recordLeave: vi.fn(async () => undefined),
  recordStageChange: vi.fn(async () => undefined),
  getOpenSession: mockGetOpenSession,
  getListenWindowUsage: mockGetListenWindowUsage,
}));

vi.mock('@/lib/turn', () => ({
  getIceServers: mockGetIceServers,
}));

vi.mock('@/lib/session', () => ({
  getCurrentUser: mockGetCurrentUser,
}));

vi.mock('@/lib/db', () => ({ prisma }));

vi.mock('@/lib/spaces', () => ({
  getSpaceById: mockGetSpaceById,
  getSpaceBySlug: mockGetSpaceBySlug,
  resolveSpace: async (id: string) => (await mockGetSpaceById(id)) ?? (await mockGetSpaceBySlug(id)),
}));

vi.mock('@/lib/livekit', () => ({
  createRoom: mockCreateRoom,
  generateToken: mockGenerateToken,
  getLiveKitClient: mockGetLiveKitClient,
  getRoomListenerCheck: mockGetRoomListenerCheck,
  roomNameForSpace: (id: string) => `space-${id}`,
  LiveKitConfigError: class LiveKitConfigError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'LiveKitConfigError';
    }
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  mockCreateRoom.mockResolvedValue(undefined);
  mockGetLiveKitClient.mockReturnValue({});
  mockGenerateToken.mockResolvedValue({
    token: 'jwt.token.here',
    wsUrl: 'ws://livekit:7880',
  });
  prisma.user.findUnique.mockResolvedValue({
    displayName: 'Alice',
    avatarUrl: 'https://cdn.example/avatar.png',
  });
  prisma.subscription.findMany.mockResolvedValue([]);
  mockGetIceServers.mockResolvedValue(null);
});

describe('POST /api/spaces/[id]/join', () => {
  it('refuses a signed-in listener the host blocked from the show', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:blocked', handle: 'blocked.test' });
    mockGetSpaceById.mockResolvedValueOnce(makeSpace());
    mockIsBlocked.mockResolvedValueOnce(true);
    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    // 404, not 403: a blocked listener must not be able to confirm the show
    // exists (issue #778).
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe('not_found');
    expect(mockIsBlocked).toHaveBeenCalledWith('sp1', 'did:plc:blocked');
    expect(mockGenerateToken).not.toHaveBeenCalled();
  });

  it('omits iceServers when no TURN relay is configured', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(null);
    mockGetSpaceById.mockResolvedValueOnce(makeSpace());
    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect('iceServers' in body).toBe(false);
    expect(mockGetIceServers).toHaveBeenCalledTimes(1);
  });

  it('returns per-join TURN credentials when the relay is configured', async () => {
    const iceServers = [
      { urls: ['stun:stun.cloudflare.com:3478'] },
      {
        urls: ['turns:turn.cloudflare.com:443?transport=tcp'],
        username: 'u',
        credential: 'p',
      },
    ];
    mockGetIceServers.mockResolvedValueOnce(iceServers);
    mockGetCurrentUser.mockResolvedValueOnce(null);
    mockGetSpaceById.mockResolvedValueOnce(makeSpace());
    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.iceServers).toEqual(iceServers);
    expect(body.token).toBe('jwt.token.here');
  });

  it('still joins when the TURN credential request fails', async () => {
    mockGetIceServers.mockRejectedValueOnce(new Error('cloudflare down'));
    mockGetCurrentUser.mockResolvedValueOnce(null);
    mockGetSpaceById.mockResolvedValueOnce(makeSpace());
    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.token).toBe('jwt.token.here');
    expect('iceServers' in body).toBe(false);
  });

  it('issues an anonymous listen-only token without a session', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(null);
    mockGetSpaceById.mockResolvedValueOnce(makeSpace());
    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const req = jsonRequest('POST', 'http://localhost/api/spaces/sp1/join');
    const res = await POST(req, {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.anonymous).toBe(true);
    expect(body.role).toBe('audience');
    expect(body.identity).toMatch(/^anon:/);
    expect(body.handle).toBe('');
    expect(body.displayName).toBeNull();
    expect(mockCreateRoom).toHaveBeenCalledWith('sp1');
    expect(mockGenerateToken).toHaveBeenCalledWith(
      expect.objectContaining({
        role: 'audience',
        name: 'Listener',
        identity: expect.stringMatching(/^anon:/),
      })
    );
    // No *profile* lookup for anonymous listeners — the only
    // prisma.user.findUnique call is showLimitsFor's own, for the host's
    // row (issue #476), never the caller's.
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { did: 'did:plc:host123' } })
    );
  });

  it('reuses the anonymous identity derived from the rabble_anon_id cookie, and sets it back', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(null);
    mockGetSpaceById.mockResolvedValueOnce(makeSpace());
    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const req = new NextRequest('http://localhost/api/spaces/sp1/join', { method: 'POST' });
    const secret = '0123456789abcdef0123456789abcdef';
    req.cookies.set('rabble_anon_id', secret);
    const res = await POST(req, { params: Promise.resolve({ id: 'sp1' }) });
    const body = await res.json();
    // The identity is a one-way hash of the cookie secret, not the secret
    // itself (issue #874).
    expect(body.identity).toBe('anon:3eb1bd439947eb762998e566ccc2e099c791118b2f40579cc4f7da2b5061b7f9');
    expect(res.cookies.get('rabble_anon_id')?.value).toBe(secret);
  });

  it('ignores a malformed rabble_anon_id cookie and mints a fresh identity', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(null);
    mockGetSpaceById.mockResolvedValueOnce(makeSpace());
    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const req = new NextRequest('http://localhost/api/spaces/sp1/join', { method: 'POST' });
    req.cookies.set('rabble_anon_id', 'not-an-anon-id');
    const res = await POST(req, { params: Promise.resolve({ id: 'sp1' }) });
    const body = await res.json();
    expect(body.identity).toMatch(/^anon:/);
    expect(body.identity).not.toBe('not-an-anon-id');
  });

  it('sets a fresh rabble_anon_id cookie when the caller sent none', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(null);
    mockGetSpaceById.mockResolvedValueOnce(makeSpace());
    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    const body = await res.json();
    // The cookie holds the secret, not the identity: the identity is a
    // one-way hash of it (issue #874).
    const secret = res.cookies.get('rabble_anon_id')?.value;
    expect(secret).toMatch(/^[0-9a-f]{32}$/);
    expect(body.identity).toBe(await identityForSecret(secret!));
  });

  it('never grants host to an anonymous caller even if the host DID were guessable', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(null);
    mockGetSpaceById.mockResolvedValueOnce(makeSpace({ hostId: 'anon:spoof' }));
    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    const body = await res.json();
    expect(body.role).toBe('audience');
    expect(body.anonymous).toBe(true);
  });

  describe('the anonymous listening budget (issue #865)', () => {
    it('admits a fresh guest and reports the full five-minute budget', async () => {
      mockGetCurrentUser.mockResolvedValueOnce(null);
      mockGetSpaceById.mockResolvedValueOnce(makeSpace());
      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.anonymousSecondsLeft).toBe(ANONYMOUS_LISTEN_BUDGET_SECONDS);
      expect(mockGenerateToken).toHaveBeenCalled();
    });

    it('refuses a guest whose budget is used up, and mints no token', async () => {
      mockGetCurrentUser.mockResolvedValueOnce(null);
      mockGetSpaceById.mockResolvedValueOnce(makeSpace());
      mockGetListenWindowUsage.mockResolvedValueOnce({
        secondsUsed: ANONYMOUS_LISTEN_BUDGET_SECONDS,
        oldestJoinedAt: null,
      });
      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const req = new NextRequest('http://localhost/api/spaces/sp1/join', { method: 'POST' });
      req.cookies.set('rabble_anon_id', 'anon:spent');
      const res = await POST(req, { params: Promise.resolve({ id: 'sp1' }) });
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.error).toBe('anonymous_limit');
      expect(mockGenerateToken).not.toHaveBeenCalled();
    });

    it('counts the budget across shows: time spent elsewhere reduces what is left here', async () => {
      mockGetCurrentUser.mockResolvedValueOnce(null);
      mockGetSpaceById.mockResolvedValueOnce(makeSpace());
      // Four minutes already spent on another show leave one minute here:
      // the budget belongs to the identity, not to this show.
      mockGetListenWindowUsage.mockResolvedValueOnce({
        secondsUsed: 4 * 60,
        oldestJoinedAt: new Date('2026-12-04T11:56:00Z'),
      });
      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      expect(res.status).toBe(200);
      expect((await res.json()).anonymousSecondsLeft).toBe(60);
    });

    it('caps the token TTL at the remaining budget plus the backstop grace', async () => {
      mockGetCurrentUser.mockResolvedValueOnce(null);
      mockGetSpaceById.mockResolvedValueOnce(makeSpace());
      mockGetListenWindowUsage.mockResolvedValueOnce({
        secondsUsed: 4 * 60,
        oldestJoinedAt: null,
      });
      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      expect(res.status).toBe(200);
      // 60 seconds of budget left + the 5-minute backstop grace
      // (BACKSTOP_GRACE_SECONDS in src/lib/listen-limit.ts).
      expect(mockGenerateToken).toHaveBeenCalledWith(
        expect.objectContaining({ ttlSeconds: 60 + 5 * 60 })
      );
    });

    it('never applies the budget to a signed-in listener', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({
        did: 'did:plc:listener',
        handle: 'listener.bsky.social',
      });
      mockGetSpaceById.mockResolvedValueOnce(makeSpace());
      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      expect(res.status).toBe(200);
      expect((await res.json()).anonymousSecondsLeft).toBeNull();
      expect(mockGetListenWindowUsage).not.toHaveBeenCalled();
    });
  });

  it('returns 404 when the space does not exist', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockGetSpaceById.mockResolvedValueOnce(null);
    mockGetSpaceBySlug.mockResolvedValueOnce(null);

    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const req = jsonRequest('POST', 'http://localhost/api/spaces/missing/join');
    const res = await POST(req, {
      params: Promise.resolve({ id: 'missing' }),
    });
    expect(res.status).toBe(404);
    expect(mockCreateRoom).not.toHaveBeenCalled();
  });

  it('issues a host token when the session DID matches the hostId', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockGetSpaceById.mockResolvedValueOnce(makeSpace());

    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const req = jsonRequest('POST', 'http://localhost/api/spaces/sp1/join');
    const res = await POST(req, {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      token: 'jwt.token.here',
      wsUrl: 'ws://livekit:7880',
      role: 'host',
      roomName: 'space-sp1',
      identity: 'did:plc:host123',
      handle: 'alice.bsky.social',
      displayName: 'Alice',
      avatarUrl: 'https://cdn.example/avatar.png',
    });
    expect(mockCreateRoom).toHaveBeenCalledWith('sp1');
    expect(mockGenerateToken).toHaveBeenCalledWith({
      room: 'space-sp1',
      identity: 'did:plc:host123',
      role: 'host',
      name: 'alice.bsky.social',
      canSubscribe: true,
    });
    // One row, two jobs: the header label and the caller's plan ring, so
    // the join path doesn't read the same user twice (issue #585).
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { did: 'did:plc:host123' },
      select: {
        displayName: true,
        avatarUrl: true,
        handle: true,
        giftPlan: true,
        giftPlanUntil: true,
      },
    });
  });

  it("carries the host's plan and stage cap (issue #485)", async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockGetSpaceById.mockResolvedValueOnce(makeSpace());

    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const req = jsonRequest('POST', 'http://localhost/api/spaces/sp1/join');
    const res = await POST(req, { params: Promise.resolve({ id: 'sp1' }) });
    const body = await res.json();
    // No row for the host (the default prisma stub) resolves to Free.
    expect(body).toMatchObject({ maxStageSize: 3, hostPlan: 'free' });
  });

  it('does not send the host plan to a non-host listener (issue #529)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:listener',
      handle: 'bob.bsky.social',
    });
    mockGetSpaceById.mockResolvedValueOnce(makeSpace());

    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const req = jsonRequest('POST', 'http://localhost/api/spaces/sp1/join');
    const res = await POST(req, { params: Promise.resolve({ id: 'sp1' }) });
    const body = await res.json();
    expect(body.hostPlan).toBeUndefined();
    expect(body.maxStageSize).toBeUndefined();
  });

  it('does not send the host plan to an anonymous listener (issue #529)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(null);
    mockGetSpaceById.mockResolvedValueOnce(makeSpace());

    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const req = jsonRequest('POST', 'http://localhost/api/spaces/sp1/join');
    const res = await POST(req, { params: Promise.resolve({ id: 'sp1' }) });
    const body = await res.json();
    expect(body.hostPlan).toBeUndefined();
    expect(body.maxStageSize).toBeUndefined();
  });

  // Issue #585: the caller's own ring, for the local tile the room draws
  // from this response rather than from /api/users.
  describe('planBadge', () => {
    it("carries the caller's own badge", async () => {
      mockGetCurrentUser.mockResolvedValueOnce({
        did: 'did:plc:listener',
        handle: 'bob.bsky.social',
      });
      mockGetSpaceById.mockResolvedValueOnce(makeSpace());
      // Keyed by did, not by call order: the route reads the host's row for
      // the show's limits before it reads the caller's own.
      prisma.user.findUnique.mockImplementation(
        async ({ where }: { where: { did: string } }) =>
          where.did === 'did:plc:listener'
            ? { handle: 'bob.bsky.social', displayName: 'Bob', avatarUrl: null, giftPlan: 'pro', giftPlanUntil: null }
            : null
      );

      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const req = jsonRequest('POST', 'http://localhost/api/spaces/sp1/join');
      const res = await POST(req, { params: Promise.resolve({ id: 'sp1' }) });
      expect((await res.json()).planBadge).toBe('producer');
    });

    // Issue #585, and the half of #529 the ring must not reopen: this route
    // is a third place the badge is resolved, beside `planBadgeFor` and
    // `planBadgesFor`. If it ever disagrees with them a subscriber is ringed
    // on one surface and bare on another — a display bug for a subscriber,
    // but for an admin holding no paid plan it is the cross-surface
    // difference that identifies them. These two pin this surface's own
    // answer, the same pair tests/lib/plans.test.ts pins for the helper.
    it('reads an active subscription the caller has no gift for', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({
        did: 'did:plc:listener',
        handle: 'bob.bsky.social',
      });
      mockGetSpaceById.mockResolvedValueOnce(makeSpace());
      prisma.user.findUnique.mockImplementation(
        async ({ where }: { where: { did: string } }) =>
          where.did === 'did:plc:listener'
            ? { handle: 'bob.bsky.social', displayName: 'Bob', avatarUrl: null, giftPlan: null, giftPlanUntil: null }
            : null
      );
      prisma.subscription.findMany.mockResolvedValue([{ plan: 'plus' }]);

      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const req = jsonRequest('POST', 'http://localhost/api/spaces/sp1/join');
      const res = await POST(req, { params: Promise.resolve({ id: 'sp1' }) });
      expect((await res.json()).planBadge).toBe('dj');
    });

    it('rings a platform admin exactly as it rings a Pro subscriber', async () => {
      // Identical output, so no avatar anywhere reveals who is on the
      // ADMIN_DIDS allowlist — and identical to what the other two
      // resolvers answer for the same person.
      const previous = process.env.ADMIN_DIDS;
      process.env.ADMIN_DIDS = 'did:plc:listener';
      try {
        mockGetCurrentUser.mockResolvedValueOnce({
          did: 'did:plc:listener',
          handle: 'bob.bsky.social',
        });
        mockGetSpaceById.mockResolvedValueOnce(makeSpace());
        prisma.user.findUnique.mockImplementation(
          async ({ where }: { where: { did: string } }) =>
            where.did === 'did:plc:listener'
              ? { handle: 'bob.bsky.social', displayName: 'Bob', avatarUrl: null, giftPlan: null, giftPlanUntil: null }
              : null
        );
        // No gift, no subscription: the ring can only come from the tier.
        prisma.subscription.findMany.mockResolvedValue([]);

        const { POST } = await import('@/app/api/spaces/[id]/join/route');
        const req = jsonRequest('POST', 'http://localhost/api/spaces/sp1/join');
        const res = await POST(req, { params: Promise.resolve({ id: 'sp1' }) });
        expect((await res.json()).planBadge).toBe('producer');
      } finally {
        if (previous === undefined) delete process.env.ADMIN_DIDS;
        else process.env.ADMIN_DIDS = previous;
      }
    });

    it('is null for a Pirate caller', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({
        did: 'did:plc:listener',
        handle: 'bob.bsky.social',
      });
      mockGetSpaceById.mockResolvedValueOnce(makeSpace());

      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const req = jsonRequest('POST', 'http://localhost/api/spaces/sp1/join');
      const res = await POST(req, { params: Promise.resolve({ id: 'sp1' }) });
      expect((await res.json()).planBadge).toBeNull();
    });

    it('is null for an anonymous listener, who has no account to read', async () => {
      mockGetCurrentUser.mockResolvedValueOnce(null);
      mockGetSpaceById.mockResolvedValueOnce(makeSpace());

      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const req = jsonRequest('POST', 'http://localhost/api/spaces/sp1/join');
      const res = await POST(req, { params: Promise.resolve({ id: 'sp1' }) });
      const body = await res.json();
      expect(body.anonymous).toBe(true);
      expect(body.planBadge).toBeNull();
    });

    it("is the caller's own, never the host's", async () => {
      // A Pirate listener in a Producer's show still gets null: the host's
      // ring travels on the show payload's PublicHost, not here.
      mockGetCurrentUser.mockResolvedValueOnce({
        did: 'did:plc:listener',
        handle: 'bob.bsky.social',
      });
      mockGetSpaceById.mockResolvedValueOnce(makeSpace());
      prisma.user.findUnique.mockImplementation(
        async ({ where }: { where: { did: string } }) =>
          where.did === 'did:plc:listener'
            ? { handle: 'bob.bsky.social', displayName: 'Bob', avatarUrl: null, giftPlan: null, giftPlanUntil: null }
            : null
      );

      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const req = jsonRequest('POST', 'http://localhost/api/spaces/sp1/join');
      const res = await POST(req, { params: Promise.resolve({ id: 'sp1' }) });
      const body = await res.json();
      expect(body.planBadge).toBeNull();
      // And still nothing of the host's plan (issue #529 stands).
      expect(body.hostPlan).toBeUndefined();
      expect(body.maxStageSize).toBeUndefined();
    });
  });

  it('issues an audience token for non-host users', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:listener',
      handle: 'bob.bsky.social',
    });
    mockGetSpaceById.mockResolvedValueOnce(makeSpace());

    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const req = jsonRequest('POST', 'http://localhost/api/spaces/sp1/join');
    const res = await POST(req, {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.role).toBe('audience');
    expect(body.identity).toBe('did:plc:listener');
    expect(body.handle).toBe('bob.bsky.social');
    // The fixture space is off air, so the listener may not subscribe yet.
    expect(mockGenerateToken).toHaveBeenCalledWith({
      room: 'space-sp1',
      identity: 'did:plc:listener',
      role: 'audience',
      name: 'bob.bsky.social',
      canSubscribe: false,
    });
    expect(body.onAir).toBe(false);
  });

  it('issues a speaker token to an active stage speaker who rejoins', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:guest',
      handle: 'carol.bsky.social',
    });
    mockGetSpaceById.mockResolvedValueOnce(makeSpace());
    mockListActiveSpeakers.mockResolvedValueOnce(['did:plc:guest']);
    mockIsSpeaker.mockResolvedValueOnce(true);

    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    // The room renders the stage from canPublish, which follows the token's
    // role: an audience token leaves a server-side speaker sitting in the
    // audience list while the roster still counts them on stage.
    expect(body.role).toBe('speaker');
    expect(mockGenerateToken).toHaveBeenCalledWith(
      expect.objectContaining({ identity: 'did:plc:guest', role: 'speaker' })
    );
  });

  it('lets the audience subscribe once the show is on air', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:listener',
      handle: 'bob.bsky.social',
    });
    mockGetSpaceById.mockResolvedValueOnce(makeSpace({ isLive: true, status: 'live' }));

    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.onAir).toBe(true);
    expect(mockGenerateToken).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'audience', canSubscribe: true })
    );
  });

  it('includes the duration cap deadline once on air', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:listener',
      handle: 'bob.bsky.social',
    });
    mockGetSpaceById.mockResolvedValueOnce(makeSpace({ isLive: true, status: 'live' }));
    mockGetOpenSession.mockResolvedValueOnce({ startedAt: new Date('2026-12-04T12:00:00Z') });

    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.endsAt).toBe('2026-12-04T13:15:00.000Z');
  });

  it('is null off air, with no open session, or when the host is unlimited', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:listener', handle: 'bob.bsky.social' });
    mockGetSpaceById.mockResolvedValueOnce(makeSpace());
    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect((await res.json()).endsAt).toBeNull();
  });

  describe('the listener cap (issue #476)', () => {
    it('refuses a new listener once the room is at the default cap, and records it against the host (issue #727)', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:listener', handle: 'bob.bsky.social' });
      mockGetSpaceById.mockResolvedValueOnce(makeSpace());
      mockGetRoomListenerCheck.mockResolvedValueOnce({ listenerCount: 100, alreadyPresent: false });

      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe('show_full');
      expect(mockGenerateToken).not.toHaveBeenCalled();
      // The host's plan is responsible for this cap, not the refused listener's.
      expect(mockRecordPlanLimitEvent).toHaveBeenCalledWith({
        kind: 'listener_cap',
        subjectDid: 'did:plc:host123',
        plan: 'free',
        spaceId: 'sp1',
      });
    });

    it('always readmits a listener already in the room, even at the cap', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:listener', handle: 'bob.bsky.social' });
      mockGetSpaceById.mockResolvedValueOnce(makeSpace());
      mockGetRoomListenerCheck.mockResolvedValueOnce({ listenerCount: 100, alreadyPresent: true });

      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      expect(res.status).toBe(200);
    });

    it('fails open when LiveKit cannot be read', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:listener', handle: 'bob.bsky.social' });
      mockGetSpaceById.mockResolvedValueOnce(makeSpace());
      mockGetRoomListenerCheck.mockResolvedValueOnce(null);

      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      expect(res.status).toBe(200);
    });

    it('never checks the cap for the host or a stage speaker', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:host123', handle: 'alice.bsky.social' });
      mockGetSpaceById.mockResolvedValueOnce(makeSpace());

      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      expect(res.status).toBe(200);
      expect(mockGetRoomListenerCheck).not.toHaveBeenCalled();
    });
  });

  describe('the weekly listen limit (issue #480)', () => {
    it('refuses a Free listener who has used their 4 hours this week', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:listener', handle: 'bob.bsky.social' });
      mockGetSpaceById.mockResolvedValueOnce(makeSpace());
      mockListenLimitStatusFor.mockResolvedValueOnce({
        limitSeconds: 4 * 3600,
        secondsUsed: 4 * 3600 + 60,
        secondsLeft: 0,
        overLimit: true,
        overBySeconds: 60,
        resetsAt: new Date('2026-12-11T00:00:00Z'),
        plan: 'free',
      });

      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.error).toBe('weekly_listen_limit');
      expect(body.resetsAt).toBe('2026-12-11T00:00:00.000Z');
      expect(mockGenerateToken).not.toHaveBeenCalled();
      expect(mockListenLimitStatusFor).toHaveBeenCalledWith('did:plc:listener');
      // The refused listener's own plan is responsible for this limit (issue #727).
      expect(mockRecordPlanLimitEvent).toHaveBeenCalledWith({
        kind: 'listen',
        subjectDid: 'did:plc:listener',
        plan: 'free',
        spaceId: 'sp1',
      });
    });

    it('includes the seconds left for a listener still under the limit', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:listener', handle: 'bob.bsky.social' });
      mockGetSpaceById.mockResolvedValueOnce(makeSpace());
      mockListenLimitStatusFor.mockResolvedValueOnce({
        limitSeconds: 4 * 3600,
        secondsUsed: 3600,
        secondsLeft: 3 * 3600,
        overLimit: false,
        overBySeconds: 0,
        resetsAt: new Date('2026-12-08T00:00:00Z'),
        plan: 'free',
      });

      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.listenSecondsLeft).toBe(3 * 3600);
      expect(body.listenLimitResetsAt).toBe('2026-12-08T00:00:00.000Z');
    });

    it('caps the token TTL at the capped listener\'s remaining time plus the backstop grace', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:listener', handle: 'bob.bsky.social' });
      mockGetSpaceById.mockResolvedValueOnce(makeSpace());
      mockListenLimitStatusFor.mockResolvedValueOnce({
        limitSeconds: 4 * 3600,
        secondsUsed: 3 * 3600,
        secondsLeft: 30 * 60,
        overLimit: false,
        overBySeconds: 0,
        resetsAt: new Date('2026-12-08T00:00:00Z'),
        plan: 'free',
      });

      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      expect(res.status).toBe(200);
      // 30 minutes of listening left + the 5-minute backstop grace
      // (BACKSTOP_GRACE_SECONDS in src/lib/listen-limit.ts), capped at the
      // 1-hour token maximum.
      expect(mockGenerateToken).toHaveBeenCalledWith(
        expect.objectContaining({ ttlSeconds: 30 * 60 + 300 })
      );
    });

    it('caps the token TTL at the 1-hour maximum when plenty of listening time is left', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:listener', handle: 'bob.bsky.social' });
      mockGetSpaceById.mockResolvedValueOnce(makeSpace());
      mockListenLimitStatusFor.mockResolvedValueOnce({
        limitSeconds: 4 * 3600,
        secondsUsed: 3600,
        secondsLeft: 3 * 3600,
        overLimit: false,
        overBySeconds: 0,
        resetsAt: new Date('2026-12-08T00:00:00Z'),
        plan: 'free',
      });

      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      expect(res.status).toBe(200);
      // 3 hours left + the 5-minute grace exceeds the 1-hour token maximum,
      // so the Math.min caps it there instead.
      expect(mockGenerateToken).toHaveBeenCalledWith(
        expect.objectContaining({ ttlSeconds: 60 * 60 })
      );
    });

    it('is null for an unlimited plan', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:listener', handle: 'bob.bsky.social' });
      mockGetSpaceById.mockResolvedValueOnce(makeSpace());
      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      const body = await res.json();
      expect(body.listenSecondsLeft).toBeNull();
      expect(body.listenLimitResetsAt).toBeNull();
    });

    it('applies the same limit to an anonymous listener, by cookie identity', async () => {
      mockGetCurrentUser.mockResolvedValueOnce(null);
      mockGetSpaceById.mockResolvedValueOnce(makeSpace());
      mockListenLimitStatusFor.mockResolvedValueOnce({
        limitSeconds: 4 * 3600,
        secondsUsed: 4 * 3600 + 1,
        secondsLeft: 0,
        overLimit: true,
        overBySeconds: 1,
        resetsAt: null,
        plan: 'free',
      });
      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const req = new NextRequest('http://localhost/api/spaces/sp1/join', { method: 'POST' });
      const secret = 'fedcba9876543210fedcba9876543210';
      req.cookies.set('rabble_anon_id', secret);
      const res = await POST(req, { params: Promise.resolve({ id: 'sp1' }) });
      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe('weekly_listen_limit');
      expect(mockListenLimitStatusFor).toHaveBeenCalledWith(await identityForSecret(secret));
    });

    it('never checks or refuses the host or a stage speaker', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:host123', handle: 'alice.bsky.social' });
      mockGetSpaceById.mockResolvedValueOnce(makeSpace());
      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      expect(res.status).toBe(200);
      expect(mockListenLimitStatusFor).not.toHaveBeenCalled();
    });
  });

  it('falls back to slug lookup when id does not match', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockGetSpaceById.mockResolvedValueOnce(null);
    mockGetSpaceBySlug.mockResolvedValueOnce(makeSpace());

    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const req = jsonRequest('POST', 'http://localhost/api/spaces/my-room-abc12345/join');
    const res = await POST(req, {
      params: Promise.resolve({ id: 'my-room-abc12345' }),
    });
    expect(res.status).toBe(200);
    expect(mockGetSpaceBySlug).toHaveBeenCalledWith('my-room-abc12345');
  });

  it('returns 503 when createRoom throws', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
    });
    mockGetSpaceById.mockResolvedValueOnce(makeSpace());
    mockCreateRoom.mockRejectedValueOnce(new Error('connection refused'));

    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const req = jsonRequest('POST', 'http://localhost/api/spaces/sp1/join');
    const res = await POST(req, {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toBe('livekit_unavailable');
    expect(mockGenerateToken).not.toHaveBeenCalled();
  });

  describe('a restricted show (issue #331)', () => {
    it('refuses an anonymous listener outright, without checking the audience gate', async () => {
      mockGetCurrentUser.mockResolvedValueOnce(null);
      mockGetSpaceById.mockResolvedValueOnce(makeSpace({ audience: 'followers' }));

      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      // 404, not 403: a refused listener must not be able to confirm the
      // show exists (issue #778).
      expect(res.status).toBe(404);
      expect((await res.json()).error).toBe('not_found');
      expect(mockCanJoinRestrictedSpace).not.toHaveBeenCalled();
      expect(mockGenerateToken).not.toHaveBeenCalled();
    });

    it('refuses a signed-in listener who fails the audience gate', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:listener', handle: 'bob.test' });
      mockGetSpaceById.mockResolvedValueOnce(makeSpace({ audience: 'invited' }));
      mockCanJoinRestrictedSpace.mockResolvedValueOnce(false);

      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      // 404, not 403: a refused listener must not be able to confirm the
      // show exists (issue #778).
      expect(res.status).toBe(404);
      expect((await res.json()).error).toBe('not_found');
      expect(mockGenerateToken).not.toHaveBeenCalled();
    });

    it('admits a signed-in listener who clears the audience gate', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:listener', handle: 'bob.test' });
      mockGetSpaceById.mockResolvedValueOnce(makeSpace({ audience: 'invited' }));
      mockCanJoinRestrictedSpace.mockResolvedValueOnce(true);

      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      expect(res.status).toBe(200);
    });

    it('always admits the host, without checking the audience gate', async () => {
      mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:host123', handle: 'alice.bsky.social' });
      mockGetSpaceById.mockResolvedValueOnce(makeSpace({ audience: 'invited' }));

      const { POST } = await import('@/app/api/spaces/[id]/join/route');
      const res = await POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
        params: Promise.resolve({ id: 'sp1' }),
      });
      expect(res.status).toBe(200);
      expect(mockCanJoinRestrictedSpace).not.toHaveBeenCalled();
    });
  });
});
