// tests/security/viewer-gate.test.ts
//
// Security invariant (issue #722): a viewer who cannot see a show — a listener
// the host blocked, or a signed-in user who fails a restricted show's audience
// gate — must be unable to tell that the show exists. Every route that
// resolves a show by id/slug must answer the *same* 404 `not_found` it answers
// for a space that does not exist at all, so the id/slug is not an existence
// oracle and no route leaks the show's title, on-air state, or like/share/
// reaction counts to someone who cannot see it.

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

vi.mock('@/lib/reaction-buffer', () => ({ bufferReaction: mockBufferReaction }));
vi.mock('@/lib/livekit', () => ({
  broadcastRoomData: mockBroadcast,
  roomNameForSpace: (id: string) => `space-${id}`,
}));
vi.mock('@/lib/db', () => ({ prisma: { user: { findUnique: mockFindUser } } }));
vi.mock('@/lib/stage', () => ({
  isBlocked: mockIsBlocked,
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
vi.mock('@/lib/session', () => ({ getCurrentUser: mockGetCurrentUser }));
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
vi.mock('@/lib/share-buffer', () => ({ bufferShare: mockBufferShare }));
vi.mock('@/lib/metrics', () => ({
  hasLiked: mockHasLiked,
  likeShow: mockLikeShow,
  unlikeShow: mockUnlikeShow,
}));
vi.mock('@/lib/spaces', () => ({
  getSpaceById: mockGetSpaceById,
  getSpaceBySlug: mockGetSpaceBySlug,
  resolveSpace: async (id: string) => (await mockGetSpaceById(id)) ?? (await mockGetSpaceBySlug(id)),
  defaultPublicOrigin: () => 'https://rabble.rodeo',
}));

import { POST as postReaction } from '@/app/api/spaces/[id]/reactions/route';
import { POST as postRemind } from '@/app/api/spaces/[id]/remind/route';
import { POST as postFollow } from '@/app/api/spaces/[id]/follow/route';
import { POST as postShare } from '@/app/api/spaces/[id]/shares/route';
import { GET as getLike } from '@/app/api/spaces/[id]/like/route';
import { GET as getStage } from '@/app/api/spaces/[id]/stage/route';

const USER = { did: 'did:plc:listener', handle: 'listener.bsky.social' };

// Every id/slug route that must not leak a show's existence to a viewer who
// cannot see it. Each returns a Promise<NextResponse> for a fixed id.
const GATED_ROUTES: Array<{ name: string; call: () => Promise<{ status: number; json: () => Promise<unknown> }> }> = [
  {
    name: 'POST /reactions',
    call: () =>
      postReaction(jsonRequest('POST', 'http://x/api/spaces/sp1/reactions'), {
        params: Promise.resolve({ id: 'sp1' }),
      }),
  },
  {
    name: 'POST /remind',
    call: () =>
      postRemind(
        jsonRequest('POST', 'http://localhost/api/spaces/sp1/remind', { on: true }),
        { params: Promise.resolve({ id: 'sp1' }) }
      ),
  },
  {
    name: 'POST /follow',
    call: () =>
      postFollow(
        jsonRequest('POST', 'http://localhost/api/spaces/sp1/follow', { on: true }),
        { params: Promise.resolve({ id: 'sp1' }) }
      ),
  },
  {
    name: 'POST /shares',
    call: () =>
      postShare(
        jsonRequest('POST', 'http://localhost/api/spaces/sp1/shares', { kind: 'intent' }),
        { params: Promise.resolve({ id: 'sp1' }) }
      ),
  },
  {
    name: 'GET /like',
    call: () =>
      getLike(jsonRequest('GET', 'http://localhost/api/spaces/sp1/like'), {
        params: Promise.resolve({ id: 'sp1' }),
      }),
  },
  {
    name: 'GET /stage',
    call: () =>
      getStage(jsonRequest('GET', 'http://localhost/api/spaces/sp1/stage'), {
        params: Promise.resolve({ id: 'sp1' }),
      }),
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  mockGetCurrentUser.mockResolvedValue(USER);
  mockGetSpaceBySlug.mockResolvedValue(null);
  mockIsBlocked.mockResolvedValue(false);
  mockCanJoinRestrictedSpace.mockResolvedValue(true);
});

describe('existence oracle is closed (issue #722)', () => {
  it('a blocked listener gets the same 404 not_found as a nonexistent space, on every route', async () => {
    // The reference: what a genuinely nonexistent space returns.
    mockGetSpaceById.mockResolvedValue(null);
    const reference = await GATED_ROUTES[0].call();
    expect(reference.status).toBe(404);
    const referenceBody = await reference.json();

    // Now a real, public show — but the viewer is blocked by the host.
    mockGetSpaceById.mockResolvedValue(makeSpace());
    mockIsBlocked.mockResolvedValue(true);
    for (const { name, call } of GATED_ROUTES) {
      const res = await call();
      expect(res.status, `${name} should 404 for a blocked listener`).toBe(404);
      expect(await res.json(), `${name} body should match the not-found envelope`).toEqual(
        referenceBody
      );
    }
  });

  it('an uninvited viewer of a restricted show gets the same 404 not_found on every route', async () => {
    mockGetSpaceById.mockResolvedValue(makeSpace({ audience: 'invited' }));
    mockCanJoinRestrictedSpace.mockResolvedValue(false);
    for (const { name, call } of GATED_ROUTES) {
      const res = await call();
      expect(res.status, `${name} should 404 for an uninvited viewer`).toBe(404);
      expect(await res.json(), `${name} should not leak show data`).toEqual({
        error: 'not_found',
      });
    }
  });

  it('does not invoke any side effect for a viewer who cannot access the show', async () => {
    mockGetSpaceById.mockResolvedValue(makeSpace({ audience: 'invited' }));
    mockCanJoinRestrictedSpace.mockResolvedValue(false);
    for (const { call } of GATED_ROUTES) await call();
    expect(mockBufferReaction).not.toHaveBeenCalled();
    expect(mockSetReminder).not.toHaveBeenCalled();
    expect(mockSetShowFollow).not.toHaveBeenCalled();
    expect(mockBufferShare).not.toHaveBeenCalled();
    expect(mockLikeShow).not.toHaveBeenCalled();
  });
});
