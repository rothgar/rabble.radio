// tests/api/remove-listen-limited.test.ts — POST /api/spaces/remove-listen-limited

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { mockRemoveListenLimitedListeners } = vi.hoisted(() => ({
  mockRemoveListenLimitedListeners: vi.fn(),
}));

vi.mock('@/lib/listen-limit', () => ({ removeListenLimitedListeners: mockRemoveListenLimitedListeners }));

import { POST } from '@/app/api/spaces/remove-listen-limited/route';

function cronRequest(): NextRequest {
  return new NextRequest('https://rabble.test/api/spaces/remove-listen-limited', { method: 'POST' });
}

const g = globalThis as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
  delete g.__rabbleCronToken;
});

describe('POST /api/spaces/remove-listen-limited', () => {
  it('rejects non-cron callers in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const res = await POST(cronRequest());
    expect(res.status).toBe(403);
    expect(mockRemoveListenLimitedListeners).not.toHaveBeenCalled();
  });

  it('returns the removed count', async () => {
    mockRemoveListenLimitedListeners.mockResolvedValue(2);
    const res = await POST(cronRequest());
    expect(await res.json()).toEqual({ removed: 2 });
  });

  it('returns a fixed message on failure, never the upstream error', async () => {
    mockRemoveListenLimitedListeners.mockRejectedValue(new Error('D1_ERROR: table spaces locked'));
    const res = await POST(cronRequest());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'remove_listen_limited_failed',
      message: 'Failed to remove listen-limited listeners.',
    });
  });
});
