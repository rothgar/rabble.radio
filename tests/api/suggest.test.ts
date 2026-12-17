// tests/api/suggest.test.ts — POST /api/spaces/suggest

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { mockRunSuggestionCycle } = vi.hoisted(() => ({
  mockRunSuggestionCycle: vi.fn(),
}));

vi.mock('@/lib/suggested-shows', () => ({
  runSuggestionCycle: mockRunSuggestionCycle,
}));

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { POST } from '@/app/api/spaces/suggest/route';

function cronRequest(): NextRequest {
  return new NextRequest('https://rabble.test/api/spaces/suggest', {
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

describe('POST /api/spaces/suggest', () => {
  it('rejects non-cron callers in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const res = await POST(cronRequest());
    expect(res.status).toBe(403);
    expect(mockRunSuggestionCycle).not.toHaveBeenCalled();
  });

  it('runs the cycle and returns its result', async () => {
    mockRunSuggestionCycle.mockResolvedValue({
      expired: 1,
      created: { en: 2, ja: 2 },
      sourceErrors: [],
    });
    const res = await POST(cronRequest());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      expired: 1,
      created: { en: 2, ja: 2 },
      sourceErrors: [],
    });
  });

  it('returns a fixed message on failure, never the upstream error', async () => {
    mockRunSuggestionCycle.mockRejectedValue(
      new Error('D1_ERROR: table spaces locked')
    );
    const res = await POST(cronRequest());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'suggest_failed',
      message: 'Suggestion cycle failed.',
    });
  });
});
