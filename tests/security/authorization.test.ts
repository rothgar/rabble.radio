// tests/security/authorization.test.ts
//
// Consolidated security/authorization tests. Verifies:
//   - LiveKit audience and speaker tokens cannot publish audio on their own
//     (canPublish === false): a speaker's publish rights come only from the
//     server's live grant, never baked into the token (issue #540).
//   - LiveKit host tokens can publish audio (canPublish === true).
//   - Non-host users cannot POST /api/spaces/:id/live (403).
//   - Non-host users cannot invoke host-only stage actions (403).
//   - OAuth callback with mismatched state returns 400.
//   - canJoinRestrictedSpace fails closed on an unrecognised audience value
//     (issue #740).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { makeSpace } from '../helpers/factories';
import { jsonRequest } from '../helpers/request';
import { prismaStub } from '../helpers/mocks';

// Hoisted mocks
const {
  mockGetCurrentUser,
  mockResolveSpaceForUser,
  mockGetSpaceById,
  mockGetSpaceBySlug,
  mockInviteToStage,
  mockAcceptStageInvite,
  mockLeaveStage,
  mockRemoveFromStage,
  mockSetSpaceLive,
  mockPublishLiveStatus,
  mockDeleteLiveStatus,
  mockGetProfile,
  mockAuthorize,
  mockCallback,
  mockGetFollowedDids,
} = vi.hoisted(() => ({
  mockGetCurrentUser: vi.fn(),
  mockResolveSpaceForUser: vi.fn(),
  mockGetSpaceById: vi.fn(),
  mockGetSpaceBySlug: vi.fn(),
  mockInviteToStage: vi.fn(),
  mockAcceptStageInvite: vi.fn(),
  mockLeaveStage: vi.fn(),
  mockRemoveFromStage: vi.fn(),
  mockSetSpaceLive: vi.fn(),
  mockPublishLiveStatus: vi.fn(),
  mockDeleteLiveStatus: vi.fn(),
  mockGetProfile: vi.fn(),
  mockAuthorize: vi.fn(),
  mockCallback: vi.fn(),
  mockGetFollowedDids: vi.fn(),
}));

// This file's routes are all imported dynamically inside each test, so
// (unlike tests/api/reactions.test.ts) this vi.mock factory runs lazily at
// test time and can call the tests/helpers/mocks builder directly.
const prisma = prismaStub({
  user: ['upsert'],
  profileCountCache: ['findUnique', 'upsert'],
  showInvite: ['findUnique'],
  // isAcceptedCoHost (issue #682) consults this; no co-hosts in these fixtures.
  showHost: ['findUnique'],
});

vi.mock('@/lib/follows', () => ({ getFollowedDids: mockGetFollowedDids }));

// @/lib/session uses cookies() + iron-session, which are mocked below. Mock
// getCurrentUser (which the auth helper inspects) but preserve the real
// getSession/setSession so OAuth state flows through the cookieJar.
vi.mock('@/lib/metrics', () => ({
  startShowSession: vi.fn(async () => undefined),
  endShowSession: vi.fn(async () => undefined),
  discardShowSession: vi.fn(async () => undefined),
  markSessionClaimed: vi.fn(async () => undefined),
  recordJoin: vi.fn(async () => undefined),
  recordLeave: vi.fn(async () => undefined),
  recordStageChange: vi.fn(async () => undefined),
}));

vi.mock('@/lib/session', async () => {
  const actual = await vi.importActual<typeof import('@/lib/session')>(
    '@/lib/session'
  );
  return { ...actual, getCurrentUser: mockGetCurrentUser };
});

vi.mock('@/lib/spaces', () => ({
  resolveSpaceForUser: mockResolveSpaceForUser,
  resolveSpace: async (id: string) => (await mockGetSpaceById(id)) ?? (await mockGetSpaceBySlug(id)),
  setSpaceLive: mockSetSpaceLive,
  getSpaceById: mockGetSpaceById,
  getSpaceBySlug: mockGetSpaceBySlug,
  originFromRequest: (request: Request) => new URL(request.url).origin,
  defaultPublicOrigin: () => 'https://rabble.invalid',
}));

vi.mock('@/lib/atproto', () => ({
  publishLiveStatus: mockPublishLiveStatus,
  deleteLiveStatus: mockDeleteLiveStatus,
}));

