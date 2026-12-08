// tests/api/shares.test.ts
//
// Exercises POST /api/spaces/[id]/shares with mocked spaces. Unlike
// reactions this needs no session: the owner's decision on issue #458 is
// every tap counts, anonymous or not.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeSpace } from '../helpers/factories';
import { jsonRequest } from '../helpers/request';

const { mockGetSpaceById, mockGetSpaceBySlug, mockBufferShare, mockGetCurrentUser, mockCanJoinRestrictedSpace } =
  vi.hoisted(() => ({
    mockGetSpaceById: vi.fn(),
    mockGetSpaceBySlug: vi.fn(),
    mockBufferShare: vi.fn(async () => 1),
    mockGetCurrentUser: vi.fn(async () => null as { did: string } | null),
    mockCanJoinRestrictedSpace: vi.fn(async () => true),
  }));

vi.mock('@/lib/share-buffer', () => ({
  bufferShare: mockBufferShare,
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

vi.mock('@/lib/spaces', () => ({
  getSpaceById: mockGetSpaceById,
  getSpaceBySlug: mockGetSpaceBySlug,
  resolveSpace: async (id: string) => (await mockGetSpaceById(id)) ?? (await mockGetSpaceBySlug(id)),
}));

// The shared access gate (src/lib/space-access.ts) consults the stage-block
// table before the audience check; none of these viewers are blocked.
vi.mock('@/lib/db', () => ({
  prisma: { stageBlock: { findUnique: vi.fn(async () => null) } },
}));

import { POST } from '@/app/api/spaces/[id]/shares/route';

beforeEach(() => {
  vi.clearAllMocks();
  mockGetSpaceById.mockResolvedValue(makeSpace());
  mockBufferShare.mockResolvedValue(1);
  mockGetCurrentUser.mockResolvedValue(null);
  mockCanJoinRestrictedSpace.mockResolvedValue(true);
});

async function post(id = 'sp1', body?: unknown): Promise<Response> {
  return POST(jsonRequest('POST', 'http://localhost/api/spaces/' + id + '/shares', body), {
    params: Promise.resolve({ id }),
  });
}

describe('POST /api/spaces/[id]/shares', () => {
  it('needs no session: an anonymous tap is buffered', async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(mockBufferShare).toHaveBeenCalledWith({ spaceId: 'sp1', kind: 'intent' });
  });

  it('returns 404 when the space does not exist', async () => {
    mockGetSpaceById.mockResolvedValue(null);
    mockGetSpaceBySlug.mockResolvedValue(null);
    const res = await post();
    expect(res.status).toBe(404);
    expect(mockBufferShare).not.toHaveBeenCalled();
  });

  it('buffers the share and returns the running count', async () => {
    mockBufferShare.mockResolvedValue(7);
    const res = await post('sp1', { kind: 'copy_link' });
    expect(res.status).toBe(200);
    expect(mockBufferShare).toHaveBeenCalledWith({ spaceId: 'sp1', kind: 'copy_link' });
    await expect(res.json()).resolves.toEqual({ shareCount: 7 });
  });

  it('falls back to slug lookup when id does not match', async () => {
    mockGetSpaceById.mockResolvedValue(null);
    mockGetSpaceBySlug.mockResolvedValue(makeSpace({ id: 'sp-slug' }));
    await post('some-slug');
    expect(mockGetSpaceBySlug).toHaveBeenCalledWith('some-slug');
    expect(mockBufferShare).toHaveBeenCalledWith(expect.objectContaining({ spaceId: 'sp-slug' }));
  });

  it('falls back to the intent kind for an unknown value or an empty body', async () => {
    await post('sp1', { kind: 'nonsense' });
    expect(mockBufferShare).toHaveBeenLastCalledWith({ spaceId: 'sp1', kind: 'intent' });
    await post('sp1');
    expect(mockBufferShare).toHaveBeenLastCalledWith({ spaceId: 'sp1', kind: 'intent' });
  });

  describe('a restricted show (issue #331)', () => {
    it('404s an anonymous caller instead of buffering a share', async () => {
      mockGetSpaceById.mockResolvedValue(makeSpace({ audience: 'invited' }));
      const res = await post();
      expect(res.status).toBe(404);
      expect(mockBufferShare).not.toHaveBeenCalled();
    });

    it('404s a signed-in caller who fails the join gate', async () => {
      mockGetSpaceById.mockResolvedValue(makeSpace({ audience: 'followers' }));
      mockGetCurrentUser.mockResolvedValue({ did: 'did:plc:outsider' });
      mockCanJoinRestrictedSpace.mockResolvedValue(false);
      const res = await post();
      expect(res.status).toBe(404);
      expect(mockBufferShare).not.toHaveBeenCalled();
    });

    it('buffers a share for a viewer who clears the gate', async () => {
      mockGetSpaceById.mockResolvedValue(makeSpace({ audience: 'followers' }));
      mockGetCurrentUser.mockResolvedValue({ did: 'did:plc:friend' });
      mockCanJoinRestrictedSpace.mockResolvedValue(true);
      const res = await post();
      expect(res.status).toBe(200);
      expect(mockBufferShare).toHaveBeenCalledWith({ spaceId: 'sp1', kind: 'intent' });
    });

    it('buffers a share for the host without checking the gate', async () => {
      const space = makeSpace({ audience: 'invited' });
      mockGetSpaceById.mockResolvedValue(space);
      mockGetCurrentUser.mockResolvedValue({ did: space.hostId });
      const res = await post();
      expect(res.status).toBe(200);
      expect(mockCanJoinRestrictedSpace).not.toHaveBeenCalled();
      expect(mockBufferShare).toHaveBeenCalledWith({ spaceId: 'sp1', kind: 'intent' });
    });
  });
});
