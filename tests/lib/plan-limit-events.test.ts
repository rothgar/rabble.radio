// tests/lib/plan-limit-events.test.ts

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockCreate, mockQueryRaw, mockDeleteMany, mockWarn } = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockQueryRaw: vi.fn(),
  mockDeleteMany: vi.fn(),
  mockWarn: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    planLimitEvent: { create: mockCreate, deleteMany: mockDeleteMany },
    $queryRaw: mockQueryRaw,
  },
  toSqliteIso: (d: Date) => d.toISOString().replace('Z', '+00:00'),
}));
vi.mock('@/lib/logger', () => ({ logger: { warn: mockWarn } }));

import {
  planLimitSummaryByPlan,
  planLimitUserRows,
  pruneOldPlanLimitEvents,
  recordPlanLimitEvent,
  REFUSAL_KINDS,
  __resetPlanLimitEventDedupeForTests,
} from '@/lib/plan-limit-events';

const NOW = new Date('2026-12-07T12:00:00Z');

beforeEach(() => {
  vi.clearAllMocks();
  __resetPlanLimitEventDedupeForTests();
});

describe('REFUSAL_KINDS', () => {
  it('is exactly the three refusals the issue calls out, not the two cap-hits', () => {
    expect([...REFUSAL_KINDS].sort()).toEqual(['listen', 'stage_cap', 'weekly_show']);
  });
});

describe('recordPlanLimitEvent', () => {
  it('writes a row with the given fields, defaulting spaceId to null and now to the current time', async () => {
    mockCreate.mockResolvedValueOnce(undefined);
    await recordPlanLimitEvent({ kind: 'weekly_show', subjectDid: 'did:plc:a', plan: 'free', now: NOW });
    expect(mockCreate).toHaveBeenCalledWith({
      data: { kind: 'weekly_show', subjectDid: 'did:plc:a', plan: 'free', spaceId: null, createdAt: NOW },
    });
  });

  it('passes spaceId through when given', async () => {
    mockCreate.mockResolvedValueOnce(undefined);
    await recordPlanLimitEvent({ kind: 'stage_cap', subjectDid: 'did:plc:host', plan: 'plus', spaceId: 'sp1', now: NOW });
    expect(mockCreate).toHaveBeenCalledWith({
      data: { kind: 'stage_cap', subjectDid: 'did:plc:host', plan: 'plus', spaceId: 'sp1', createdAt: NOW },
    });
  });

  it('swallows a write failure instead of throwing, the same as other secondary recording in this codebase', async () => {
    mockCreate.mockRejectedValueOnce(new Error('D1 unavailable'));
    await expect(
      recordPlanLimitEvent({ kind: 'listen', subjectDid: 'did:plc:a', plan: 'free', now: NOW })
    ).resolves.toBeUndefined();
    expect(mockWarn).toHaveBeenCalledWith(
      'plan_limit_events.record_failed',
      expect.objectContaining({ kind: 'listen', subjectDid: 'did:plc:a' })
    );
  });

  it('writes again for a different subject, kind or show, not folded into an unrelated dedupe key', async () => {
    mockCreate.mockResolvedValue(undefined);
    await recordPlanLimitEvent({ kind: 'listen', subjectDid: 'did:plc:a', plan: 'free', spaceId: 'sp1', now: NOW });
    await recordPlanLimitEvent({ kind: 'listen', subjectDid: 'did:plc:b', plan: 'free', spaceId: 'sp1', now: NOW });
    await recordPlanLimitEvent({ kind: 'weekly_show', subjectDid: 'did:plc:a', plan: 'free', spaceId: 'sp1', now: NOW });
    await recordPlanLimitEvent({ kind: 'listen', subjectDid: 'did:plc:a', plan: 'free', spaceId: 'sp2', now: NOW });
    expect(mockCreate).toHaveBeenCalledTimes(4);
  });

  it('writes again once the dedupe window has passed', async () => {
    mockCreate.mockResolvedValue(undefined);
    await recordPlanLimitEvent({ kind: 'listen', subjectDid: 'did:plc:a', plan: 'free', spaceId: 'sp1', now: NOW });
    const later = new Date(NOW.getTime() + 61_000);
    await recordPlanLimitEvent({ kind: 'listen', subjectDid: 'did:plc:a', plan: 'free', spaceId: 'sp1', now: later });
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });
});

