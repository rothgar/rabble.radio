// tests/api/transcription-retry.test.ts — POST /api/recordings/transcription-retry

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { mockRetry } = vi.hoisted(() => ({ mockRetry: vi.fn() }));

vi.mock('@/lib/transcription', () => ({ retryFailedTranscriptions: mockRetry }));

import { POST } from '@/app/api/recordings/transcription-retry/route';

function cronRequest(): NextRequest {
  return new NextRequest('https://rabble.test/api/recordings/transcription-retry', {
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

describe('POST /api/recordings/transcription-retry', () => {
  it('rejects non-cron callers in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const res = await POST(cronRequest());
    expect(res.status).toBe(403);
    expect(mockRetry).not.toHaveBeenCalled();
  });

  it('returns the number of re-enqueued recordings', async () => {
    mockRetry.mockResolvedValue(3);
    const res = await POST(cronRequest());
    expect(await res.json()).toEqual({ retried: 3 });
  });

  it('returns a fixed message on failure, never the upstream error', async () => {
    mockRetry.mockRejectedValue(new Error('D1_ERROR: table locked'));
    const res = await POST(cronRequest());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'transcription_retry_failed',
      message: 'Failed to retry failed transcriptions.',
    });
  });
});
