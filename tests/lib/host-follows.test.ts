// tests/lib/host-follows.test.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  upsert: vi.fn(),
  deleteMany: vi.fn(),
  findUnique: vi.fn(),
  findMany: vi.fn(),
  updateMany: vi.fn(),
  spaceFindMany: vi.fn(),
  userFindMany: vi.fn(),
  participationFindMany: vi.fn(async (): Promise<{ spaceId: string; identity: string }[]> => []),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    hostFollow: m,
    space: { findMany: m.spaceFindMany },
    user: { findMany: m.userFindMany },
    showParticipation: { findMany: m.participationFindMany },
  },
}));

import {
  getAllFollowedHostDids,
  getFollowedHostDids,
  hasHostFollow,
  resetHostFollowNotifications,
  setHostFollow,
  takeDueHostFollows,
} from '@/lib/host-follows';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('setHostFollow / hasHostFollow', () => {
  it('upserts when turning on and deletes when turning off', async () => {
    expect(await setHostFollow('did:h', 'did:a', true)).toBe(true);
    // A follow made with the in-app button always notifies (issue #977).
    expect(m.upsert).toHaveBeenCalledWith({
      where: { hostDid_did: { hostDid: 'did:h', did: 'did:a' } },
      create: { hostDid: 'did:h', did: 'did:a', notify: true },
      update: {},
    });
    expect(await setHostFollow('did:h', 'did:a', false)).toBe(false);
    expect(m.deleteMany).toHaveBeenCalledWith({ where: { hostDid: 'did:h', did: 'did:a' } });
  });

  it('reports whether a follow exists', async () => {
    m.findUnique.mockResolvedValueOnce({ hostDid: 'did:h', did: 'did:a' });
    expect(await hasHostFollow('did:h', 'did:a')).toBe(true);
    m.findUnique.mockResolvedValueOnce(null);
    expect(await hasHostFollow('did:h', 'did:a')).toBe(false);
  });
});

describe('getFollowedHostDids', () => {
  it('returns an empty set for anonymous viewers without querying', async () => {
    expect(await getFollowedHostDids(null, ['did:h'])).toEqual(new Set());
    expect(m.findMany).not.toHaveBeenCalled();
  });

  it('returns the subset of hosts followed', async () => {
    m.findMany.mockResolvedValueOnce([{ hostDid: 'did:h2' }]);
    expect(await getFollowedHostDids('did:a', ['did:h1', 'did:h2'])).toEqual(new Set(['did:h2']));
  });
});

describe('getAllFollowedHostDids', () => {
  it('returns every host the listener follows, manual or imported', async () => {
    m.findMany.mockResolvedValueOnce([{ hostDid: 'did:h1' }, { hostDid: 'did:h2' }]);
    expect(await getAllFollowedHostDids('did:a')).toEqual(['did:h1', 'did:h2']);
    expect(m.findMany).toHaveBeenCalledWith({ where: { did: 'did:a' }, select: { hostDid: true } });
  });

  it('returns an empty array when nothing is followed', async () => {
    m.findMany.mockResolvedValueOnce([]);
    expect(await getAllFollowedHostDids('did:a')).toEqual([]);
  });
});

describe('resetHostFollowNotifications', () => {
  it('clears notifiedAt for the host so the next live session fires fresh', async () => {
    await resetHostFollowNotifications('did:h');
    expect(m.updateMany).toHaveBeenCalledWith({
      where: { hostDid: 'did:h', notifiedAt: { not: null } },
      data: { notifiedAt: null },
    });
  });
});