describe('issue #735: unbounded writes on replayed refusals', () => {
  it('bounds the rows written when the same refused join is replayed (issue #735)', async () => {
    mockCreate.mockResolvedValue(undefined);
    for (let i = 0; i < 100; i++) {
      await recordPlanLimitEvent({
        kind: 'listen',
        subjectDid: 'anon:attacker',
        plan: 'free',
        spaceId: 'sp1',
        now: NOW,
      });
    }
    // Bounded: far fewer than one row per replayed request.
    expect(mockCreate.mock.calls.length).toBeLessThan(100);
  });
});

describe('planLimitUserRows', () => {
  it('groups by subject, breaks out each kind, and sums only the refusal kinds into refusedCount', async () => {
    mockQueryRaw.mockResolvedValueOnce([
      { subjectDid: 'did:plc:host', kind: 'weekly_show', count: 2 },
      { subjectDid: 'did:plc:host', kind: 'listener_cap', count: 5 },
      { subjectDid: 'did:plc:host', kind: 'stage_cap', count: 1 },
      { subjectDid: 'did:plc:host', kind: 'show_length', count: 3 },
      { subjectDid: 'did:plc:listener', kind: 'listen', count: 4 },
    ]);
    const rows = await planLimitUserRows(NOW);
    // Sorted by refusedCount descending: the listener's 4 beats the host's 3.
    expect(rows).toEqual([
      {
        subjectDid: 'did:plc:listener',
        refusedCount: 4,
        weeklyShowCount: 0,
        listenCount: 4,
        listenerCapCount: 0,
        stageCapCount: 0,
        showLengthCount: 0,
      },
      {
        subjectDid: 'did:plc:host',
        refusedCount: 3, // weekly_show (2) + stage_cap (1), not listener_cap or show_length
        weeklyShowCount: 2,
        listenCount: 0,
        listenerCapCount: 5,
        stageCapCount: 1,
        showLengthCount: 3,
      },
    ]);
  });

  it('sorts by refusedCount descending', async () => {
    mockQueryRaw.mockResolvedValueOnce([
      { subjectDid: 'did:plc:a', kind: 'listen', count: 1 },
      { subjectDid: 'did:plc:b', kind: 'listen', count: 9 },
    ]);
    const rows = await planLimitUserRows(NOW);
    expect(rows.map((r) => r.subjectDid)).toEqual(['did:plc:b', 'did:plc:a']);
  });

  it('is empty when nothing hit a limit this week', async () => {
    mockQueryRaw.mockResolvedValueOnce([]);
    expect(await planLimitUserRows(NOW)).toEqual([]);
  });
});

describe('planLimitSummaryByPlan', () => {
  it('maps kind/plan/count rows and sorts by count descending', async () => {
    mockQueryRaw.mockResolvedValueOnce([
      { kind: 'weekly_show', plan: 'free', count: 3 },
      { kind: 'listen', plan: 'free', count: 12 },
      { kind: 'stage_cap', plan: 'plus', count: 1 },
    ]);
    const rows = await planLimitSummaryByPlan(NOW);
    expect(rows).toEqual([
      { kind: 'listen', plan: 'free', count: 12 },
      { kind: 'weekly_show', plan: 'free', count: 3 },
      { kind: 'stage_cap', plan: 'plus', count: 1 },
    ]);
  });
});

describe('pruneOldPlanLimitEvents', () => {
  it('deletes rows older than the retention window and returns how many', async () => {
    mockDeleteMany.mockResolvedValueOnce({ count: 7 });
    const pruned = await pruneOldPlanLimitEvents(NOW);
    expect(pruned).toBe(7);
    expect(mockDeleteMany).toHaveBeenCalledWith({
      where: { createdAt: { lt: new Date(NOW.getTime() - 7 * 24 * 60 * 60 * 1000) } },
    });
  });
});
