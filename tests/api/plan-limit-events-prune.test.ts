// tests/api/plan-limit-events-prune.test.ts — POST /api/plan-limit-events/prune

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { mockPruneOldPlanLimitEvents } = vi.hoisted(() => ({
  mockPruneOldPlanLimitEvents: vi.fn(),
}));

vi.mock('@/lib/plan-limit-events', () => ({ pruneOldPlanLimitEvents: mockPruneOldPlanLimitEvents }));

import { POST } from '@/app/api/plan-limit-events/prune/route';

function cronRequest(): NextRequest {
  return new NextRequest('https://rabble.test/api/plan-limit-events/prune', { method: 'POST' });
}

const g = globalThis as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
  delete g.__rabbleCronToken;
});

describe('POST /api/plan-limit-events/prune', () => {
  it('rejects non-cron callers in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const res = await POST(cronRequest());
    expect(res.status).toBe(403);
    expect(mockPruneOldPlanLimitEvents).not.toHaveBeenCalled();
  });

  it('returns the pruned count', async () => {
    mockPruneOldPlanLimitEvents.mockResolvedValue(3);
    const res = await POST(cronRequest());
    expect(await res.json()).toEqual({ pruned: 3 });
  });

  it('returns a fixed message on failure, never the upstream error', async () => {
    mockPruneOldPlanLimitEvents.mockRejectedValue(new Error('D1_ERROR: table locked'));
    const res = await POST(cronRequest());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'prune_failed',
      message: 'Failed to prune plan-limit events.',
    });
  });
});