vi.mock('@/lib/stage', () => ({
  inviteToStage: mockInviteToStage,
  acceptStageInvite: mockAcceptStageInvite,
  leaveStage: mockLeaveStage,
  removeFromStage: mockRemoveFromStage,
  StageError: class StageError extends Error {
    code: string;
    status: number;
    constructor(code: string, status: number, message: string) {
      super(message);
      this.code = code;
      this.status = status;
    }
  },
}));

// These stage tests assert the host-only *action* guard (the StageError the
// service throws), not the audience/block gate, so the shared access check is
// assumed to pass.
vi.mock('@/lib/space-access', () => ({
  canAccessSpace: async () => true,
  resolveGatedSpace: async (id: string) => {
    const space = (await mockGetSpaceById(id)) ?? (await mockGetSpaceBySlug(id));
    return { space, allowed: space !== null };
  },
}));

vi.mock('@/lib/auth', () => ({
  getOAuthClient: () => ({
    authorize: mockAuthorize,
    callback: mockCallback,
  }),
  oauthMode: () => 'loopback',
  appName: 'Rabble',
}));

vi.mock('@/lib/db', () => ({ prisma }));

vi.mock('@atproto/api', () => ({
  Agent: class {
    getProfile = mockGetProfile;
  },
}));

// Stub iron-session with an in-memory store so we can drive OAuth callback
// state-mismatch flows.
const cookieJar = new Map<string, string>();
vi.mock('next/headers', () => ({
  cookies: async () => {
    const read = (name: string) => {
      const value = cookieJar.get(name);
      return value ? { name, value } : undefined;
    };
    const all = () =>
      Array.from(cookieJar.entries()).map(([name, value]) => ({ name, value }));
    return {
      get: read,
      set: (cookie: { name: string; value: string }) =>
        cookieJar.set(cookie.name, cookie.value),
      delete: (name: string) => cookieJar.delete(name),
      getAll: all,
      has: (name: string) => cookieJar.has(name),
      [Symbol.iterator]: all()[Symbol.iterator],
    };
  },
}));

vi.mock('iron-session', () => ({
  getIronSession: async () => {
    const SESSION_KEY = 'bs_spaces_session';
    const raw = cookieJar.get(SESSION_KEY);
    let data: Record<string, unknown> = {};
    if (raw) {
      try {
        data = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
      } catch {
        data = {};
      }
    }
    const persist = () => {
      cookieJar.set(
        SESSION_KEY,
        Buffer.from(JSON.stringify(data), 'utf8').toString('base64')
      );
    };
    const handler: ProxyHandler<Record<string, unknown>> = {
      get(_t, prop) {
        if (prop === 'save') return persist;
        if (prop === 'destroy') {
          return () => {
            data = {};
            cookieJar.delete(SESSION_KEY);
          };
        }
        if (typeof prop === 'string') return data[prop];
        return undefined;
      },
      set(_t, prop, value) {
        if (typeof prop === 'string') data[prop] = value;
        return true;
      },
      deleteProperty(_t, prop) {
        if (typeof prop === 'string') delete data[prop];
        return true;
      },
      has(_t, prop) {
        return typeof prop === 'string' && prop in data;
      },
    };
    return new Proxy({ save: persist, destroy: () => {
      data = {};
      cookieJar.delete(SESSION_KEY);
    } }, handler);
  },
}));

beforeEach(() => {
  cookieJar.clear();
  vi.resetAllMocks();
  process.env.SESSION_SECRET = process.env.SESSION_SECRET ?? 'a'.repeat(64);
  process.env.LIVEKIT_URL = 'ws://livekit:7880';
  process.env.LIVEKIT_API_KEY = 'devkey';
  process.env.LIVEKIT_API_SECRET = 'a'.repeat(32);
});

// ---------------------------------------------------------------------------
// LiveKit token grant checks
// ---------------------------------------------------------------------------

