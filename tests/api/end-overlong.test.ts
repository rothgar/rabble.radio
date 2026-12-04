// tests/api/end-overlong.test.ts — POST /api/spaces/end-overlong

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { mockEndOverlongShows } = vi.hoisted(() => ({
  mockEndOverlongShows: vi.fn(),
}));

vi.mock('@/lib/live', () => ({ endOverlongShows: mockEndOverlongShows }));

import { POST } from '@/app/api/spaces/end-overlong/route';

function cronRequest(): NextRequest {
  return new NextRequest('https://rabble.test/api/spaces/end-overlong', { method: 'POST' });
}

const g = globalThis as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
  delete g.__rabbleCronToken;
});

describe('POST /api/spaces/end-overlong', () => {
  it('rejects non-cron callers in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const res = await POST(cronRequest());
    expect(res.status).toBe(403);
    expect(mockEndOverlongShows).not.toHaveBeenCalled();
  });

  it('returns the ended count', async () => {
    mockEndOverlongShows.mockResolvedValue(2);
    const res = await POST(cronRequest());
    expect(await res.json()).toEqual({ ended: 2 });
  });

  it('returns a fixed message on failure, never the upstream error', async () => {
    mockEndOverlongShows.mockRejectedValue(new Error('D1_ERROR: table spaces locked'));
    const res = await POST(cronRequest());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'end_overlong_failed',
      message: 'Failed to end overlong shows.',
    });
  });
});
