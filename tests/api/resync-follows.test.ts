// tests/api/resync-follows.test.ts — POST /api/users/resync-follows

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { mockResyncDueFollowImports } = vi.hoisted(() => ({
  mockResyncDueFollowImports: vi.fn(),
}));

vi.mock('@/lib/follow-import', () => ({ resyncDueFollowImports: mockResyncDueFollowImports }));

import { POST as resyncFollows } from '@/app/api/users/resync-follows/route';

function cronRequest(): NextRequest {
  return new NextRequest('https://rabble.test/api/users/resync-follows', { method: 'POST' });
}

const g = globalThis as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
  delete g.__rabbleCronToken;
});

describe('POST /api/users/resync-follows', () => {
  it('rejects non-cron callers in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const res = await resyncFollows(cronRequest());
    expect(res.status).toBe(403);
    expect(mockResyncDueFollowImports).not.toHaveBeenCalled();
  });

  it('returns how many users were resynced', async () => {
    mockResyncDueFollowImports.mockResolvedValue({ attempted: 25, succeeded: 24 });
    const res = await resyncFollows(cronRequest());
    expect(await res.json()).toEqual({ attempted: 25, succeeded: 24 });
  });

  it('returns a fixed message on failure, never the upstream error', async () => {
    mockResyncDueFollowImports.mockRejectedValue(new Error('D1_ERROR: table users locked'));
    const res = await resyncFollows(cronRequest());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'resync_failed',
      message: 'Failed to run the follow resync.',
    });
  });
});
