// tests/api/cohosts.test.ts
//
// Tests for the co-host management route (issue #682):
//   GET  /api/spaces/[id]/cohosts  — read the roster (owner sees all, others
//                                    see only accepted co-hosts)
//   POST /api/spaces/[id]/cohosts  — invite / accept / decline / remove / leave
//
// The co-host domain logic lives in src/lib/cohosts.ts and is covered by
// tests/lib/cohosts.test.ts; here we drive the real route handler and assert
// on the HTTP contract (status codes, the returned roster shape, and which
// domain function each action dispatches to).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  resolveSpace: vi.fn(),
  inviteCoHost: vi.fn(),
  respondToCoHostInvite: vi.fn(),
  removeCoHost: vi.fn(),
  leaveCoHost: vi.fn(),
  listCoHosts: vi.fn(),
  canUsePaidFeatures: vi.fn(async () => true),
  isValidDidString: (v: unknown) => typeof v === 'string' && v.startsWith('did:'),
}));

vi.mock('@/lib/cohosts', () => ({
  CoHostError: class CoHostError extends Error {
    code: string;
    status: number;
    constructor(code: string, status: number, message: string) {
      super(message);
      this.name = 'CoHostError';
      this.code = code;
      this.status = status;
    }
  },
  inviteCoHost: m.inviteCoHost,
  respondToCoHostInvite: m.respondToCoHostInvite,
  removeCoHost: m.removeCoHost,
  leaveCoHost: m.leaveCoHost,
  listCoHosts: m.listCoHosts,
}));
vi.mock('@/lib/spaces', () => ({ resolveSpace: m.resolveSpace }));
vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/paid-features', () => ({
  canUsePaidFeatures: m.canUsePaidFeatures,
  PAID_FEATURE_MESSAGES: { cohost: 'Co-hosts are part of a paid plan.' },
  PLAN_REQUIRED: 'plan_required',
}));
vi.mock('@/lib/audience', () => ({ isValidDidString: m.isValidDidString }));
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// The owner of the fixture show.
const OWNER = { did: 'did:plc:host', handle: 'host.bsky.social' };
// A co-host / invitee who is not the owner.
const COHOST = { did: 'did:plc:co', handle: 'co.bsky.social' };

function makeSpace(overrides: Record<string, unknown> = {}) {
  return { id: 'sp1', hostId: OWNER.did, title: 'My Show', ...overrides };
}

function coHostRow(overrides: Record<string, unknown> = {}) {
  return {
    spaceId: 'sp1',
    did: COHOST.did,
    handle: COHOST.handle,
    status: 'accepted',
    invitedBy: OWNER.did,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    respondedAt: null,
    ...overrides,
  };
}

function postRequest(body: Record<string, unknown>): NextRequest {
  return new NextRequest('http://localhost/api/spaces/sp1/cohosts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const params = (id = 'sp1') => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  // Default: the owner is signed in and the space resolves.
  m.getCurrentUser.mockResolvedValue({
    did: OWNER.did,
    handle: OWNER.handle,
    displayName: null,
    locale: 'en',
  });
  m.resolveSpace.mockResolvedValue(makeSpace());
  m.listCoHosts.mockResolvedValue([coHostRow()]);
  m.canUsePaidFeatures.mockResolvedValue(true);
});