describe('takeDueHostFollows', () => {
  it('returns one due item per live followed host and marks them notified', async () => {
    const NOW = new Date('2026-11-07T00:00:00Z');
    m.spaceFindMany.mockResolvedValueOnce([
      {
        id: 'sp1',
        title: 'Live now',
        hostId: 'did:h',
        host: { did: 'did:h', handle: 'h.test', displayName: null, avatarUrl: null },
        speakers: [],
      },
    ]);
    m.findMany.mockResolvedValueOnce([{ hostDid: 'did:h' }]);
    const due = await takeDueHostFollows('did:a', NOW);
    expect(m.spaceFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { isLive: true } }));
    // Bounded by who is on air, not by how many hosts the viewer follows,
    // and only follows whose bell is on (issue #977).
    expect(m.findMany).toHaveBeenCalledWith({
      where: { did: 'did:a', notifiedAt: null, notify: true, hostDid: { in: ['did:h'] } },
      select: { hostDid: true },
    });
    expect(due).toEqual([
      { spaceId: 'sp1', title: 'Live now', host: { did: 'did:h', handle: 'h.test', displayName: null, avatarUrl: null } },
    ]);
    expect(m.updateMany).toHaveBeenCalledWith({
      where: { did: 'did:a', hostDid: { in: ['did:h'] } },
      data: { notifiedAt: NOW },
    });
    expect(m.userFindMany).not.toHaveBeenCalled();
  });

  // Issue #37: "follow the host" should also fire when the followed person
  // is on-air as a guest speaker on someone else's show, not only when they
  // are that show's Space.hostId.
  it('notifies when the followed person is on-air as a guest speaker, not just as host', async () => {
    const NOW = new Date('2026-11-20T00:00:00Z');
    // did:a follows did:guest. did:guest is live right now as a speaker on
    // did:owner's show, so did:guest never matches Space.hostId.
    m.spaceFindMany.mockResolvedValueOnce([
      {
        id: 'sp1',
        title: 'Live now',
        hostId: 'did:owner',
        host: { did: 'did:owner', handle: 'owner.test', displayName: null, avatarUrl: null },
        speakers: [{ identity: 'did:guest' }],
      },
    ]);
    m.findMany.mockResolvedValueOnce([{ hostDid: 'did:guest' }]);
    m.userFindMany.mockResolvedValueOnce([
      { did: 'did:guest', handle: 'guest.test', displayName: null, avatarUrl: null },
    ]);
    const due = await takeDueHostFollows('did:a', NOW);
    expect(m.findMany).toHaveBeenCalledWith({
      where: { did: 'did:a', notifiedAt: null, notify: true, hostDid: { in: ['did:owner', 'did:guest'] } },
      select: { hostDid: true },
    });
    expect(due).toEqual([
      {
        spaceId: 'sp1',
        title: 'Live now',
        host: { did: 'did:guest', handle: 'guest.test', displayName: null, avatarUrl: null },
      },
    ]);
    expect(m.updateMany).toHaveBeenCalledWith({
      where: { did: 'did:a', hostDid: { in: ['did:guest'] } },
      data: { notifiedAt: NOW },
    });
  });

  it('does not query follows or write when nothing is live', async () => {
    m.spaceFindMany.mockResolvedValueOnce([]);
    expect(await takeDueHostFollows('did:a')).toEqual([]);
    expect(m.findMany).not.toHaveBeenCalled();
    expect(m.updateMany).not.toHaveBeenCalled();
  });

  it('does not write when none of the on-air people are followed', async () => {
    m.spaceFindMany.mockResolvedValueOnce([
      {
        id: 'sp1',
        title: 'Live now',
        hostId: 'did:h',
        host: { did: 'did:h', handle: 'h.test', displayName: null, avatarUrl: null },
        speakers: [],
      },
    ]);
    m.findMany.mockResolvedValueOnce([]);
    expect(await takeDueHostFollows('did:a')).toEqual([]);
    expect(m.updateMany).not.toHaveBeenCalled();
  });

  it('keeps only the batches that already committed when a later updateMany batch fails', async () => {
    // 95 due items force the final marking loop into two batches (90 + 5,
    // BIND_CHUNK_SIZE). The first batch's updateMany succeeds and commits
    // notifiedAt; the second rejects. The function must not throw past the
    // committed batch (that would silently drop it from the response while
    // its rows stay marked notified, issue #325/#326 review) and must not
    // return the failed batch's items as if they were delivered.
    const NOW = new Date('2026-12-01T00:00:00Z');
    const spaces = Array.from({ length: 95 }, (_, i) => ({
      id: `sp${i}`,
      title: `Live ${i}`,
      hostId: `did:h${i}`,
      host: { did: `did:h${i}`, handle: `h${i}.test`, displayName: null, avatarUrl: null },
      speakers: [],
    }));
    m.spaceFindMany.mockResolvedValueOnce(spaces);
    m.findMany
      .mockResolvedValueOnce(spaces.slice(0, 90).map((s) => ({ hostDid: s.hostId })))
      .mockResolvedValueOnce(spaces.slice(90).map((s) => ({ hostDid: s.hostId })));
    m.updateMany.mockResolvedValueOnce({ count: 90 }).mockRejectedValueOnce(new Error('boom'));

    const due = await takeDueHostFollows('did:a', NOW);

    expect(due).toHaveLength(90);
    expect(due.map((d) => d.host.did)).toEqual(spaces.slice(0, 90).map((s) => s.hostId));
    expect(m.updateMany).toHaveBeenCalledTimes(2);
  });

  it('does not surface a show the viewer is already present in', async () => {
    const NOW = new Date('2026-12-01T00:00:00Z');
    m.spaceFindMany.mockResolvedValueOnce([
      {
        id: 'sp1',
        title: 'Live now',
        hostId: 'did:h',
        host: { did: 'did:h', handle: 'h.test', displayName: null, avatarUrl: null },
        speakers: [],
      },
    ]);
    m.findMany.mockResolvedValueOnce([{ hostDid: 'did:h' }]);
    m.participationFindMany.mockResolvedValueOnce([{ spaceId: 'sp1', identity: 'did:a' }]);
    const due = await takeDueHostFollows('did:a', NOW);
    expect(due).toEqual([]);
    expect(m.updateMany).not.toHaveBeenCalled();
  });

  it('still surfaces a followed show the viewer is not present in, even when present in another', async () => {
    const NOW = new Date('2026-12-01T00:00:00Z');
    m.spaceFindMany.mockResolvedValueOnce([
      {
        id: 'sp1',
        title: 'Live now',
        hostId: 'did:h1',
        host: { did: 'did:h1', handle: 'h1.test', displayName: null, avatarUrl: null },
        speakers: [],
      },
      {
        id: 'sp2',
        title: 'Also live',
        hostId: 'did:h2',
        host: { did: 'did:h2', handle: 'h2.test', displayName: null, avatarUrl: null },
        speakers: [],
      },
    ]);
    m.findMany.mockResolvedValueOnce([{ hostDid: 'did:h1' }, { hostDid: 'did:h2' }]);
    // The viewer is present in sp1 (already watching did:h1) but not sp2.
    m.participationFindMany.mockResolvedValueOnce([{ spaceId: 'sp1', identity: 'did:a' }]);
    const due = await takeDueHostFollows('did:a', NOW);
    expect(due).toEqual([
      { spaceId: 'sp2', title: 'Also live', host: { did: 'did:h2', handle: 'h2.test', displayName: null, avatarUrl: null } },
    ]);
    expect(m.updateMany).toHaveBeenCalledWith({
      where: { did: 'did:a', hostDid: { in: ['did:h2'] } },
      data: { notifiedAt: NOW },
    });
  });

  it('keeps the on-air lookup bound by who is live, not by the viewer’s follow count', async () => {
    // A viewer who follows hundreds of hosts (an ordinary account after
    // Bluesky import, issue #240) used to spread that whole list into the
    // live-space lookup's `in:` filter, twice, and cross D1's 98-bind
    // limit. Now the live-space lookup takes no follow-shaped filter at all.
    m.spaceFindMany.mockResolvedValueOnce([
      {
        id: 'sp1',
        title: 'Live now',
        hostId: 'did:h0',
        host: { did: 'did:h0', handle: 'h0.test', displayName: null, avatarUrl: null },
        speakers: [],
      },
    ]);
    m.findMany.mockResolvedValueOnce([{ hostDid: 'did:h0' }]);
    await takeDueHostFollows('did:a');
    const [spaceArgs] = m.spaceFindMany.mock.calls[0];
    expect(JSON.stringify(spaceArgs)).not.toContain('did:h0');
  });
});
