// tests/api/stage.test.ts
//
// Exercises POST /api/spaces/[id]/stage with mocked session and stage
// service. Verifies authz + state transitions at the route boundary.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const {
  mockGetCurrentUser,
  mockInviteToStage,
  mockAcceptStageInvite,
  mockDeclineStageInvite,
  mockLeaveStage,
  mockRemoveFromStage,
  mockClaimHost,
  mockBlockFromSpace,
} = vi.hoisted(() => ({
  mockGetCurrentUser: vi.fn(),
  mockInviteToStage: vi.fn(),
  mockAcceptStageInvite: vi.fn(),
  mockDeclineStageInvite: vi.fn(),
  mockLeaveStage: vi.fn(),
  mockRemoveFromStage: vi.fn(),
  mockClaimHost: vi.fn(),
  mockBlockFromSpace: vi.fn(),
}));

vi.mock('@/lib/metrics', () => ({
  startShowSession: vi.fn(async () => undefined),
  endShowSession: vi.fn(async () => undefined),
  recordJoin: vi.fn(async () => undefined),
  recordLeave: vi.fn(async () => undefined),
  recordStageChange: vi.fn(async () => undefined),
}));

vi.mock('@/lib/session', () => ({
  getCurrentUser: mockGetCurrentUser,
}));

const { mockGetPendingInvite, mockListActiveSpeakers, mockGetSpaceById } = vi.hoisted(() => ({
  mockGetPendingInvite: vi.fn(),
  mockListActiveSpeakers: vi.fn(),
  mockGetSpaceById: vi.fn(),
}));

vi.mock('@/lib/spaces', () => ({
  getSpaceById: mockGetSpaceById,
  getSpaceBySlug: vi.fn(async () => null),
  resolveSpace: async (id: string) => mockGetSpaceById(id),
  defaultPublicOrigin: () => 'https://rabble.invalid',
}));

vi.mock('@/lib/stage', () => ({
  getPendingInvite: mockGetPendingInvite,
  listActiveSpeakers: mockListActiveSpeakers,
  inviteToStage: mockInviteToStage,
  acceptStageInvite: mockAcceptStageInvite,
  declineStageInvite: mockDeclineStageInvite,
  leaveStage: mockLeaveStage,
  removeFromStage: mockRemoveFromStage,
  claimHost: mockClaimHost,
  blockFromSpace: mockBlockFromSpace,
  StageError: class StageError extends Error {
    code: string;
    status: number;
    extra?: Record<string, unknown>;
    constructor(code: string, status: number, message: string, extra?: Record<string, unknown>) {
      super(message);
      this.code = code;
      this.status = status;
      this.extra = extra;
    }
  },
}));

// These tests exercise the stage actions, not the audience/block gate, so the
// shared access check is assumed to pass (the gate itself is pinned by
// tests/api/viewer-gate-routes.test.ts and tests/security/viewer-gate.test.ts).
vi.mock('@/lib/space-access', () => ({
  canAccessSpace: async () => true,
  resolveGatedSpace: async (id: string) => {
    const space = await mockGetSpaceById(id);
    return { space, allowed: space !== null };
  },
}));

const HOST = {
  did: 'did:plc:host123',
  handle: 'alice.bsky.social',
};
const LISTENER = {
  did: 'did:plc:listener',
  handle: 'bob.bsky.social',
};

beforeEach(() => {
  vi.clearAllMocks();
  // A resolvable show by default so the POST actions reach the stage service;
  // GET tests that need a specific show override this with mockResolvedValueOnce.
  mockGetSpaceById.mockResolvedValue({ id: 'sp1', hostId: 'did:plc:host' });
  mockInviteToStage.mockResolvedValue({ ok: true });
  mockDeclineStageInvite.mockResolvedValue({ ok: true });
  mockAcceptStageInvite.mockResolvedValue({
    token: 'speaker.jwt',
    wsUrl: 'ws://livekit:7880',
    role: 'speaker',
    roomName: 'space-sp1',
    identity: 'did:plc:listener',
  });
  mockLeaveStage.mockResolvedValue({
    token: 'audience.jwt',
    wsUrl: 'ws://livekit:7880',
    role: 'audience',
    roomName: 'space-sp1',
    identity: 'did:plc:listener',
  });
  mockRemoveFromStage.mockResolvedValue({ ok: true });
  mockClaimHost.mockResolvedValue({ ok: true });
  mockBlockFromSpace.mockResolvedValue({ ok: true });
});