describe('LiveKit token grants', () => {
  it('audience token has canPublish=false', async () => {
    const { generateToken } = await import('@/lib/livekit');
    const { token } = await generateToken({
      room: 'space-sp1',
      identity: 'did:plc:listener',
      role: 'audience',
    });
    expect(token).toBeTruthy();
    // JWT payload is base64url-encoded JSON in segment [1].
    const payloadB64 = token.split('.')[1];
    const payload = JSON.parse(
      Buffer.from(payloadB64, 'base64').toString('utf8')
    ) as { video?: { canPublish?: boolean; canSubscribe?: boolean } };
    expect(payload.video?.canPublish).toBe(false);
    expect(payload.video?.canSubscribe).toBe(true);
  });

  it('speaker token has canPublish=false (issue #540: publish rights come only from the live grant)', async () => {
    const { generateToken } = await import('@/lib/livekit');
    const { token } = await generateToken({
      room: 'space-sp1',
      identity: 'did:plc:speaker',
      role: 'speaker',
    });
    const payload = JSON.parse(
      Buffer.from(token.split('.')[1], 'base64').toString('utf8')
    ) as { video?: { canPublish?: boolean; canSubscribe?: boolean } };
    expect(payload.video?.canPublish).toBe(false);
    expect(payload.video?.canSubscribe).toBe(true);
  });

  it('host token has canPublish=true', async () => {
    const { generateToken } = await import('@/lib/livekit');
    const { token } = await generateToken({
      room: 'space-sp1',
      identity: 'did:plc:host',
      role: 'host',
    });
    const payload = JSON.parse(
      Buffer.from(token.split('.')[1], 'base64').toString('utf8')
    ) as { video?: { canPublish?: boolean; canSubscribe?: boolean } };
    expect(payload.video?.canPublish).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Host-only route authorization (non-host returns 403)
// ---------------------------------------------------------------------------

describe('POST /api/spaces/[id]/live — host only', () => {
  it('returns 404 when a non-host tries to start live', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:listener',
      handle: 'bob.bsky.social',
    });
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace(),
      isHost: false,
    });
    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(
      jsonRequest('POST', 'http://localhost/api/spaces/sp1/live', { action: 'start' }),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    // 404, not 403: a non-host must not be able to confirm the show exists
    // (issue #778).
    expect(res.status).toBe(404);
  });
});

