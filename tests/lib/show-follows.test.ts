// tests/lib/show-follows.test.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  upsert: vi.fn(),
  deleteMany: vi.fn(),
  findUnique: vi.fn(),
  findMany: vi.fn(),
  updateMany: vi.fn(),
  spaceFindMany: vi.fn(),
  participationFindMany: vi.fn(async (): Promise<{ spaceId: string; identity: string }[]> => []),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    showFollow: m,
    space: { findMany: m.spaceFindMany },
    showParticipation: { findMany: m.participationFindMany },
  },
}));

import {
  getFollowedSpaceIds,
  hasShowFollow,
  resetShowFollowNotifications,
  setShowFollow,
  takeDueShowFollows,
} from '@/lib/show-follows';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('setShowFollow / hasShowFollow', () => {
  it('upserts when turning on and deletes when turning off', async () => {
    expect(await setShowFollow('sp1', 'did:a', true)).toBe(true);
    expect(m.upsert).toHaveBeenCalledWith({
      where: { spaceId_did: { spaceId: 'sp1', did: 'did:a' } },
      create: { spaceId: 'sp1', did: 'did:a' },
      update: {},
    });
    expect(await setShowFollow('sp1', 'did:a', false)).toBe(false);
    expect(m.deleteMany).toHaveBeenCalledWith({ where: { spaceId: 'sp1', did: 'did:a' } });
  });

  it('reports whether a follow exists', async () => {
    m.findUnique.mockResolvedValueOnce({ spaceId: 'sp1', did: 'did:a' });
    expect(await hasShowFollow('sp1', 'did:a')).toBe(true);
    m.findUnique.mockResolvedValueOnce(null);
    expect(await hasShowFollow('sp1', 'did:a')).toBe(false);
  });
});

describe('getFollowedSpaceIds', () => {
  it('returns an empty set for anonymous viewers without querying', async () => {
    expect(await getFollowedSpaceIds(null, ['sp1'])).toEqual(new Set());
    expect(m.findMany).not.toHaveBeenCalled();
  });

  it('returns the subset of shows followed', async () => {
    m.findMany.mockResolvedValueOnce([{ spaceId: 'sp2' }]);
    expect(await getFollowedSpaceIds('did:a', ['sp1', 'sp2'])).toEqual(new Set(['sp2']));
  });
});

describe('resetShowFollowNotifications', () => {
  it('clears notifiedAt for the show so the next live session fires fresh', async () => {
    await resetShowFollowNotifications('sp1');
    expect(m.updateMany).toHaveBeenCalledWith({
      where: { spaceId: 'sp1', notifiedAt: { not: null } },
      data: { notifiedAt: null },
    });
  });
});

describe('takeDueShowFollows', () => {
  it('returns one due item per live followed show and marks them notified', async () => {
    const NOW = new Date('2026-11-07T00:00:00Z');
    m.findMany.mockResolvedValueOnce([
      {
        spaceId: 'sp1',
        space: {
          title: 'The Weekly Show',
          host: { did: 'did:h', handle: 'h.test', displayName: null, avatarUrl: null },
        },
      },
    ]);
    const due = await takeDueShowFollows('did:a', NOW);
    // Filters on the follow row's own relation to its Space, so no list of
    // followed ids is ever spread into a second query's `in:` filter.
    expect(m.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { did: 'did:a', notifiedAt: null, space: { isLive: true } } })
    );
    expect(m.spaceFindMany).not.toHaveBeenCalled();
    expect(due).toEqual([
      {
        spaceId: 'sp1',
        title: 'The Weekly Show',
        host: { did: 'did:h', handle: 'h.test', displayName: null, avatarUrl: null },
      },
    ]);
    expect(m.updateMany).toHaveBeenCalledWith({
      where: { did: 'did:a', spaceId: { in: ['sp1'] } },
      data: { notifiedAt: NOW },
    });
  });

  it('does not surface a show the viewer is already present in', async () => {
    const NOW = new Date('2026-12-01T00:00:00Z');
    m.findMany.mockResolvedValueOnce([
      {
        spaceId: 'sp1',
        space: {
          title: 'The Weekly Show',
          host: { did: 'did:h', handle: 'h.test', displayName: null, avatarUrl: null },
        },
      },
    ]);
    m.participationFindMany.mockResolvedValueOnce([{ spaceId: 'sp1', identity: 'did:a' }]);
    const due = await takeDueShowFollows('did:a', NOW);
    expect(due).toEqual([]);
    expect(m.updateMany).not.toHaveBeenCalled();
  });

  it('does not write when nothing is live and followed', async () => {
    m.findMany.mockResolvedValueOnce([]);
    expect(await takeDueShowFollows('did:a')).toEqual([]);
    expect(m.updateMany).not.toHaveBeenCalled();
  });

  it('keeps only the batches that already committed when a later updateMany batch fails', async () => {
    // 95 due items force the marking loop into two batches (90 + 5,
    // BIND_CHUNK_SIZE). The first batch's updateMany succeeds and commits
    // notifiedAt; the second rejects. The function must not throw past the
    // committed batch and must not return the failed batch's items as if
    // they were delivered (issue #325/#326 review).
    const NOW = new Date('2026-12-01T00:00:00Z');
    const follows = Array.from({ length: 95 }, (_, i) => ({
      spaceId: `sp${i}`,
      space: {
        title: `Show ${i}`,
        host: { did: `did:h${i}`, handle: `h${i}.test`, displayName: null, avatarUrl: null },
      },
    }));
    m.findMany.mockResolvedValueOnce(follows);
    m.updateMany.mockResolvedValueOnce({ count: 90 }).mockRejectedValueOnce(new Error('boom'));

    const due = await takeDueShowFollows('did:a', NOW);

    expect(due).toHaveLength(90);
    expect(due.map((d) => d.spaceId)).toEqual(follows.slice(0, 90).map((f) => f.spaceId));
    expect(m.updateMany).toHaveBeenCalledTimes(2);
  });
});
