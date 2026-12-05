// tests/lib/weekly-show-limit.test.ts

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockShowLimitsFor, mockCount, mockFindFirst, mockCreate, mockExecuteRaw, mockDeleteMany, mockWarn } =
  vi.hoisted(() => ({
    mockShowLimitsFor: vi.fn(),
    mockCount: vi.fn(),
    mockFindFirst: vi.fn(),
    mockCreate: vi.fn(),
    mockExecuteRaw: vi.fn(),
    mockDeleteMany: vi.fn(),
    mockWarn: vi.fn(),
  }));

vi.mock('@/lib/show-limits', () => ({ showLimitsFor: mockShowLimitsFor }));
vi.mock('@/lib/db', () => ({
  prisma: {
    showAiring: {
      count: mockCount,
      findFirst: mockFindFirst,
      create: mockCreate,
      deleteMany: mockDeleteMany,
    },
    $executeRaw: mockExecuteRaw,
  },
  toSqliteIso: (d: Date) => d.toISOString().replace('Z', '+00:00'),
}));
vi.mock('@/lib/logger', () => ({ logger: { warn: mockWarn } }));

import {
  atWeeklyShowLimit,
  claimWeeklyShowSlot,
  releaseWeeklyShowSlot,
  weeklyShowLimitMessage,
  weeklyShowUsage,
} from '@/lib/weekly-show-limit';

const NOW = new Date('2026-12-04T12:00:00Z');

beforeEach(() => {
  vi.clearAllMocks();
});

describe('weeklyShowUsage', () => {
  it('is unlimited, with no query, for a plan with no weekly cap', async () => {
    mockShowLimitsFor.mockResolvedValueOnce({ maxShowsPerWeek: null });
    const out = await weeklyShowUsage('did:plc:a', NOW);
    expect(out).toEqual({ limit: null, used: 0, resetsAt: null });
    expect(mockCount).not.toHaveBeenCalled();
    expect(mockFindFirst).not.toHaveBeenCalled();
  });

  it('counts ShowAiring rows in the last 7 days for a capped plan', async () => {
    mockShowLimitsFor.mockResolvedValueOnce({ maxShowsPerWeek: 3 });
    mockCount.mockResolvedValueOnce(2);
    mockFindFirst.mockResolvedValueOnce({ startedAt: new Date('2026-12-01T00:00:00Z') });
    const out = await weeklyShowUsage('did:plc:a', NOW);
    expect(out).toEqual({
      limit: 3,
      used: 2,
      resetsAt: new Date('2026-12-08T00:00:00Z').toISOString(),
    });
    expect(mockCount).toHaveBeenCalledWith({
      where: { hostDid: 'did:plc:a', startedAt: { gte: new Date('2026-11-27T12:00:00Z') } },
    });
  });

  it('has no resetsAt when nothing has aired in the window', async () => {
    mockShowLimitsFor.mockResolvedValueOnce({ maxShowsPerWeek: 3 });
    mockCount.mockResolvedValueOnce(0);
    mockFindFirst.mockResolvedValueOnce(null);
    const out = await weeklyShowUsage('did:plc:a', NOW);
    expect(out).toEqual({ limit: 3, used: 0, resetsAt: null });
  });
});

describe('atWeeklyShowLimit', () => {
  it('is false when unlimited', () => {
    expect(atWeeklyShowLimit({ limit: null, used: 1000 })).toBe(false);
  });

  it('is false under the limit', () => {
    expect(atWeeklyShowLimit({ limit: 3, used: 2 })).toBe(false);
  });

  it('is true at the limit', () => {
    expect(atWeeklyShowLimit({ limit: 3, used: 3 })).toBe(true);
  });

  it('is true over the limit', () => {
    expect(atWeeklyShowLimit({ limit: 3, used: 4 })).toBe(true);
  });
});

