// tests/lib/weekly-show-limit.test.ts

import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockShowLimitsFor,
  mockCount,
  mockFindFirst,
  mockCreate,
  mockExecuteRaw,
  mockDeleteMany,
  mockWarn,
  mockRecordPlanLimitEvent,
} = vi.hoisted(() => ({
  mockShowLimitsFor: vi.fn(),
  mockCount: vi.fn(),
  mockFindFirst: vi.fn(),
  mockCreate: vi.fn(),
  mockExecuteRaw: vi.fn(),
  mockDeleteMany: vi.fn(),
  mockWarn: vi.fn(),
  mockRecordPlanLimitEvent: vi.fn(async () => undefined),
}));

vi.mock('@/lib/show-limits', () => ({ showLimitsFor: mockShowLimitsFor }));
vi.mock('@/lib/plan-limit-events', () => ({ recordPlanLimitEvent: mockRecordPlanLimitEvent }));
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
  claimCoHostWeeklySlot,
  claimWeeklyShowSlot,
  releaseCoHostWeeklySlot,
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
  it('claims straight through, with no count, for an unlimited plan, and returns the row id it wrote', async () => {
    mockShowLimitsFor.mockResolvedValueOnce({ maxShowsPerWeek: null });
    const claim = await claimWeeklyShowSlot('did:plc:a', 'sp1', NOW);
    expect(claim.claimed).toBe(true);
    expect(mockCreate).toHaveBeenCalledWith({
      data: { id: expect.any(String), hostDid: 'did:plc:a', spaceId: 'sp1', startedAt: NOW },
    });
    expect(mockExecuteRaw).not.toHaveBeenCalled();
    expect(claim).toMatchObject({ id: mockCreate.mock.calls[0][0].data.id });
  });

  it('claims a slot for a capped plan under the limit via one conditional insert, and returns the row id it wrote', async () => {
    mockShowLimitsFor.mockResolvedValueOnce({ maxShowsPerWeek: 3 });
    mockExecuteRaw.mockResolvedValueOnce(1);
    const claim = await claimWeeklyShowSlot('did:plc:a', 'sp1', NOW);
    expect(claim.claimed).toBe(true);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockExecuteRaw).toHaveBeenCalledTimes(1);
    expect(claim).toMatchObject({ id: expect.any(String) });
  });

  it('refuses the claim when the conditional insert matches no row, and records the refusal (issue #727)', async () => {
    mockShowLimitsFor.mockResolvedValueOnce({ maxShowsPerWeek: 3, plan: 'free' });
    mockExecuteRaw.mockResolvedValueOnce(0);
    const claim = await claimWeeklyShowSlot('did:plc:a', 'sp1', NOW);
    expect(claim).toEqual({ claimed: false });
    expect(mockRecordPlanLimitEvent).toHaveBeenCalledWith({
      kind: 'weekly_show',
      subjectDid: 'did:plc:a',
      plan: 'free',
      spaceId: 'sp1',
      now: NOW,
    });
  });

  it('does not record a refusal when the claim succeeds', async () => {
    mockShowLimitsFor.mockResolvedValueOnce({ maxShowsPerWeek: 3, plan: 'free' });
    mockExecuteRaw.mockResolvedValueOnce(1);
    await claimWeeklyShowSlot('did:plc:a', 'sp1', NOW);
    expect(mockRecordPlanLimitEvent).not.toHaveBeenCalled();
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
    expect([a.claimed, b.claimed].sort()).toEqual([false, true]);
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
  it('deletes the ShowAiring row by the id the matching claim wrote (issue #603, #607)', async () => {
    mockDeleteMany.mockResolvedValueOnce({ count: 1 });
    await releaseWeeklyShowSlot('air-1');
    expect(mockDeleteMany).toHaveBeenCalledWith({ where: { id: 'air-1' } });
  });

  it('never throws when the database is down', async () => {
    mockDeleteMany.mockRejectedValueOnce(new Error('D1 transient failure'));
    await expect(releaseWeeklyShowSlot('air-1')).resolves.toBeUndefined();
    expect(mockWarn).toHaveBeenCalledWith('weekly_show_limit.release_failed', expect.anything());
  });

  it('releasing one claim leaves a sibling row with the same triple in place (issue #607)', async () => {
    // Two concurrent claims in the same millisecond leave two rows with the
    // same (hostDid, spaceId, startedAt) -- ShowAiring has no unique
    // constraint on that triple (prisma/schema.prisma). Releasing one of the
    // two claims by its own id must not delete the other show's row, or that
    // show airs uncounted against the host's weekly allowance.
    const rows = [
      { id: 'air-1', hostDid: 'did:plc:a', spaceId: 'sp1', startedAt: NOW },
      { id: 'air-2', hostDid: 'did:plc:a', spaceId: 'sp1', startedAt: NOW },
    ];
    mockDeleteMany.mockImplementationOnce(({ where }: { where: { id: string } }) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (rows[i].id === where.id) rows.splice(i, 1);
      }
      return Promise.resolve({ count: before - rows.length });
    });
    await releaseWeeklyShowSlot('air-1');
    expect(rows, 'releasing one claim deleted the sibling row with the same triple').toEqual([
      { id: 'air-2', hostDid: 'did:plc:a', spaceId: 'sp1', startedAt: NOW },
    ]);
  });
});

