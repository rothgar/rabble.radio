// tests/api/mentions-collect.test.ts — POST /api/mentions/collect

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { mockCollectBlueskyMentions } = vi.hoisted(() => ({
  mockCollectBlueskyMentions: vi.fn(),
}));

vi.mock('@/lib/bluesky-mentions', () => ({ collectBlueskyMentions: mockCollectBlueskyMentions }));

import { POST as collectMentions } from '@/app/api/mentions/collect/route';

function cronRequest(): NextRequest {
  return new NextRequest('https://rabble.test/api/mentions/collect', { method: 'POST' });
}

const g = globalThis as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
  delete g.__rabbleCronToken;
});

describe('POST /api/mentions/collect', () => {
  it('rejects non-cron callers in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const res = await collectMentions(cronRequest());
    expect(res.status).toBe(403);
    expect(mockCollectBlueskyMentions).not.toHaveBeenCalled();
  });

  it('returns how many mentions were collected', async () => {
    mockCollectBlueskyMentions.mockResolvedValue({ collected: 2 });
    const res = await collectMentions(cronRequest());
    expect(await res.json()).toEqual({ collected: 2 });
  });

  it('returns a fixed message on failure, never the upstream error', async () => {
    mockCollectBlueskyMentions.mockRejectedValue(new Error('D1_ERROR: table locked'));
    const res = await collectMentions(cronRequest());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'collect_failed',
      message: 'Failed to run the mentions watcher.',
    });
  });
});