describe('GET /api/spaces/[id]/cohosts', () => {
  it('returns 404 when the space does not exist', async () => {
    m.resolveSpace.mockResolvedValue(null);
    const { GET } = await import('@/app/api/spaces/[id]/cohosts/route');
    const res = await GET(new NextRequest('http://localhost/x'), params('nope'));
    expect(res.status).toBe(404);
  });

  it('returns every row with detail to the owner', async () => {
    const row = coHostRow({ status: 'pending' });
    m.listCoHosts.mockResolvedValue([coHostRow(), row]);
    const { GET } = await import('@/app/api/spaces/[id]/cohosts/route');
    const res = await GET(new NextRequest('http://localhost/x'), params('sp1'));
    expect(res.status).toBe(200);
    const body = await res.json();
    // Owner sees both rows (accepted and pending) with full detail.
    expect(body.coHosts).toHaveLength(2);
    expect(body.coHosts[0]).toMatchObject({
      did: COHOST.did,
      handle: COHOST.handle,
      status: 'accepted',
      invitedBy: OWNER.did,
    });
    expect(typeof body.coHosts[0].createdAt).toBe('string');
  });

  it('shows only accepted co-hosts (without detail) to a non-owner', async () => {
    m.getCurrentUser.mockResolvedValue({
      did: 'did:plc:stranger',
      handle: 'stranger.bsky.social',
      displayName: null,
      locale: 'en',
    });
    m.listCoHosts.mockResolvedValue([
      coHostRow(),
      coHostRow({ status: 'pending' }),
      coHostRow({ status: 'declined' }),
    ]);
    const { GET } = await import('@/app/api/spaces/[id]/cohosts/route');
    const res = await GET(new NextRequest('http://localhost/x'), params('sp1'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.coHosts).toHaveLength(1);
    expect(body.coHosts[0].status).toBe('accepted');
    // Non-owners get the public (non-detailed) view.
    expect(body.coHosts[0].invitedBy).toBeUndefined();
    expect(body.coHosts[0].createdAt).toBeUndefined();
  });

  it('shows only accepted co-hosts to an anonymous viewer', async () => {
    m.getCurrentUser.mockResolvedValue(null);
    m.listCoHosts.mockResolvedValue([
      coHostRow(),
      coHostRow({ status: 'pending' }),
    ]);
    const { GET } = await import('@/app/api/spaces/[id]/cohosts/route');
    const res = await GET(new NextRequest('http://localhost/x'), params('sp1'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.coHosts).toHaveLength(1);
    expect(body.coHosts[0].status).toBe('accepted');
  });
});

describe('POST /api/spaces/[id]/cohosts', () => {
  it('returns 401 when signed out', async () => {
    m.getCurrentUser.mockResolvedValue(null);
    const { POST } = await import('@/app/api/spaces/[id]/cohosts/route');
    const res = await POST(postRequest({ action: 'accept' }), params('sp1'));
    expect(res.status).toBe(401);
  });

  it('returns 404 when the space does not exist', async () => {
    m.resolveSpace.mockResolvedValue(null);
    const { POST } = await import('@/app/api/spaces/[id]/cohosts/route');
    const res = await POST(postRequest({ action: 'accept' }), params('sp1'));
    expect(res.status).toBe(404);
  });

  describe('action: invite', () => {
    it('invites a co-host when the owner is signed in', async () => {
      m.inviteCoHost.mockResolvedValue(coHostRow({ status: 'pending' }));
      const { POST } = await import('@/app/api/spaces/[id]/cohosts/route');
      const res = await POST(
        postRequest({ action: 'invite', did: COHOST.did, handle: COHOST.handle }),
        params('sp1')
      );
      expect(res.status).toBe(200);
      expect(m.inviteCoHost).toHaveBeenCalledWith({
        spaceId: 'sp1',
        did: COHOST.did,
        handle: COHOST.handle,
        invitedBy: OWNER.did,
      });
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(Array.isArray(body.coHosts)).toBe(true);
    });

    it('refuses a non-owner invite with 403', async () => {
      m.getCurrentUser.mockResolvedValue({
        did: 'did:plc:stranger',
        handle: 'stranger.bsky.social',
        displayName: null,
        locale: 'en',
      });
      const { POST } = await import('@/app/api/spaces/[id]/cohosts/route');
      const res = await POST(
        postRequest({ action: 'invite', did: COHOST.did }),
        params('sp1')
      );
      expect(res.status).toBe(403);
      expect(m.inviteCoHost).not.toHaveBeenCalled();
    });

    it('rejects an invalid co-host DID with 400', async () => {
      const { POST } = await import('@/app/api/spaces/[id]/cohosts/route');
      const res = await POST(
        postRequest({ action: 'invite', did: 'not-a-did' }),
        params('sp1')
      );
      expect(res.status).toBe(400);
      expect(m.inviteCoHost).not.toHaveBeenCalled();
    });

    it('refuses an unpaid owner with a plan-required error', async () => {
      m.canUsePaidFeatures.mockResolvedValue(false);
      const { POST } = await import('@/app/api/spaces/[id]/cohosts/route');
      const res = await POST(
        postRequest({ action: 'invite', did: COHOST.did }),
        params('sp1')
      );
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.error).toBe('plan_required');
      expect(m.inviteCoHost).not.toHaveBeenCalled();
    });
  });

  it('accepts an invite on behalf of the invitee', async () => {
    m.getCurrentUser.mockResolvedValue({
      did: COHOST.did,
      handle: COHOST.handle,
      displayName: null,
      locale: 'en',
    });
    m.respondToCoHostInvite.mockResolvedValue(coHostRow({ status: 'accepted' }));
    const { POST } = await import('@/app/api/spaces/[id]/cohosts/route');
    const res = await POST(postRequest({ action: 'accept' }), params('sp1'));
    expect(res.status).toBe(200);
    expect(m.respondToCoHostInvite).toHaveBeenCalledWith('sp1', COHOST.did, 'accepted');
  });

  it('declines an invite on behalf of the invitee', async () => {
    m.getCurrentUser.mockResolvedValue({
      did: COHOST.did,
      handle: COHOST.handle,
      displayName: null,
      locale: 'en',
    });
    m.respondToCoHostInvite.mockResolvedValue(coHostRow({ status: 'declined' }));
    const { POST } = await import('@/app/api/spaces/[id]/cohosts/route');
    const res = await POST(postRequest({ action: 'decline' }), params('sp1'));
    expect(res.status).toBe(200);
    expect(m.respondToCoHostInvite).toHaveBeenCalledWith('sp1', COHOST.did, 'declined');
  });

  describe('action: remove', () => {
    it('removes a co-host when the owner acts', async () => {
      m.removeCoHost.mockResolvedValue(undefined);
      const { POST } = await import('@/app/api/spaces/[id]/cohosts/route');
      const res = await POST(
        postRequest({ action: 'remove', did: COHOST.did }),
        params('sp1')
      );
      expect(res.status).toBe(200);
      expect(m.removeCoHost).toHaveBeenCalledWith('sp1', COHOST.did);
    });

    it('refuses a non-owner remove with 403', async () => {
      m.getCurrentUser.mockResolvedValue({
        did: 'did:plc:stranger',
        handle: 'stranger.bsky.social',
        displayName: null,
        locale: 'en',
      });
      const { POST } = await import('@/app/api/spaces/[id]/cohosts/route');
      const res = await POST(
        postRequest({ action: 'remove', did: COHOST.did }),
        params('sp1')
      );
      expect(res.status).toBe(403);
      expect(m.removeCoHost).not.toHaveBeenCalled();
    });

    it('rejects an invalid DID with 400', async () => {
      const { POST } = await import('@/app/api/spaces/[id]/cohosts/route');
      const res = await POST(
        postRequest({ action: 'remove', did: 'not-a-did' }),
        params('sp1')
      );
      expect(res.status).toBe(400);
      expect(m.removeCoHost).not.toHaveBeenCalled();
    });
  });

  it('lets a co-host leave the show', async () => {
    m.getCurrentUser.mockResolvedValue({
      did: COHOST.did,
      handle: COHOST.handle,
      displayName: null,
      locale: 'en',
    });
    m.leaveCoHost.mockResolvedValue(undefined);
    const { POST } = await import('@/app/api/spaces/[id]/cohosts/route');
    const res = await POST(postRequest({ action: 'leave' }), params('sp1'));
    expect(res.status).toBe(200);
    expect(m.leaveCoHost).toHaveBeenCalledWith('sp1', COHOST.did);
  });

  it('rejects an unknown action with 400', async () => {
    const { POST } = await import('@/app/api/spaces/[id]/cohosts/route');
    const res = await POST(postRequest({ action: 'bogus' }), params('sp1'));
    expect(res.status).toBe(400);
  });

  it('maps a CoHostError to its status and code', async () => {
    // Build an instance of the *mocked* CoHostError so the route's
    // `instanceof CoHostError` check matches and the code/status are mapped.
    const { CoHostError } = await import('@/lib/cohosts');
    m.respondToCoHostInvite.mockRejectedValue(
      new CoHostError('not_found', 404, 'No co-host invitation found.')
    );
    const { POST } = await import('@/app/api/spaces/[id]/cohosts/route');
    const res = await POST(postRequest({ action: 'accept' }), params('sp1'));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe('not_found');
  });

  it('returns 500 for an unexpected error', async () => {
    m.respondToCoHostInvite.mockRejectedValue(new Error('boom'));
    const { POST } = await import('@/app/api/spaces/[id]/cohosts/route');
    const res = await POST(postRequest({ action: 'accept' }), params('sp1'));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe('cohost_failed');
  });
});
