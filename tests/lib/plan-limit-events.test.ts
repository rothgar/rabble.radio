// tests/lib/plan-limit-events.test.ts

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockCreate, mockQueryRaw, mockWarn } = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockQueryRaw: vi.fn(),
  mockWarn: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    planLimitEvent: { create: mockCreate },
    $queryRaw: mockQueryRaw,
  },
  toSqliteIso: (d: Date) => d.toISOString().replace('Z', '+00:00'),
}));
vi.mock('@/lib/logger', () => ({ logger: { warn: mockWarn } }));

import {
  planLimitSummaryByPlan,
  planLimitUserRows,
  recordPlanLimitEvent,
  REFUSAL_KINDS,
} from '@/lib/plan-limit-events';

const NOW = new Date('2026-12-07T12:00:00Z');

beforeEach(() => {
  vi.clearAllMocks();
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
