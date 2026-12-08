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
import type { CoHostRow } from '@/lib/cohosts';

const m = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  resolveSpace: vi.fn(),
  inviteCoHost: vi.fn(),
  respondToCoHostInvite: vi.fn(),
  removeCoHost: vi.fn(),
  leaveCoHost: vi.fn(),
  listCoHosts: vi.fn(),
  getCoHostRow: vi.fn<() => Promise<CoHostRow | null>>(async () => null),
  canUsePaidFeatures: vi.fn(async () => true),
  isValidDidString: (v: unknown) => typeof v === 'string' && v.startsWith('did:'),
  canJoinRestrictedSpace: vi.fn(async () => false),
  isBlocked: vi.fn(async () => false),
  isShowHost: vi.fn(async () => false),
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
  isShowHost: m.isShowHost,
  respondToCoHostInvite: m.respondToCoHostInvite,
  removeCoHost: m.removeCoHost,
  leaveCoHost: m.leaveCoHost,
  listCoHosts: m.listCoHosts,
  getCoHostRow: m.getCoHostRow,
}));
vi.mock('@/lib/spaces', () => ({ resolveSpace: m.resolveSpace }));
vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/paid-features', () => ({
  canUsePaidFeatures: m.canUsePaidFeatures,
  PAID_FEATURE_MESSAGES: { cohost: 'Co-hosts are part of a paid plan.' },
  PLAN_REQUIRED: 'plan_required',
}));
vi.mock('@/lib/audience', () => ({
  isValidDidString: m.isValidDidString,
  isRestrictedAudience: (audience: string) => audience !== 'public',
  canJoinRestrictedSpace: m.canJoinRestrictedSpace,
}));
vi.mock('@/lib/stage', () => ({ isBlocked: m.isBlocked }));
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// The owner of the fixture show.
const OWNER = { did: 'did:plc:host', handle: 'host.bsky.social' };
// A co-host / invitee who is not the owner.
const COHOST = { did: 'did:plc:co', handle: 'co.bsky.social' };

