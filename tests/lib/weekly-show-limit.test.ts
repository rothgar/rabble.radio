// tests/lib/weekly-show-limit.test.ts

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockShowLimitsFor, mockCount, mockFindFirst } = vi.hoisted(() => ({
  mockShowLimitsFor: vi.fn(),
  mockCount: vi.fn(),
  mockFindFirst: vi.fn(),
}));

vi.mock('@/lib/show-limits', () => ({ showLimitsFor: mockShowLimitsFor }));
vi.mock('@/lib/db', () => ({
  prisma: { showSession: { count: mockCount, findFirst: mockFindFirst } },
}));

import { atWeeklyShowLimit, weeklyShowLimitMessage, weeklyShowUsage } from '@/lib/weekly-show-limit';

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

  it('counts ShowSession rows in the last 7 days for a capped plan', async () => {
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
