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
  audienceHasMode,
  audienceModes,
  canJoinRestrictedSpace,
  encodeAudienceModes,
  isRestrictedAudience,
  isValidAudience,
  isValidDidString,
  listShowInvites,
  normalizeAudience,
  setShowInvites,
  SPACE_AUDIENCE,
} from '@/lib/audience';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('isValidAudience', () => {
  it('accepts the four single-mode values', () => {
    expect(isValidAudience('public')).toBe(true);
    expect(isValidAudience('followers')).toBe(true);
    expect(isValidAudience('following')).toBe(true);
    expect(isValidAudience('invited')).toBe(true);
    expect(isValidAudience('unlisted')).toBe(false);
    expect(isValidAudience(42)).toBe(false);
  });

  it('accepts a comma-joined, OR\'d combination of modes (issue #675)', () => {
    expect(isValidAudience('followers,invited')).toBe(true);
    expect(isValidAudience('followers,following,invited')).toBe(true);
    expect(isValidAudience('invited,followers')).toBe(true);
  });

  it('rejects a repeated mode, an unknown mode, or "public" mixed with a mode', () => {
    expect(isValidAudience('followers,followers')).toBe(false);
    expect(isValidAudience('followers,unlisted')).toBe(false);
    expect(isValidAudience('public,followers')).toBe(false);
    expect(isValidAudience('')).toBe(false);
  });
});

describe('isRestrictedAudience', () => {
  it('is false only for public', () => {
    expect(isRestrictedAudience('public')).toBe(false);
    expect(isRestrictedAudience('followers')).toBe(true);
    expect(isRestrictedAudience('following')).toBe(true);
    expect(isRestrictedAudience('invited')).toBe(true);
    expect(isRestrictedAudience('followers,invited')).toBe(true);
  });
});

describe('audienceModes / encodeAudienceModes / normalizeAudience / audienceHasMode', () => {
  it('parses "public" as an empty set and a combo into canonical order', () => {
    expect(audienceModes('public')).toEqual([]);
    expect(audienceModes('invited')).toEqual(['invited']);
    expect(audienceModes('invited,followers')).toEqual(['followers', 'invited']);
  });

  it('encodes a set of modes in canonical order, de-duplicated, "public" for empty', () => {
    expect(encodeAudienceModes([])).toBe('public');
    expect(encodeAudienceModes(['invited'])).toBe('invited');
    expect(encodeAudienceModes(['invited', 'followers', 'invited'])).toBe('followers,invited');
  });

  it('normalizes whatever order/duplicates a caller sent into the canonical form', () => {
    expect(normalizeAudience('invited,followers')).toBe('followers,invited');
    expect(normalizeAudience('public')).toBe('public');
    expect(normalizeAudience('following')).toBe('following');
  });

  it('reports whether a mode is among the OR\'d set', () => {
    expect(audienceHasMode('followers,invited', SPACE_AUDIENCE.INVITED)).toBe(true);
    expect(audienceHasMode('followers,invited', SPACE_AUDIENCE.FOLLOWING)).toBe(false);
    expect(audienceHasMode('public', SPACE_AUDIENCE.INVITED)).toBe(false);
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

  it('a multi-select combo (issue #675) lets in a viewer who clears any one of the OR\'d modes', async () => {
    m.getFollowedDids.mockResolvedValue(new Set());
    m.findUnique.mockResolvedValue({ spaceId: 'sp1' });
    const combo = { ...space, audience: 'followers,invited' };
    expect(await canJoinRestrictedSpace(combo, 'did:plc:viewer')).toBe(true);
  });

  it('a multi-select combo refuses a viewer who clears none of the OR\'d modes', async () => {
    m.getFollowedDids.mockResolvedValue(new Set());
    m.findUnique.mockResolvedValue(null);
    const combo = { ...space, audience: 'followers,following,invited' };
    expect(await canJoinRestrictedSpace(combo, 'did:plc:viewer')).toBe(false);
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
