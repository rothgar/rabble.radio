// tests/api/viewer-gate-routes.test.ts
//
// A viewer who cannot see a show — a listener the host blocked, or a
// signed-in user who fails a restricted show's audience gate — must get the
// same 404 from every route that resolves a show by id/slug that
// GET /api/spaces/[id] gives them, not a 200 that leaks the show's existence
// and lets them act on it (issue #722).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeSpace } from '../helpers/factories';
import { jsonRequest } from '../helpers/request';

const {
  mockGetCurrentUser,
  mockGetSpaceById,
  mockGetSpaceBySlug,
  mockBufferReaction,
  mockBroadcast,
  mockFindUser,
  mockIsBlocked,
  mockCanJoinRestrictedSpace,
  mockSetReminder,
  mockHasReminder,
  mockSetShowFollow,
  mockHasShowFollow,
  mockBufferShare,
  mockHasLiked,
  mockLikeShow,
  mockUnlikeShow,
} = vi.hoisted(() => ({
  mockGetCurrentUser: vi.fn(),
  mockGetSpaceById: vi.fn(),
  mockGetSpaceBySlug: vi.fn(),
  mockBufferReaction: vi.fn(async () => 1),
  mockBroadcast: vi.fn(async () => true),
  mockFindUser: vi.fn(async () => null),
  mockIsBlocked: vi.fn(async () => false),
  mockCanJoinRestrictedSpace: vi.fn(async () => true),
  mockSetReminder: vi.fn(async () => true),
  mockHasReminder: vi.fn(async () => false),
  mockSetShowFollow: vi.fn(async () => true),
  mockHasShowFollow: vi.fn(async () => false),
  mockBufferShare: vi.fn(async () => 1),
  mockHasLiked: vi.fn(async () => false),
  mockLikeShow: vi.fn(async () => ({ likeCount: 1, liked: true })),
  mockUnlikeShow: vi.fn(async () => ({ likeCount: 0, liked: false })),
}));

vi.mock('@/lib/reaction-buffer', () => ({
  bufferReaction: mockBufferReaction,
}));

vi.mock('@/lib/livekit', () => ({
  broadcastRoomData: mockBroadcast,
  roomNameForSpace: (id: string) => `space-${id}`,
}));

vi.mock('@/lib/db', () => ({
  prisma: { user: { findUnique: mockFindUser } },
}));

vi.mock('@/lib/stage', () => ({
  isBlocked: mockIsBlocked,
  // The stage route imports these; they are never reached before the access
  // gate 404s, but they must resolve so the module loads.
  acceptStageInvite: vi.fn(),
  blockFromSpace: vi.fn(),
  claimHost: vi.fn(),
  declineStageInvite: vi.fn(),
  getPendingInvite: vi.fn(async () => null),
  inviteToStage: vi.fn(),
  kickFromSpace: vi.fn(),
  leaveStage: vi.fn(),
  listActiveSpeakers: vi.fn(async () => []),
  muteSpeaker: vi.fn(),
  removeFromStage: vi.fn(),
  StageError: class StageError extends Error {},
}));

vi.mock('@/lib/session', () => ({
  getCurrentUser: mockGetCurrentUser,
}));

vi.mock('@/lib/audience', () => ({
  canJoinRestrictedSpace: mockCanJoinRestrictedSpace,
  isRestrictedAudience: (audience: string) => audience !== 'public',
  SPACE_AUDIENCE: {
    PUBLIC: 'public',
    FOLLOWERS: 'followers',
    FOLLOWING: 'following',
    INVITED: 'invited',
  },
}));

vi.mock('@/lib/reminders', () => ({
  hasReminder: mockHasReminder,
  setReminder: mockSetReminder,
}));

vi.mock('@/lib/show-follows', () => ({
  hasShowFollow: mockHasShowFollow,
  setShowFollow: mockSetShowFollow,
}));

vi.mock('@/lib/share-buffer', () => ({
  bufferShare: mockBufferShare,
}));

vi.mock('@/lib/metrics', () => ({
  hasLiked: mockHasLiked,
  likeShow: mockLikeShow,
  unlikeShow: mockUnlikeShow,
}));

vi.mock('@/lib/spaces', () => ({
  getSpaceById: mockGetSpaceById,
  getSpaceBySlug: mockGetSpaceBySlug,
  resolveSpace: async (id: string) =>
    (await mockGetSpaceById(id)) ?? (await mockGetSpaceBySlug(id)),
  defaultPublicOrigin: () => 'https://rabble.rodeo',
}));

import { POST as postReaction } from '@/app/api/spaces/[id]/reactions/route';
import { POST as postRemind } from '@/app/api/spaces/[id]/remind/route';
import { POST as postFollow } from '@/app/api/spaces/[id]/follow/route';
import { POST as postShare } from '@/app/api/spaces/[id]/shares/route';
import { GET as getLike } from '@/app/api/spaces/[id]/like/route';
import { GET as getStage } from '@/app/api/spaces/[id]/stage/route';

const USER = { did: 'did:plc:listener', handle: 'listener.bsky.social' };

beforeEach(() => {
  vi.clearAllMocks();
  mockGetCurrentUser.mockResolvedValue(USER);
  mockGetSpaceBySlug.mockResolvedValue(null);
  // Safe defaults; individual tests override to model a block or a failing
  // audience gate.
  mockIsBlocked.mockResolvedValue(false);
  mockCanJoinRestrictedSpace.mockResolvedValue(true);
});