describe('claimCoHostWeeklySlot', () => {
  it('returns the inserted row id on a fresh charge so the caller can release exactly it (issue #682 re-audit)', async () => {
    mockShowLimitsFor.mockResolvedValueOnce({ maxShowsPerWeek: 3 });
    mockExecuteRaw.mockResolvedValueOnce(1); // a fresh row was inserted
    const claim = await claimCoHostWeeklySlot('did:plc:a', 'sp1', NOW);
    expect(claim.charged).toBe(true);
    expect(claim.overLimit).toBe(false);
    expect(claim.slotId).toEqual(expect.any(String));
    // This call wrote the row, so the caller may release it on a later refusal.
    expect(claim.fresh).toBe(true);
  });

  it('returns the pre-existing row id on an idempotent re-join (already charged, nothing inserted) (issue #775)', async () => {
    mockShowLimitsFor.mockResolvedValueOnce({ maxShowsPerWeek: 3 });
    mockExecuteRaw.mockResolvedValueOnce(0); // no fresh row: already charged
    mockFindFirst.mockResolvedValueOnce({ id: 'air-existing' });
    const claim = await claimCoHostWeeklySlot('did:plc:a', 'sp1', NOW);
    expect(claim.charged).toBe(true);
    expect(claim.overLimit).toBe(false);
    // The row was charged earlier (by this or a prior request), so this call
    // inserts nothing but must still hand back the pre-existing row's id.
    expect(claim.slotId).toBe('air-existing');
    // The row pre-existed, so this call must NOT claim it as its own: a
    // caller must not release a row it did not create (issue #775 follow-up).
    expect(claim.fresh).toBe(false);
  });

  it('returns no slot id and overLimit when the co-host is out of allowance', async () => {
    mockShowLimitsFor.mockResolvedValueOnce({ maxShowsPerWeek: 3, plan: 'free' });
    mockExecuteRaw.mockResolvedValueOnce(0);
    mockFindFirst.mockResolvedValueOnce(null); // not already charged either
    const claim = await claimCoHostWeeklySlot('did:plc:a', 'sp1', NOW);
    expect(claim).toEqual({ charged: false, overLimit: true, fresh: false });
    expect(claim.slotId).toBeUndefined();
  });
});

describe('releaseCoHostWeeklySlot', () => {
  it('deletes only the exact row the matching claim inserted (issue #682 re-audit)', async () => {
    mockDeleteMany.mockResolvedValueOnce({ count: 1 });
    await releaseCoHostWeeklySlot('air-123');
    // By the row id alone — never a (host, space, time) range that could reach
    // back over an earlier, already-aired show's charge.
    expect(mockDeleteMany).toHaveBeenCalledWith({ where: { id: 'air-123' } });
  });

  it('never throws when the database is down', async () => {
    mockDeleteMany.mockRejectedValueOnce(new Error('D1 transient failure'));
    await expect(releaseCoHostWeeklySlot('air-123')).resolves.toBeUndefined();
    expect(mockWarn).toHaveBeenCalledWith(
      'cohost_weekly_slot.release_failed',
      expect.anything()
    );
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
