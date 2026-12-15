// tests/api/episode-downloads-prune.test.ts — POST /api/episode-downloads/prune

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { mockPrune } = vi.hoisted(() => ({
  mockPrune: vi.fn(),
}));

vi.mock('@/lib/episode-downloads', () => ({
  pruneEpisodeDownloadDedup: mockPrune,
}));

import { POST } from '@/app/api/episode-downloads/prune/route';

function cronRequest(): NextRequest {
  return new NextRequest('https://rabble.test/api/episode-downloads/prune', { method: 'POST' });
}

const g = globalThis as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
  delete g.__rabbleCronToken;
});

describe('POST /api/episode-downloads/prune', () => {
  it('rejects non-cron callers in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const res = await POST(cronRequest());
    expect(res.status).toBe(403);
    expect(mockPrune).not.toHaveBeenCalled();
  });

  it('returns the pruned count', async () => {
    mockPrune.mockResolvedValue(7);
    const res = await POST(cronRequest());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ pruned: 7 });
  });

  it('returns a fixed message on failure, never the upstream error', async () => {
    mockPrune.mockRejectedValue(new Error('D1_ERROR: table locked'));
    const res = await POST(cronRequest());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'prune_failed',
      message: 'Failed to prune episode download markers.',
    });
  });
});
