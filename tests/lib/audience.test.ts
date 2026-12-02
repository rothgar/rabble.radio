// tests/lib/audience.test.ts
//
// Exercises the join gate for a restricted show (issue #331): who counts
// as a follower, who counts as followed, and the invite allowlist.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  findUnique: vi.fn(),
  findMany: vi.fn(),
  deleteMany: vi.fn(),
  createMany: vi.fn(),
  getFollowedDids: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    showInvite: {
      findUnique: m.findUnique,
      findMany: m.findMany,
      deleteMany: m.deleteMany,
      createMany: m.createMany,
    },
  },
}));
vi.mock('@/lib/follows', () => ({ getFollowedDids: m.getFollowedDids }));

import {
  canJoinRestrictedSpace,
  isRestrictedAudience,
  isValidAudience,
  isValidDidString,
  listShowInvites,
  setShowInvites,
  SPACE_AUDIENCE,
} from '@/lib/audience';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('isValidAudience', () => {
  it('accepts exactly the four known values', () => {
    expect(isValidAudience('public')).toBe(true);
    expect(isValidAudience('followers')).toBe(true);
    expect(isValidAudience('following')).toBe(true);
    expect(isValidAudience('invited')).toBe(true);
    expect(isValidAudience('unlisted')).toBe(false);
    expect(isValidAudience(42)).toBe(false);
  });
});

describe('isRestrictedAudience', () => {
  it('is false only for public', () => {
    expect(isRestrictedAudience('public')).toBe(false);
    expect(isRestrictedAudience('followers')).toBe(true);
    expect(isRestrictedAudience('following')).toBe(true);
    expect(isRestrictedAudience('invited')).toBe(true);
  });
});

describe('isValidDidString', () => {
  it('accepts did:plc and did:web DIDs', () => {
    expect(isValidDidString('did:plc:abc123')).toBe(true);
    expect(isValidDidString('did:web:example.com')).toBe(true);
  });

  it('rejects non-DID strings and the wrong type', () => {
    expect(isValidDidString('alice.bsky.social')).toBe(false);
    expect(isValidDidString('')).toBe(false);
    expect(isValidDidString(null)).toBe(false);
    expect(isValidDidString('did:plc:' + 'a'.repeat(3000))).toBe(false);
  });
});

describe('canJoinRestrictedSpace', () => {
  const space = { id: 'sp1', hostId: 'did:plc:host', audience: SPACE_AUDIENCE.FOLLOWERS };

  it('"followers": lets in a viewer who follows the host', async () => {
    m.getFollowedDids.mockResolvedValue(new Set(['did:plc:host']));
    expect(await canJoinRestrictedSpace(space, 'did:plc:viewer')).toBe(true);
    expect(m.getFollowedDids).toHaveBeenCalledWith('did:plc:viewer');
  });

  it('"followers": refuses a viewer who does not follow the host', async () => {
    m.getFollowedDids.mockResolvedValue(new Set());
    expect(await canJoinRestrictedSpace(space, 'did:plc:viewer')).toBe(false);
  });

  it('"following": lets in a viewer the host follows', async () => {
    m.getFollowedDids.mockResolvedValue(new Set(['did:plc:viewer']));
    const following = { ...space, audience: SPACE_AUDIENCE.FOLLOWING };
    expect(await canJoinRestrictedSpace(following, 'did:plc:viewer')).toBe(true);
    expect(m.getFollowedDids).toHaveBeenCalledWith('did:plc:host');
  });

  it('"following": refuses a viewer the host does not follow', async () => {
    m.getFollowedDids.mockResolvedValue(new Set());
    const following = { ...space, audience: SPACE_AUDIENCE.FOLLOWING };
    expect(await canJoinRestrictedSpace(following, 'did:plc:viewer')).toBe(false);
  });

  it('"invited": lets in a viewer on the allowlist', async () => {
    m.findUnique.mockResolvedValue({ spaceId: 'sp1' });
    const invited = { ...space, audience: SPACE_AUDIENCE.INVITED };
    expect(await canJoinRestrictedSpace(invited, 'did:plc:viewer')).toBe(true);
    expect(m.findUnique).toHaveBeenCalledWith({
      where: { spaceId_did: { spaceId: 'sp1', did: 'did:plc:viewer' } },
      select: { spaceId: true },
    });
  });

  it('"invited": refuses a viewer not on the allowlist', async () => {
    m.findUnique.mockResolvedValue(null);
    const invited = { ...space, audience: SPACE_AUDIENCE.INVITED };
    expect(await canJoinRestrictedSpace(invited, 'did:plc:viewer')).toBe(false);
  });
});

describe('listShowInvites / setShowInvites', () => {
  it('replaces the allowlist as a set, de-duplicated by DID', async () => {
    await setShowInvites('sp1', [
      { did: 'did:plc:a', handle: 'a.bsky.social' },
      { did: 'did:plc:b' },
      { did: 'did:plc:a', handle: 'ignored-duplicate' },
    ]);
    expect(m.deleteMany).toHaveBeenCalledWith({ where: { spaceId: 'sp1' } });
    expect(m.createMany).toHaveBeenCalledWith({
      data: [
        { spaceId: 'sp1', did: 'did:plc:a', handle: 'a.bsky.social' },
        { spaceId: 'sp1', did: 'did:plc:b', handle: null },
      ],
    });
  });

  it('clears the allowlist without inserting when given an empty set', async () => {
    await setShowInvites('sp1', []);
    expect(m.deleteMany).toHaveBeenCalledWith({ where: { spaceId: 'sp1' } });
    expect(m.createMany).not.toHaveBeenCalled();
  });

  it('lists invites oldest first', async () => {
    m.findMany.mockResolvedValue([{ did: 'did:plc:a', handle: null }]);
    expect(await listShowInvites('sp1')).toEqual([{ did: 'did:plc:a', handle: null }]);
    expect(m.findMany).toHaveBeenCalledWith({
      where: { spaceId: 'sp1' },
      orderBy: { createdAt: 'asc' },
      select: { did: true, handle: true },
    });
  });
});
