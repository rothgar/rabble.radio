// tests/lib/feed-token.test.ts
//
// getOrCreateFollowingFeedToken mints a listener's capability-URL feed
// token once and reuses it after (issue #241).

import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  findUnique: vi.fn(),
  updateMany: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: { user: { findUnique: m.findUnique, updateMany: m.updateMany } },
}));

import { getOrCreateFollowingFeedToken } from '@/lib/feed-token';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('getOrCreateFollowingFeedToken', () => {
  it('returns the existing token without writing', async () => {
    m.findUnique.mockResolvedValueOnce({ followingFeedToken: 'abc123' });
    const token = await getOrCreateFollowingFeedToken('did:plc:me');
    expect(token).toBe('abc123');
    expect(m.findUnique).toHaveBeenCalledWith({
      where: { did: 'did:plc:me' },
      select: { followingFeedToken: true },
    });
    expect(m.updateMany).not.toHaveBeenCalled();
  });

  it('mints and persists a long, unguessable token when none exists', async () => {
    m.findUnique.mockResolvedValueOnce({ followingFeedToken: null });
    m.updateMany.mockResolvedValueOnce({ count: 1 });
    const token = await getOrCreateFollowingFeedToken('did:plc:me');
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(m.updateMany).toHaveBeenCalledWith({
      where: { did: 'did:plc:me', followingFeedToken: null },
      data: { followingFeedToken: token },
    });
  });

  it('mints different tokens for different listeners', async () => {
    m.findUnique.mockResolvedValue({ followingFeedToken: null });
    m.updateMany.mockResolvedValue({ count: 1 });
    const a = await getOrCreateFollowingFeedToken('did:plc:a');
    const b = await getOrCreateFollowingFeedToken('did:plc:b');
    expect(a).not.toBe(b);
  });

  it('reads back the winning token when a concurrent mint wins the race', async () => {
    m.findUnique.mockResolvedValueOnce({ followingFeedToken: null });
    m.updateMany.mockResolvedValueOnce({ count: 0 });
    m.findUnique.mockResolvedValueOnce({ followingFeedToken: 'winner-token' });
    const token = await getOrCreateFollowingFeedToken('did:plc:me');
    expect(token).toBe('winner-token');
    expect(m.findUnique).toHaveBeenCalledTimes(2);
  });
});
