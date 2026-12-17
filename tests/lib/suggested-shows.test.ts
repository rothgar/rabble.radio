// tests/lib/suggested-shows.test.ts
//
// Covers the suggested-shows cron (issue #1006): the source filters, the
// Japanese blocklist, the evergreen fallback, the six-hour dedupe, the
// 60-minute expiry and the per-language top-up.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const {
  mockSpaceFindMany,
  mockSpaceCount,
  mockSpaceUpdateMany,
  mockSpaceCreate,
  mockUserFindUnique,
  mockUserUpsert,
  mockEndShowSession,
} = vi.hoisted(() => ({
  mockSpaceFindMany: vi.fn(),
  mockSpaceCount: vi.fn(),
  mockSpaceUpdateMany: vi.fn(),
  mockSpaceCreate: vi.fn(),
  mockUserFindUnique: vi.fn(),
  mockUserUpsert: vi.fn(),
  mockEndShowSession: vi.fn(async () => undefined),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    user: { findUnique: mockUserFindUnique, upsert: mockUserUpsert },
    space: {
      findMany: mockSpaceFindMany,
      count: mockSpaceCount,
      updateMany: mockSpaceUpdateMany,
      create: mockSpaceCreate,
    },
  },
}));

vi.mock('@/lib/metrics', () => ({
  endShowSession: mockEndShowSession,
  startShowSession: vi.fn(async () => undefined),
  recordJoin: vi.fn(async () => undefined),
  recordLeave: vi.fn(async () => undefined),
  recordStageChange: vi.fn(async () => undefined),
}));

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('@/lib/livekit', () => ({
  getRoomParticipantSummary: vi.fn(async () => undefined),
  roomNameForSpace: vi.fn(() => 'room'),
}));

vi.mock('@/lib/payments', () => ({
  tipsEnabled: vi.fn(() => false),
}));

import {
  eligibleTrends,
  globalTrends,
  filterJpTrends,
  classifyGame,
  parseTrendTerms,
  buildSuggestions,
  runSuggestionCycle,
  type BskyTrend,
  type EspnGame,
} from '@/lib/suggested-shows';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function trend(
  topic: string,
  status: string,
  category: string
): BskyTrend {
  return { topic, displayName: topic.toUpperCase(), status, category };
}

function game(
  over: Partial<EspnGame>
): EspnGame {
  return {
    id: 'g1',
    startsAt: new Date(),
    state: 'pre',
    completed: false,
    home: { displayName: 'Home', shortName: 'HOM' },
    away: { displayName: 'Away', shortName: 'AWY' },
    ...over,
  };
}

// ---------------------------------------------------------------------------
// Source filters
// ---------------------------------------------------------------------------

describe('eligibleTrends', () => {
  it('keeps hot non-politics trends and drops cooling/stale/politics', () => {
    const trends: BskyTrend[] = [
      trend('a', 'trending', 'world'), // keep
      trend('b', 'cooling', 'world'), // drop: cooling
      trend('c', 'stale', 'world'), // drop: stale
      trend('d', 'trending', 'politics'), // drop: politics
      trend('e', 'saturating', 'sports'), // keep
    ];
    expect(eligibleTrends(trends).map((t) => t.topic)).toEqual(['a', 'e']);
  });
});

describe('globalTrends', () => {
  it('keeps only world and science-tech trends that are still hot', () => {
    const trends: BskyTrend[] = [
      trend('w', 'trending', 'world'), // keep
      trend('s', 'trending', 'science-tech'), // keep
      trend('p', 'trending', 'politics'), // drop: not a global category
      trend('c', 'cooling', 'world'), // drop: cooling
    ];
    expect(globalTrends(trends).map((t) => t.topic)).toEqual(['w', 's']);
  });
});

// ---------------------------------------------------------------------------
// Japanese blocklist
// ---------------------------------------------------------------------------