// --- The two cases the triage reproduced (kept verbatim) -----------------

describe('a listener the host blocked', () => {
  it('gets 404, not 200, posting a reaction to a public show', async () => {
    mockGetSpaceById.mockResolvedValue(makeSpace()); // public show
    mockIsBlocked.mockResolvedValue(true);
    const res = await postReaction(
      jsonRequest('POST', 'http://localhost/api/spaces/sp1/reactions'),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(404);
    expect(mockBufferReaction).not.toHaveBeenCalled();
  });
});

describe("a viewer who fails a restricted show's audience gate", () => {
  it('gets 404, not 200, setting a reminder on an invited-only show', async () => {
    mockGetSpaceById.mockResolvedValue(makeSpace({ audience: 'invited' }));
    mockCanJoinRestrictedSpace.mockResolvedValue(false);
    const res = await postRemind(
      jsonRequest('POST', 'http://localhost/api/spaces/sp1/remind', { on: true }),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(404);
    expect(mockSetReminder).not.toHaveBeenCalled();
  });
});

// --- Every other id/slug route answers the same 404 ----------------------

describe('a blocked listener on a public show is refused everywhere', () => {
  beforeEach(() => {
    mockGetSpaceById.mockResolvedValue(makeSpace()); // public
    mockIsBlocked.mockResolvedValue(true);
  });

  it('cannot post a reaction', async () => {
    const res = await postReaction(
      jsonRequest('POST', 'http://localhost/api/spaces/sp1/reactions'),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(404);
    expect(mockBufferReaction).not.toHaveBeenCalled();
  });

  it('cannot set a reminder', async () => {
    const res = await postRemind(
      jsonRequest('POST', 'http://localhost/api/spaces/sp1/remind', { on: true }),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(404);
    expect(mockSetReminder).not.toHaveBeenCalled();
  });

  it('cannot follow the show', async () => {
    const res = await postFollow(
      jsonRequest('POST', 'http://localhost/api/spaces/sp1/follow', { on: true }),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(404);
    expect(mockSetShowFollow).not.toHaveBeenCalled();
  });

  it('cannot record a share tap', async () => {
    const res = await postShare(
      jsonRequest('POST', 'http://localhost/api/spaces/sp1/shares', { kind: 'intent' }),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(404);
    expect(mockBufferShare).not.toHaveBeenCalled();
  });

  it('cannot read the like count (existence oracle closed)', async () => {
    const res = await getLike(
      jsonRequest('GET', 'http://localhost/api/spaces/sp1/like'),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(404);
  });

  it('cannot read its own stage status (existence oracle closed)', async () => {
    const res = await getStage(
      jsonRequest('GET', 'http://localhost/api/spaces/sp1/stage'),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(404);
  });
});

describe('a viewer who fails a restricted show’s audience gate is refused everywhere', () => {
  beforeEach(() => {
    mockGetSpaceById.mockResolvedValue(makeSpace({ audience: 'invited' }));
    mockCanJoinRestrictedSpace.mockResolvedValue(false);
  });

  it('cannot post a reaction', async () => {
    const res = await postReaction(
      jsonRequest('POST', 'http://localhost/api/spaces/sp1/reactions'),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(404);
    expect(mockBufferReaction).not.toHaveBeenCalled();
  });

  it('cannot set a reminder', async () => {
    const res = await postRemind(
      jsonRequest('POST', 'http://localhost/api/spaces/sp1/remind', { on: true }),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(404);
    expect(mockSetReminder).not.toHaveBeenCalled();
  });

  it('cannot follow the show', async () => {
    const res = await postFollow(
      jsonRequest('POST', 'http://localhost/api/spaces/sp1/follow', { on: true }),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(404);
    expect(mockSetShowFollow).not.toHaveBeenCalled();
  });

  it('cannot record a share tap', async () => {
    const res = await postShare(
      jsonRequest('POST', 'http://localhost/api/spaces/sp1/shares', { kind: 'intent' }),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(404);
    expect(mockBufferShare).not.toHaveBeenCalled();
  });

  it('cannot read the like count', async () => {
    const res = await getLike(
      jsonRequest('GET', 'http://localhost/api/spaces/sp1/like'),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(404);
  });

  it('cannot read its own stage status', async () => {
    const res = await getStage(
      jsonRequest('GET', 'http://localhost/api/spaces/sp1/stage'),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(404);
  });
});

// --- The gate must not over-reach: a legitimate viewer still gets through ---

describe('an allowed viewer is not refused', () => {
  it('an invited viewer on an invited-only show can read the like count', async () => {
    mockGetSpaceById.mockResolvedValue(makeSpace({ audience: 'invited' }));
    mockCanJoinRestrictedSpace.mockResolvedValue(true);
    const res = await getLike(
      jsonRequest('GET', 'http://localhost/api/spaces/sp1/like'),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(200);
  });

  it('an anonymous viewer can still read a public show’s like count', async () => {
    mockGetCurrentUser.mockResolvedValue(null); // signed out
    mockGetSpaceById.mockResolvedValue(makeSpace()); // public
    const res = await getLike(
      jsonRequest('GET', 'http://localhost/api/spaces/sp1/like'),
      { params: Promise.resolve({ id: 'sp1' }) }
    );
    expect(res.status).toBe(200);
  });
});