function makeSpace(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sp1',
    hostId: OWNER.did,
    title: 'My Show',
    audience: 'public',
    ...overrides,
  };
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
  // Gate defaults: not blocked, not an accepted co-host, and the audience gate
  // not cleared (so a restricted show is refused unless a test opts in).
  m.isBlocked.mockResolvedValue(false);
  m.isShowHost.mockResolvedValue(false);
  m.canJoinRestrictedSpace.mockResolvedValue(false);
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

  it('returns 404 to an anonymous viewer for a restricted show', async () => {
    m.getCurrentUser.mockResolvedValue(null);
    m.resolveSpace.mockResolvedValue(makeSpace({ audience: 'invited' }));
    const { GET } = await import('@/app/api/spaces/[id]/cohosts/route');
    const res = await GET(new NextRequest('http://localhost/x'), params('sp1'));
    expect(res.status).toBe(404);
  });

  it('returns 404 to a signed-in viewer who is not invited to a restricted show', async () => {
    m.getCurrentUser.mockResolvedValue({
      did: 'did:plc:stranger',
      handle: 'stranger.bsky.social',
      displayName: null,
      locale: 'en',
    });
    m.resolveSpace.mockResolvedValue(makeSpace({ audience: 'invited' }));
    const { GET } = await import('@/app/api/spaces/[id]/cohosts/route');
    const res = await GET(new NextRequest('http://localhost/x'), params('sp1'));
    expect(res.status).toBe(404);
  });

  it('returns the detailed roster to the owner of a restricted show', async () => {
    // Guards canAccessSpace's host bypass: the owner always sees the full
    // roster, even on a restricted show they cannot "join" as a listener.
    m.getCurrentUser.mockResolvedValue({
      did: OWNER.did,
      handle: OWNER.handle,
      displayName: null,
      locale: 'en',
    });
    m.resolveSpace.mockResolvedValue(makeSpace({ audience: 'invited' }));
    m.listCoHosts.mockResolvedValue([coHostRow(), coHostRow({ status: 'pending' })]);
    const { GET } = await import('@/app/api/spaces/[id]/cohosts/route');
    const res = await GET(new NextRequest('http://localhost/x'), params('sp1'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.coHosts).toHaveLength(2);
    expect(body.coHosts[0]).toMatchObject({ invitedBy: OWNER.did });
  });

  it('returns 200 to a viewer who clears the audience gate on a restricted show', async () => {
    m.getCurrentUser.mockResolvedValue({
      did: 'did:plc:invited',
      handle: 'invited.bsky.social',
      displayName: null,
      locale: 'en',
    });
    m.resolveSpace.mockResolvedValue(makeSpace({ audience: 'invited' }));
    m.canJoinRestrictedSpace.mockResolvedValue(true);
    const { GET } = await import('@/app/api/spaces/[id]/cohosts/route');
    const res = await GET(new NextRequest('http://localhost/x'), params('sp1'));
    expect(res.status).toBe(200);
  });

  it('returns 404 to a blocked viewer even on a public show', async () => {
    m.getCurrentUser.mockResolvedValue({
      did: 'did:plc:blocked',
      handle: 'blocked.bsky.social',
      displayName: null,
      locale: 'en',
    });
    m.isBlocked.mockResolvedValue(true);
    const { GET } = await import('@/app/api/spaces/[id]/cohosts/route');
    const res = await GET(new NextRequest('http://localhost/x'), params('sp1'));
    expect(res.status).toBe(404);
  });

  it('returns 200 to an accepted co-host of a restricted show who does not clear the audience gate', async () => {
    m.getCurrentUser.mockResolvedValue({
      did: COHOST.did,
      handle: COHOST.handle,
      displayName: null,
      locale: 'en',
    });
    m.resolveSpace.mockResolvedValue(makeSpace({ audience: 'invited' }));
    // The co-host is not on the audience list (canJoinRestrictedSpace stays
    // false) but is an accepted co-host, so the show-host exemption applies.
    m.isShowHost.mockResolvedValue(true);
    const { GET } = await import('@/app/api/spaces/[id]/cohosts/route');
    const res = await GET(new NextRequest('http://localhost/x'), params('sp1'));
    expect(res.status).toBe(200);
  });

  it('returns 404 to a blocked co-host, even though they are an accepted co-host', async () => {
    m.getCurrentUser.mockResolvedValue({
      did: COHOST.did,
      handle: COHOST.handle,
      displayName: null,
      locale: 'en',
    });
    m.resolveSpace.mockResolvedValue(makeSpace({ audience: 'invited' }));
    // An accepted co-host who has since been blocked: the block must win over
    // the co-host exemption, so the roster is not revealed (guards the
    // isBlocked check in canAccessSpaceOrHost, issue #797).
    m.isShowHost.mockResolvedValue(true);
    m.isBlocked.mockResolvedValue(true);
    const { GET } = await import('@/app/api/spaces/[id]/cohosts/route');
    const res = await GET(new NextRequest('http://localhost/x'), params('sp1'));
    expect(res.status).toBe(404);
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

describe('existence oracle: a gated show must not be distinguishable from a missing one (#787)', () => {
  it('answers the same 404 body to accept/decline/leave as a missing show', async () => {
    const { CoHostError } = await import('@/lib/cohosts');
    const { POST } = await import('@/app/api/spaces/[id]/cohosts/route');

    // A missing show: 404 with no message field.
    m.resolveSpace.mockResolvedValue(null);
    const missing = await POST(postRequest({ action: 'accept' }), params('nope'));
    expect(missing.status).toBe(404);
    const missingBody = await missing.json();

    // The owner of a restricted show, with no invite row of their own (the
    // owner is never a row): the 404 body must be indistinguishable from
    // the missing show's.
    m.resolveSpace.mockResolvedValue(makeSpace({ audience: 'invited' }));
    m.canJoinRestrictedSpace.mockResolvedValue(false);
    m.respondToCoHostInvite.mockRejectedValue(
      new CoHostError('not_found', 404, 'No co-host invitation found.')
    );
    m.leaveCoHost.mockRejectedValue(
      new CoHostError('not_found', 404, 'No such co-host.')
    );
    for (const action of ['accept', 'decline', 'leave'] as const) {
      const gated = await POST(postRequest({ action }), params('sp1'));
      expect(gated.status, `action ${action}: status`).toBe(404);
      expect(await gated.json(), `action ${action}: body`).toEqual(missingBody);
    }
  });

  it('answers the same body to an empty or malformed body as a missing show', async () => {
    const { POST } = await import('@/app/api/spaces/[id]/cohosts/route');

    // The missing show's answers for an empty and a malformed body.
    m.resolveSpace.mockResolvedValue(null);
    const missingEmpty = await POST(postRequest({}), params('nope'));
    const missingRaw = await POST(
      new NextRequest('http://localhost/api/spaces/nope/cohosts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: 'not json',
      }),
      params('nope')
    );

    // The same requests against a restricted show must be byte-for-byte
    // indistinguishable.
    m.resolveSpace.mockResolvedValue(makeSpace({ audience: 'invited' }));
    const gatedEmpty = await POST(postRequest({}), params('sp1'));
    const gatedRaw = await POST(
      new NextRequest('http://localhost/api/spaces/sp1/cohosts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: 'not json',
      }),
      params('sp1')
    );

    expect(gatedEmpty.status).toBe(missingEmpty.status);
    expect(await gatedEmpty.json()).toEqual(await missingEmpty.json());
    expect(gatedRaw.status).toBe(missingRaw.status);
    expect(await gatedRaw.json()).toEqual(await missingRaw.json());
  });

  it('answers a stranger without a co-host row the same bare 404 as a missing show', async () => {
    const { POST } = await import('@/app/api/spaces/[id]/cohosts/route');

    // A missing show: 404 with no message field.
    m.resolveSpace.mockResolvedValue(null);
    const missing = await POST(postRequest({ action: 'accept' }), params('nope'));
    expect(missing.status).toBe(404);
    const missingBody = await missing.json();

    // A restricted show the stranger cannot access, with no co-host row:
    // the top-level gate must answer the same bare 404 without ever
    // reaching the invite flow.
    m.getCurrentUser.mockResolvedValue({
      did: 'did:plc:stranger',
      handle: 'stranger.bsky.social',
      displayName: null,
      locale: 'en',
    });
    m.resolveSpace.mockResolvedValue(makeSpace({ audience: 'invited' }));
    m.canJoinRestrictedSpace.mockResolvedValue(false);
    m.getCoHostRow.mockResolvedValue(null);
    const gated = await POST(postRequest({ action: 'accept' }), params('sp1'));
    expect(gated.status).toBe(404);
    expect(await gated.json()).toEqual(missingBody);
    expect(m.getCoHostRow).toHaveBeenCalledWith('sp1', 'did:plc:stranger');
    expect(m.respondToCoHostInvite).not.toHaveBeenCalled();
  });

  it('lets a stranger who holds a co-host row answer their invite on a restricted show', async () => {
    const { POST } = await import('@/app/api/spaces/[id]/cohosts/route');
    m.getCurrentUser.mockResolvedValue({
      did: 'did:plc:invitee',
      handle: 'invitee.bsky.social',
      displayName: null,
      locale: 'en',
    });
    m.resolveSpace.mockResolvedValue(makeSpace({ audience: 'invited' }));
    m.canJoinRestrictedSpace.mockResolvedValue(false);
    m.getCoHostRow.mockResolvedValue(coHostRow({ status: 'pending' }));
    m.respondToCoHostInvite.mockResolvedValue(coHostRow({ status: 'accepted' }));
    const res = await POST(postRequest({ action: 'accept' }), params('sp1'));
    expect(res.status).toBe(200);
    expect(m.respondToCoHostInvite).toHaveBeenCalledWith('sp1', 'did:plc:invitee', 'accepted');
  });
});
