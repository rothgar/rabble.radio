// tests/lib/episode-downloads.test.ts
//
// Episode download counting: IAB-style 24h dedup, bot filtering, the salted
// client key, per-episode totals, and the dedup-marker prune.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  findUnique: vi.fn(),
  create: vi.fn(),
  delete: vi.fn(),
  deleteMany: vi.fn(),
  upsert: vi.fn(),
  groupBy: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    episodeDownloadDedup: {
      findUnique: m.findUnique,
      create: m.create,
      delete: m.delete,
      deleteMany: m.deleteMany,
    },
    episodeDownloadDaily: {
      upsert: m.upsert,
      groupBy: m.groupBy,
    },
  },
}));

import {
  DEDUP_WINDOW_MS,
  episodeDownloadKey,
  getEpisodeDownloadTotals,
  isKnownBot,
  pruneEpisodeDownloadDedup,
  recordEpisodeDownload,
} from '@/lib/episode-downloads';

beforeEach(() => {
  vi.clearAllMocks();
  m.create.mockResolvedValue({});
  m.delete.mockResolvedValue({ count: 1 });
  m.deleteMany.mockResolvedValue({ count: 0 });
  m.upsert.mockResolvedValue({});
});

describe('isKnownBot', () => {
  it('flags known crawlers and generic HTTP clients', () => {
    expect(isKnownBot('Googlebot/2.1 (+http://www.google.com/bot.html)')).toBe(true);
    expect(isKnownBot('Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)')).toBe(
      true
    );
    expect(isKnownBot('python-requests/2.31.0')).toBe(true);
    expect(isKnownBot('curl/8.5.0')).toBe(true);
    expect(isKnownBot('facebookexternalhit/1.1')).toBe(true);
  });

  it('does not flag real listeners', () => {
    expect(isKnownBot('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe(false);
    expect(isKnownBot('Overcast/7.0 (iOS)')).toBe(false);
    expect(isKnownBot('')).toBe(false);
    expect(isKnownBot(null)).toBe(false);
    expect(isKnownBot(undefined)).toBe(false);
  });
});

describe('episodeDownloadKey', () => {
  it('is a deterministic salted sha-256 hex digest', () => {
    const a = episodeDownloadKey('rec1', '1.2.3.4', 'UA', 'salt');
    expect(a).toBe(episodeDownloadKey('rec1', '1.2.3.4', 'UA', 'salt'));
    expect(a).toMatch(/^[a-f0-9]{64}$/);
  });

  it('changes with any identifying input', () => {
    const base = episodeDownloadKey('rec1', '1.2.3.4', 'UA', 'salt');
    expect(episodeDownloadKey('rec2', '1.2.3.4', 'UA', 'salt')).not.toBe(base);
    expect(episodeDownloadKey('rec1', '5.6.7.8', 'UA', 'salt')).not.toBe(base);
    expect(episodeDownloadKey('rec1', '1.2.3.4', 'OTHER-UA', 'salt')).not.toBe(base);
    expect(episodeDownloadKey('rec1', '1.2.3.4', 'UA', 'other-salt')).not.toBe(base);
  });
});

describe('recordEpisodeDownload', () => {
  const input = (over: Partial<Parameters<typeof recordEpisodeDownload>[0]> = {}) => ({
    recordingId: 'rec1',
    ip: '1.2.3.4',
    userAgent: 'Mozilla/5.0 (iPhone)',
    source: 'feed' as const,
    now: new Date('2026-12-14T12:00:00Z'),
    ...over,
  });

  it('counts a first-time fetch and records the daily total', async () => {
    m.findUnique.mockResolvedValue(null);
    const result = await recordEpisodeDownload(input());
    expect(result).toBe('counted');
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(m.upsert).toHaveBeenCalledTimes(1);
    // The upsert targets today (UTC) with the feed source.
    const { where, create, update } = m.upsert.mock.calls[0][0];
    expect(where.recordingId_day_source).toEqual({
      recordingId: 'rec1',
      day: '2026-12-14',
      source: 'feed',
    });
    expect(create.count).toBe(1);
    expect(update).toEqual({ count: { increment: 1 } });
  });

  it('counts the same client again only after the 24h window', async () => {
    // A marker from an hour ago is still inside the window.
    m.findUnique.mockResolvedValue({
      key: 'k',
      createdAt: new Date('2026-12-14T11:00:00Z'),
    });
    expect(await recordEpisodeDownload(input())).toBe('duplicate');
    expect(m.create).not.toHaveBeenCalled();
    expect(m.upsert).not.toHaveBeenCalled();

    // The same marker 25h old is outside the window: it is dropped and counted.
    m.findUnique.mockResolvedValue({ key: 'k', createdAt: new Date('2026-12-12T11:00:00Z') });
    expect(await recordEpisodeDownload(input())).toBe('counted');
    expect(m.delete).toHaveBeenCalled();
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(m.upsert).toHaveBeenCalledTimes(1);
  });

  it('treats a concurrent insert (unique violation) as a duplicate', async () => {
    m.findUnique.mockResolvedValue(null);
    m.create.mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }));
    expect(await recordEpisodeDownload(input())).toBe('duplicate');
    expect(m.upsert).not.toHaveBeenCalled();
  });

  it('does not count known bots or crawlers', async () => {
    const result = await recordEpisodeDownload(
      input({ userAgent: 'Googlebot/2.1 (+http://www.google.com/bot.html)' })
    );
    expect(result).toBe('bot');
    expect(m.findUnique).not.toHaveBeenCalled();
    expect(m.create).not.toHaveBeenCalled();
    expect(m.upsert).not.toHaveBeenCalled();
  });

  it('skips a fetch with no client identity at all', async () => {
    const result = await recordEpisodeDownload(input({ ip: null, userAgent: null }));
    expect(result).toBe('skipped');
    expect(m.findUnique).not.toHaveBeenCalled();
    expect(m.create).not.toHaveBeenCalled();
  });
});

describe('getEpisodeDownloadTotals', () => {
  it('sums the per-day rows per episode', async () => {
    m.groupBy.mockResolvedValue([
      { recordingId: 'rec1', _sum: { count: 5 } },
      { recordingId: 'rec2', _sum: { count: 3 } },
    ]);
    const totals = await getEpisodeDownloadTotals(['rec1', 'rec2', 'rec3']);
    expect(totals.get('rec1')).toBe(5);
    expect(totals.get('rec2')).toBe(3);
    expect(totals.has('rec3')).toBe(false);
  });

  it('returns an empty map for no ids without querying', async () => {
    const totals = await getEpisodeDownloadTotals([]);
    expect(totals.size).toBe(0);
    expect(m.groupBy).not.toHaveBeenCalled();
  });
});

describe('pruneEpisodeDownloadDedup', () => {
  it('deletes markers older than the window', async () => {
    m.deleteMany.mockResolvedValue({ count: 42 });
    const pruned = await pruneEpisodeDownloadDedup(new Date('2026-12-14T12:00:00Z'));
    expect(pruned).toBe(42);
    const [args] = m.deleteMany.mock.calls[0];
    // Cutoff is exactly one window (24h) before `now`.
    expect(args.where.createdAt.lt.toISOString()).toBe('2026-12-13T12:00:00.000Z');
    expect(DEDUP_WINDOW_MS).toBe(24 * 60 * 60 * 1000);
  });
});
