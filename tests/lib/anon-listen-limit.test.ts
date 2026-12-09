// tests/lib/anon-listen-limit.test.ts — the anonymous listening budget (issue #865)

import { describe, expect, it, vi, beforeEach } from 'vitest';

const { mockGetListenWindowUsage } = vi.hoisted(() => ({
  mockGetListenWindowUsage: vi.fn(),
}));

vi.mock('@/lib/metrics', () => ({ getListenWindowUsage: mockGetListenWindowUsage }));

import {
  ANONYMOUS_LISTEN_BUDGET_SECONDS,
  anonListenBudgetFor,
} from '@/lib/anon-listen-limit';

const NOW = new Date('2026-12-04T12:00:00Z');

beforeEach(() => {
  vi.clearAllMocks();
});

describe('anonListenBudgetFor', () => {
  it('reports the full budget as available for a fresh identity', async () => {
    mockGetListenWindowUsage.mockResolvedValueOnce({ secondsUsed: 0, oldestJoinedAt: null });
    const out = await anonListenBudgetFor('anon:fresh', NOW);
    expect(out).toEqual({
      limitSeconds: ANONYMOUS_LISTEN_BUDGET_SECONDS,
      secondsUsed: 0,
      secondsLeft: ANONYMOUS_LISTEN_BUDGET_SECONDS,
      overLimit: false,
    });
  });

  it('measures the budget from the epoch, so all of an identity\'s listening counts', async () => {
    mockGetListenWindowUsage.mockResolvedValueOnce({ secondsUsed: 120, oldestJoinedAt: NOW });
    await anonListenBudgetFor('anon:spender', NOW);
    // Since the epoch: an anonymous identity's whole life is its budget window.
    expect(mockGetListenWindowUsage).toHaveBeenCalledWith('anon:spender', new Date(0), NOW);
  });

  it('reports the remaining budget once some of it is used', async () => {
    mockGetListenWindowUsage.mockResolvedValueOnce({ secondsUsed: 120, oldestJoinedAt: NOW });
    const out = await anonListenBudgetFor('anon:spender', NOW);
    expect(out.secondsUsed).toBe(120);
    expect(out.secondsLeft).toBe(ANONYMOUS_LISTEN_BUDGET_SECONDS - 120);
    expect(out.overLimit).toBe(false);
  });

  it('is at the limit the moment the budget is exactly used up', async () => {
    mockGetListenWindowUsage.mockResolvedValueOnce({
      secondsUsed: ANONYMOUS_LISTEN_BUDGET_SECONDS,
      oldestJoinedAt: NOW,
    });
    const out = await anonListenBudgetFor('anon:spent', NOW);
    expect(out.overLimit).toBe(true);
    expect(out.secondsLeft).toBe(0);
  });

  it('is over the limit once the budget is exceeded', async () => {
    mockGetListenWindowUsage.mockResolvedValueOnce({
      secondsUsed: ANONYMOUS_LISTEN_BUDGET_SECONDS + 30,
      oldestJoinedAt: NOW,
    });
    const out = await anonListenBudgetFor('anon:over', NOW);
    expect(out.overLimit).toBe(true);
    expect(out.secondsLeft).toBe(0);
  });
});
