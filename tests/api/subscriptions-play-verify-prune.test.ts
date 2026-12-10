// tests/api/subscriptions-play-verify-prune.test.ts — POST /api/subscriptions/play/verify/prune

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { mockPruneOldPlayVerifyCalls } = vi.hoisted(() => ({
  mockPruneOldPlayVerifyCalls: vi.fn(),
}));

vi.mock('@/lib/play-verify-limit', () => ({
  pruneOldPlayVerifyCalls: mockPruneOldPlayVerifyCalls,
}));

import { POST } from '@/app/api/subscriptions/play/verify/prune/route';

function cronRequest(): NextRequest {
  return new NextRequest('https://rabble.test/api/subscriptions/play/verify/prune', {
    method: 'POST',
  });
}

const g = globalThis as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
  delete g.__rabbleCronToken;
});

describe('POST /api/subscriptions/play/verify/prune', () => {
  it('rejects non-cron callers in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const res = await POST(cronRequest());
    expect(res.status).toBe(403);
    expect(mockPruneOldPlayVerifyCalls).not.toHaveBeenCalled();
  });

  it('returns the pruned count', async () => {
    mockPruneOldPlayVerifyCalls.mockResolvedValue(3);
    const res = await POST(cronRequest());
    expect(await res.json()).toEqual({ pruned: 3 });
  });

  it('returns a fixed message on failure, never the upstream error', async () => {
    mockPruneOldPlayVerifyCalls.mockRejectedValue(new Error('D1_ERROR: table locked'));
    const res = await POST(cronRequest());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'prune_failed',
      message: 'Failed to prune play verify calls.',
    });
  });
});