describe('filterJpTrends', () => {
  it('drops terms that contain a blocked word and keeps the rest', () => {
    const terms = [
      '新幹線の新型車両', // keep
      '地震の被害', // drop: 地震
      '音楽フェス', // keep
      '事故報告', // drop: 事故
      '死亡', // drop
      '逮捕された', // drop: 逮捕
      '事件の容疑者', // drop: 事件 / 容疑
    ];
    expect(filterJpTrends(terms)).toEqual(['新幹線の新型車両', '音楽フェス']);
  });

  it('keeps an empty list as-is', () => {
    expect(filterJpTrends([])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Game classification
// ---------------------------------------------------------------------------

describe('classifyGame', () => {
  const now = new Date('2025-06-01T12:00:00Z');

  it('marks a game starting within two hours as pre-game', () => {
    const g = game({
      state: 'pre',
      startsAt: new Date('2025-06-01T13:00:00Z'), // +1h
    });
    expect(classifyGame(g, 'soccer/eng.1', now)).toBe('pregame');
  });

  it('ignores a pre-game game that starts more than two hours out', () => {
    const g = game({
      state: 'pre',
      startsAt: new Date('2025-06-01T15:00:00Z'), // +3h
    });
    expect(classifyGame(g, 'soccer/eng.1', now)).toBeNull();
  });

  it('marks a game that ended within the last hour as post-game', () => {
    // 2h game that started 2.5h ago ended 30 minutes ago.
    const g = game({
      state: 'post',
      completed: true,
      startsAt: new Date('2025-06-01T09:30:00Z'),
    });
    expect(classifyGame(g, 'soccer/eng.1', now)).toBe('postgame');
  });

  it('ignores a game that ended more than an hour ago', () => {
    const g = game({
      state: 'post',
      completed: true,
      startsAt: new Date('2025-06-01T07:00:00Z'), // ended 3h ago
    });
    expect(classifyGame(g, 'soccer/eng.1', now)).toBeNull();
  });

  it('ignores a game that is currently in progress', () => {
    const g = game({ state: 'in', startsAt: now });
    expect(classifyGame(g, 'soccer/eng.1', now)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// RSS parsing
// ---------------------------------------------------------------------------

describe('parseTrendTerms', () => {
  it('extracts each item title and decodes XML entities', () => {
    const rss = [
      '<rss><channel>',
      '<item><title>First &amp; Second</title></item>',
      '<item><title>Third</title></item>',
      '</channel></rss>',
    ].join('');
    expect(parseTrendTerms(rss)).toEqual(['First & Second', 'Third']);
  });

  it('returns an empty list for a feed with no items', () => {
    expect(parseTrendTerms('<rss><channel/></rss>')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Fallback + dedupe (pure)
// ---------------------------------------------------------------------------

describe('buildSuggestions fallback and dedupe', () => {
  it('fills every slot from the evergreen list when no source has data', () => {
    const cands = buildSuggestions('en', {}, new Set());
    expect(cands).toHaveLength(3);
    expect(cands.map((c) => c.key)).toEqual([
      'evergreen:Music',
      'evergreen:Movies',
      'evergreen:Video games',
    ]);
  });

  it('prefers a live source over the evergreen list', () => {
    const sources = {
      bskyTrends: [trend('t1', 'trending', 'world')],
    };
    const cands = buildSuggestions('en', sources, new Set());
    expect(cands[0].key).toBe('bsky:t1');
  });

  it('skips a key already used within the window and falls back', () => {
    const sources = { bskyTrends: [trend('t1', 'trending', 'world')] };
    const cands = buildSuggestions('en', sources, new Set(['bsky:t1']));
    // bsky:t1 is already used, so slot 0 falls through to evergreen.
    expect(cands[0].key).toBe('evergreen:Music');
  });

  it('uses two JP trends for the first two Japanese slots', () => {
    const cands = buildSuggestions('ja', { jpTrends: ['A', 'B', 'C'] }, new Set());
    expect(cands[0].key).toBe('gtrend:A');
    expect(cands[1].key).toBe('gtrend:B');
    expect(cands[2].key).toBe('evergreen:音楽');
  });
});

// ---------------------------------------------------------------------------
// runSuggestionCycle: expiry, top-up and source-failure resilience
// ---------------------------------------------------------------------------

describe('runSuggestionCycle', () => {
  const now = new Date('2025-06-01T12:00:00Z');

  beforeEach(() => {
    vi.clearAllMocks();
    mockUserFindUnique.mockResolvedValue({ did: 'did:rabble:system' });
    mockUserUpsert.mockResolvedValue(undefined);
    mockSpaceCount.mockResolvedValue(0);
    mockSpaceUpdateMany.mockResolvedValue({ count: 1 });
    mockSpaceFindMany.mockResolvedValue([]);
    // Return a row-shaped value (not the raw create input): withTags() maps
    // over `tags`, which on a real row is an array, not the `{ create: [] }`
    // write-shape used in the create payload.
    mockSpaceCreate.mockImplementation(({ data }) =>
      Promise.resolve({ id: 'sp', title: data.title, tags: [] })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('expires an unclaimed placeholder older than 60 minutes', async () => {
    // A single stale, still-open suggested placeholder (live).
    mockSpaceFindMany.mockImplementation(({ where }) => {
      if (where.createdAt?.lt) {
        return Promise.resolve([{ id: 's1', status: 'live' }]);
      }
      return Promise.resolve([]);
    });
    // Both languages are already full, so no new shows are created.
    mockSpaceCount.mockResolvedValue(3);

    const res = await runSuggestionCycle(now);

    expect(res.expired).toBe(1);
    expect(mockSpaceUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 's1' }),
        data: expect.objectContaining({ status: 'expired', isLive: false }),
      })
    );
    // A live placeholder must have its LiveKit session ended.
    expect(mockEndShowSession).toHaveBeenCalled();
  });

  it('cutoff for expiry is exactly 60 minutes before now', async () => {
    let seenLt: Date | undefined;
    mockSpaceFindMany.mockImplementation(({ where }) => {
      if (where.createdAt?.lt) seenLt = where.createdAt.lt;
      return Promise.resolve([]);
    });
    mockSpaceCount.mockResolvedValue(3);

    await runSuggestionCycle(now);

    expect(seenLt).toBeInstanceOf(Date);
    expect(seenLt!.getTime()).toBe(now.getTime() - 60 * 60 * 1000);
  });

  it('tops each language back up to three using the evergreen fallback when every source is down', async () => {
    // Every external source fails; the cycle must still top up from evergreen.
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('down'))));
    mockSpaceCount.mockResolvedValue(0); // nothing open -> need 3 each

    const res = await runSuggestionCycle(now);

    expect(res.created.en).toBe(3);
    expect(res.created.ja).toBe(3);
    expect(mockSpaceCreate).toHaveBeenCalledTimes(6);

    // Every created row carries a suggestedSource and the 60-minute TTL
    // (not the longer system-host or empty-room TTLs).
    for (const call of mockSpaceCreate.mock.calls) {
      const { data } = call[0];
      expect(typeof data.suggestedSource).toBe('string');
      expect(data.suggestedSource.length).toBeGreaterThan(0);
      const ttl = data.expiresAt.getTime() - Date.now();
      expect(ttl).toBeGreaterThan(60 * 60 * 1000 - 5000);
      expect(ttl).toBeLessThan(60 * 60 * 1000 + 5000);
    }
  });

  it('does not create anything when every language already has three', async () => {
    mockSpaceCount.mockResolvedValue(3);
    const res = await runSuggestionCycle(now);
    expect(res.created.en).toBe(0);
    expect(res.created.ja).toBe(0);
    expect(mockSpaceCreate).not.toHaveBeenCalled();
  });
});
