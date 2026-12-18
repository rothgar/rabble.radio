// tests/api/retry-retractions.test.ts — POST /api/labels/retry-retractions

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { mockRetry } = vi.hoisted(() => ({ mockRetry: vi.fn() }));

vi.mock('@/lib/show-labels', () => ({ retryPendingRetractions: mockRetry }));

import { POST } from '@/app/api/labels/retry-retractions/route';

function cronRequest(): NextRequest {
  return new NextRequest('https://rabble.test/api/labels/retry-retractions', {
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

describe('POST /api/labels/retry-retractions', () => {
  it('rejects non-cron callers in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const res = await POST(cronRequest());
    expect(res.status).toBe(403);
    expect(mockRetry).not.toHaveBeenCalled();
  });

  it('returns the number of retractions driven', async () => {
    mockRetry.mockResolvedValue(3);
    const res = await POST(cronRequest());
    expect(await res.json()).toEqual({ retried: 3 });
  });

  it('returns a fixed message on failure, never the upstream error', async () => {
    mockRetry.mockRejectedValue(new Error('D1_ERROR: table locked'));
    const res = await POST(cronRequest());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'retry_retractions_failed',
      message: 'Failed to retry pending retractions.',
    });
  });
});