describe('POST /api/spaces/[id]/stage — host-only actions', () => {
  it('returns 403 when non-host tries to invite', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:listener',
      handle: 'bob.bsky.social',
    });
    mockGetSpaceById.mockResolvedValueOnce(makeSpace());
    // The stage route uses the lib/stage service which throws StageError with
    // status=403 when called by a non-host for host-only actions.
    const { StageError } = await import('@/lib/stage');
    mockInviteToStage.mockRejectedValueOnce(
      new (StageError as unknown as new (
        code: string,
        status: number,
        msg: string
      ) => Error)('forbidden', 403, 'Only the host can invite speakers.')
    );
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await POST(
      jsonRequest('POST', 'http://localhost/api/spaces/sp1/stage', {
        action: 'invite',
        targetIdentity: 'did:plc:listener2',
      }),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(403);
  });

  it('returns 403 when non-host tries to remove a speaker', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:listener',
      handle: 'bob.bsky.social',
    });
    mockGetSpaceById.mockResolvedValueOnce(makeSpace());
    const { StageError } = await import('@/lib/stage');
    mockRemoveFromStage.mockRejectedValueOnce(
      new (StageError as unknown as new (
        code: string,
        status: number,
        msg: string
      ) => Error)('forbidden', 403, 'Only the host can remove speakers.')
    );
    const { POST } = await import('@/app/api/spaces/[id]/stage/route');
    const res = await POST(
      jsonRequest('POST', 'http://localhost/api/spaces/sp1/stage', {
        action: 'remove',
        targetIdentity: 'did:plc:speaker',
      }),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
// OAuth state-mismatch rejection
// ---------------------------------------------------------------------------

describe('GET /api/auth/bluesky/callback — state mismatch', () => {
  it('returns 400 when state does not match session', async () => {
    cookieJar.set(
      'bs_spaces_session',
      Buffer.from(JSON.stringify({ oauthState: 'expected' }), 'utf8').toString('base64')
    );
    const { GET } = await import('@/app/api/auth/bluesky/callback/route');
    const req = new NextRequest(
      'http://localhost/api/auth/bluesky/callback?code=abc&state=wrong'
    );
    const res = await GET(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    // State validation is delegated to @atproto/oauth-client-node, which
    // rejects an unknown state inside callback(); the route maps any
    // callback failure (including a missing session) to a 400.
    expect(body.error).toBe('oauth_callback_failed');
  });
});

// ---------------------------------------------------------------------------
// Moderator (issue #459) never reaches isAdmin's other powers
// ---------------------------------------------------------------------------
//
// isAdmin (src/lib/admin.ts) grants four things besides /admin itself: the
// admin plan tier (src/lib/plans.ts), the host-eligibility bypass
// (src/lib/host-eligibility.ts), and the hostless-show/create-rate-limit
// bypasses (src/app/api/spaces/route.ts, both gated on a bare `isAdmin(user)`
// with no env override). All four share one proof: isAdmin never consults
// MODERATOR_DIDS, so a DID that is only a moderator is never `isAdmin`,
// whatever else is true. The two tests below exercise that through
// `resolvePlan` and `checkHostEligibility` directly, since those are the
// call sites a regression could plausibly widen to `canModerate`.

describe('A moderator never reaches isAdmin\'s other powers (issue #459)', () => {
  const MODERATOR = { did: 'did:plc:mod', handle: 'mod.test' };
  const MOD_ONLY_ENV = { MODERATOR_DIDS: MODERATOR.did };

  it('isAdmin never matches a MODERATOR_DIDS-only DID — the single predicate every other bypass is gated on', async () => {
    const { isAdmin, isModerator, canModerate } = await import('@/lib/admin');
    expect(isAdmin(MODERATOR, MOD_ONLY_ENV)).toBe(false);
    expect(isModerator(MODERATOR, MOD_ONLY_ENV)).toBe(true);
    expect(canModerate(MODERATOR, MOD_ONLY_ENV)).toBe(true);
  });

  it('resolvePlan resolves a moderator to Free, never the admin tier (src/lib/plans.ts)', async () => {
    const { resolvePlan } = await import('@/lib/plans');
    const now = new Date('2026-12-05T00:00:00Z');
    const resolved = resolvePlan(
      MODERATOR.did,
      { handle: MODERATOR.handle, giftPlan: null, giftPlanUntil: null },
      null,
      now,
      MOD_ONLY_ENV
    );
    expect(resolved).toEqual({ plan: 'free', source: 'free' });
  });

  it('checkHostEligibility does not bypass for a moderator: it still checks real follower/follow counts', async () => {
    const prevAdmin = process.env.ADMIN_DIDS;
    const prevMod = process.env.MODERATOR_DIDS;
    process.env.ADMIN_DIDS = '';
    process.env.MODERATOR_DIDS = MODERATOR.did;
    try {
      prisma.profileCountCache.findUnique.mockResolvedValue({
        followersCount: 5,
        followsCount: 2,
        fetchedAt: new Date(),
      });
      const { checkHostEligibility, MIN_FOLLOWERS, MIN_FOLLOWS } = await import('@/lib/host-eligibility');
      const result = await checkHostEligibility(MODERATOR, { failOpen: false });
      // An admin would short-circuit to { eligible: true, followers: 0,
      // follows: 0 } without ever reading the cache; a moderator falls
      // through to the real counts and the real thresholds, same as anyone.
      expect(prisma.profileCountCache.findUnique).toHaveBeenCalled();
      expect(result).toEqual({ eligible: false, followers: 5, follows: 2 });
      expect(5).toBeLessThan(MIN_FOLLOWERS);
      expect(2).toBeLessThan(MIN_FOLLOWS);
    } finally {
      process.env.ADMIN_DIDS = prevAdmin;
      process.env.MODERATOR_DIDS = prevMod;
    }
  });

  it('GET /api/admin/overview still 404s a moderator — admin-only, unwidened by canModerate', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(MODERATOR);
    const prevMod = process.env.MODERATOR_DIDS;
    process.env.MODERATOR_DIDS = MODERATOR.did;
    try {
      const { GET } = await import('@/app/api/admin/overview/route');
      const res = await GET();
      expect(res.status).toBe(404);
    } finally {
      process.env.MODERATOR_DIDS = prevMod;
    }
  });
});

// ---------------------------------------------------------------------------
// canJoinRestrictedSpace fails closed on an unrecognised audience (issue #740)
// ---------------------------------------------------------------------------
//
// A non-"public" audience that names no mode this build recognises (a value
// a newer version wrote, or a future mode, read by an older version during a
// rollback) must refuse every non-host viewer, not admit them.

describe('canJoinRestrictedSpace — fails closed on an unrecognised audience value (issue #740)', () => {
  it('refuses a stranger when the stored audience names no recognised mode', async () => {
    mockGetFollowedDids.mockResolvedValue(new Set());
    prisma.showInvite.findUnique.mockResolvedValue(null);
    const { canJoinRestrictedSpace } = await import('@/lib/audience');
    for (const audience of ['garbage', 'vip', '']) {
      const space = { id: 'sp1', hostId: 'did:plc:host', audience };
      expect(
        await canJoinRestrictedSpace(space, 'did:plc:viewer'),
        `audience "${audience}" should refuse a stranger`
      ).toBe(false);
    }
  });
});