function buildRequest(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/spaces/sp1/stage', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/spaces/[id]/stage', () => {
  it('requires authentication', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(null);
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await POST(buildRequest({ action: 'invite', targetIdentity: 'x' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(401);
  });

  it('rejects invalid JSON with 400', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const req = new NextRequest('http://localhost/api/spaces/sp1/stage', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{ not json',
    });
    const res = await POST(req, {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(400);
    expect(mockInviteToStage).not.toHaveBeenCalled();
  });

  it('invite action delegates to inviteToStage with host DID', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await POST(
      buildRequest({ action: 'invite', targetIdentity: 'did:plc:listener' }),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(mockInviteToStage).toHaveBeenCalledWith({
      spaceId: 'sp1',
      hostDid: HOST.did,
      targetIdentity: 'did:plc:listener',
    });
  });

  it('invite requires targetIdentity', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await POST(buildRequest({ action: 'invite' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(400);
    expect(mockInviteToStage).not.toHaveBeenCalled();
  });

  it('accept action returns a speaker token', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(LISTENER);
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await POST(buildRequest({ action: 'accept' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      token: 'speaker.jwt',
      role: 'speaker',
      identity: 'did:plc:listener',
    });
    expect(mockAcceptStageInvite).toHaveBeenCalledWith({
      spaceId: 'sp1',
      userDid: LISTENER.did,
      displayName: LISTENER.handle,
      handle: LISTENER.handle,
      profileDisplayName: undefined,
      origin: 'https://rabble.invalid',
    });
  });

  it('decline action delegates to declineStageInvite', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(LISTENER);
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await POST(buildRequest({ action: 'decline' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(mockDeclineStageInvite).toHaveBeenCalledWith({
      spaceId: 'sp1',
      userDid: LISTENER.did,
    });
  });

  it('leave action returns an audience token', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(LISTENER);
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await POST(buildRequest({ action: 'leave' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.role).toBe('audience');
    expect(mockLeaveStage).toHaveBeenCalledWith({
      spaceId: 'sp1',
      userDid: LISTENER.did,
      displayName: LISTENER.handle,
    });
  });

  it('claim action delegates to claimHost (issue #265)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(LISTENER);
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await POST(buildRequest({ action: 'claim' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(mockClaimHost).toHaveBeenCalledWith({
      spaceId: 'sp1',
      userDid: LISTENER.did,
    });
  });

  it('maps a claim race (StageError 409) to HTTP 409', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(LISTENER);
    const { StageError } = await import('@/lib/stage');
    mockClaimHost.mockRejectedValueOnce(
      new StageError('already_claimed', 409, 'Someone else just became the host.')
    );
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await POST(buildRequest({ action: 'claim' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe('already_claimed');
  });

  it('remove action succeeds and mints no token in the response (security review)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await POST(
      buildRequest({ action: 'remove', targetIdentity: 'did:plc:listener' }),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    // A token here would be minted in the TARGET's identity and handed to
    // the HOST: a host could mint one for any victim DID, connect on it
    // themselves, and burn the victim's weekly listen quota. No client
    // reads this field, so the response must never carry one.
    expect(body).toEqual({ ok: true });
    expect(mockRemoveFromStage).toHaveBeenCalledWith({
      spaceId: 'sp1',
      hostDid: HOST.did,
      targetIdentity: 'did:plc:listener',
    });
  });

  it('remove requires targetIdentity', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await POST(buildRequest({ action: 'remove' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(400);
    expect(mockRemoveFromStage).not.toHaveBeenCalled();
  });

  it('block action forwards the network scope to blockFromSpace (issue #748)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await POST(
      buildRequest({
        action: 'block',
        targetIdentity: 'did:plc:listener',
        scope: 'network',
      }),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mockBlockFromSpace).toHaveBeenCalledWith({
      spaceId: 'sp1',
      hostDid: HOST.did,
      targetIdentity: 'did:plc:listener',
      scope: 'network',
    });
  });

  it('block action without a scope omits it (defaults to show-only)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await POST(
      buildRequest({ action: 'block', targetIdentity: 'did:plc:listener' }),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(200);
    expect(mockBlockFromSpace).toHaveBeenCalledWith({
      spaceId: 'sp1',
      hostDid: HOST.did,
      targetIdentity: 'did:plc:listener',
      scope: undefined,
    });
  });

  it('block action rejects an unknown scope with 400', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await POST(
      buildRequest({
        action: 'block',
        targetIdentity: 'did:plc:listener',
        scope: 'galactic',
      }),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('validation_error');
    expect(mockBlockFromSpace).not.toHaveBeenCalled();
  });

  it('rejects unknown actions with 400', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await POST(buildRequest({ action: 'kick' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(400);
  });

  it('maps StageError(403) to HTTP 403', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    const { StageError } = await import('@/lib/stage');
    mockInviteToStage.mockRejectedValueOnce(
      new StageError('forbidden', 403, 'nope')
    );
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await POST(
      buildRequest({ action: 'invite', targetIdentity: 'x' }),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe('forbidden');
  });

  it('maps StageError(409, stage_full) to HTTP 409 with the limit in the body (issue #485)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    const { StageError } = await import('@/lib/stage');
    mockInviteToStage.mockRejectedValueOnce(
      new StageError('stage_full', 409, "This show's stage is full (max 3).", { limit: 3 })
    );
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await POST(
      buildRequest({ action: 'invite', targetIdentity: 'did:plc:listener' }),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body).toMatchObject({ error: 'stage_full', limit: 3 });
  });

  it('maps StageError(404) to HTTP 404', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(LISTENER);
    const { StageError } = await import('@/lib/stage');
    mockAcceptStageInvite.mockRejectedValueOnce(
      new StageError('no_pending_invite', 404, 'none')
    );
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await POST(buildRequest({ action: 'accept' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe('no_pending_invite');
  });

  it('returns 500 on unexpected errors', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(LISTENER);
    mockLeaveStage.mockRejectedValueOnce(new Error('boom'));
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await POST(buildRequest({ action: 'leave' }), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe('stage_failed');
  });

  it('returns 404 when params id is missing', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await POST(buildRequest({ action: 'leave' }), {
      params: Promise.resolve({ id: '' }),
    });
    expect(res.status).toBe(404);
  });
});

describe('GET /api/spaces/[id]/stage', () => {
  const ctx = { params: Promise.resolve({ id: 'sp1' }) };
  const get = () => new NextRequest('http://localhost/api/spaces/sp1/stage');

  it('requires a session', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(null);
    const { GET } = await import('@/app/api/spaces/[id]/stage/route');
    expect((await GET(get(), ctx)).status).toBe(401);
  });

  it('reports a pending invite, stage membership and on-air state', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:listener', handle: 'bob' });
    mockGetSpaceById.mockResolvedValueOnce({ id: 'sp1', hostId: 'did:plc:host', isLive: true });
    mockGetPendingInvite.mockResolvedValueOnce({
      spaceId: 'sp1',
      roomName: 'space-sp1',
      targetIdentity: 'did:plc:listener',
      hostDid: 'did:plc:host',
      createdAt: 1700000000000,
    });
    mockListActiveSpeakers.mockResolvedValueOnce([]);
    const { GET } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await GET(get(), ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      onAir: true,
      onStage: false,
      pendingInvite: { hostDid: 'did:plc:host', createdAt: 1700000000000 },
    });
    expect(mockGetPendingInvite).toHaveBeenCalledWith('sp1', 'did:plc:listener');
  });

  it('marks speakers and the host as on stage', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:speaker', handle: 'carol' });
    mockGetSpaceById.mockResolvedValueOnce({ id: 'sp1', hostId: 'did:plc:host', isLive: false });
    mockGetPendingInvite.mockResolvedValueOnce(null);
    mockListActiveSpeakers.mockResolvedValueOnce(['did:plc:speaker']);
    const { GET } = await import('@/app/api/spaces/[id]/stage/route');
    expect(await (await GET(get(), ctx)).json()).toEqual({
      onAir: false,
      onStage: true,
      pendingInvite: null,
    });
  });

  it('404s for an unknown show', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:listener', handle: 'bob' });
    mockGetSpaceById.mockResolvedValueOnce(null);
    const { GET } = await import('@/app/api/spaces/[id]/stage/route');
    expect((await GET(get(), ctx)).status).toBe(404);
  });
});