describe('claimWeeklyShowSlot', () => {
  it('claims straight through, with no count, for an unlimited plan', async () => {
    mockShowLimitsFor.mockResolvedValueOnce({ maxShowsPerWeek: null });
    const claimed = await claimWeeklyShowSlot('did:plc:a', 'sp1', NOW);
    expect(claimed).toBe(true);
    expect(mockCreate).toHaveBeenCalledWith({
      data: { hostDid: 'did:plc:a', spaceId: 'sp1', startedAt: NOW },
    });
    expect(mockExecuteRaw).not.toHaveBeenCalled();
  });

  it('claims a slot for a capped plan under the limit via one conditional insert', async () => {
    mockShowLimitsFor.mockResolvedValueOnce({ maxShowsPerWeek: 3 });
    mockExecuteRaw.mockResolvedValueOnce(1);
    const claimed = await claimWeeklyShowSlot('did:plc:a', 'sp1', NOW);
    expect(claimed).toBe(true);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockExecuteRaw).toHaveBeenCalledTimes(1);
  });

  it('refuses the claim when the conditional insert matches no row', async () => {
    mockShowLimitsFor.mockResolvedValueOnce({ maxShowsPerWeek: 3 });
    mockExecuteRaw.mockResolvedValueOnce(0);
    const claimed = await claimWeeklyShowSlot('did:plc:a', 'sp1', NOW);
    expect(claimed).toBe(false);
  });

  it('admits exactly one of two concurrent claims for the last slot (issue #531)', async () => {
    // Stands in for the real `INSERT ... SELECT ... WHERE` statement, which
    // SQLite (and so D1) always runs as one atomic unit: each call reads and
    // increments the counter synchronously, with no `await` in between, so
    // two concurrent claims against the same counter can never both read it
    // as under the limit before either one claims.
    let sessionsInWindow = 2;
    const limit = 3;
    mockShowLimitsFor.mockResolvedValue({ maxShowsPerWeek: limit });
    mockExecuteRaw.mockImplementation(() => {
      if (sessionsInWindow < limit) {
        sessionsInWindow += 1;
        return Promise.resolve(1);
      }
      return Promise.resolve(0);
    });

    const [a, b] = await Promise.all([
      claimWeeklyShowSlot('did:plc:a', 'sp1', NOW),
      claimWeeklyShowSlot('did:plc:a', 'sp2', NOW),
    ]);
    expect([a, b].sort()).toEqual([false, true]);
    expect(sessionsInWindow).toBe(3);
  });

  it('propagates a D1 write failure for a capped plan instead of swallowing it (issue #533)', async () => {
    mockShowLimitsFor.mockResolvedValueOnce({ maxShowsPerWeek: 3 });
    mockExecuteRaw.mockRejectedValueOnce(new Error('D1 transient failure'));
    await expect(claimWeeklyShowSlot('did:plc:a', 'sp1', NOW)).rejects.toThrow(
      'D1 transient failure'
    );
  });

  it('propagates a D1 write failure for an unlimited plan instead of swallowing it (issue #533)', async () => {
    mockShowLimitsFor.mockResolvedValueOnce({ maxShowsPerWeek: null });
    mockCreate.mockRejectedValueOnce(new Error('D1 transient failure'));
    await expect(claimWeeklyShowSlot('did:plc:a', 'sp1', NOW)).rejects.toThrow(
      'D1 transient failure'
    );
  });
});

describe('releaseWeeklyShowSlot', () => {
  it('deletes the ShowAiring row the matching claim wrote (issue #603)', async () => {
    mockDeleteMany.mockResolvedValueOnce({ count: 1 });
    await releaseWeeklyShowSlot('did:plc:a', 'sp1', NOW);
    expect(mockDeleteMany).toHaveBeenCalledWith({
      where: { hostDid: 'did:plc:a', spaceId: 'sp1', startedAt: NOW },
    });
  });

  it('never throws when the database is down', async () => {
    mockDeleteMany.mockRejectedValueOnce(new Error('D1 transient failure'));
    await expect(releaseWeeklyShowSlot('did:plc:a', 'sp1', NOW)).resolves.toBeUndefined();
    expect(mockWarn).toHaveBeenCalledWith('weekly_show_limit.release_failed', expect.anything());
  });
});

describe('weeklyShowLimitMessage', () => {
  it('names the limit and the next slot', () => {
    const msg = weeklyShowLimitMessage({
      limit: 3,
      used: 3,
      resetsAt: '2026-12-05T00:00:00.000Z',
    });
    expect(msg).toContain("You've aired 3 shows this week");
    expect(msg).toContain('Your next slot opens');
  });

  it('omits the next-slot sentence with no resetsAt', () => {
    const msg = weeklyShowLimitMessage({ limit: 3, used: 3, resetsAt: null });
    expect(msg).toBe("You've aired 3 shows this week, the most your plan allows.");
  });
});
