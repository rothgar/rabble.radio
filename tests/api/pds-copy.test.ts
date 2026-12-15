// tests/api/pds-copy.test.ts — POST /api/recordings/pds-copy

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { mockGetRecordingById, mockCopyRecordingToPds } = vi.hoisted(() => ({
  mockGetRecordingById: vi.fn(),
  mockCopyRecordingToPds: vi.fn(),
}));

vi.mock('@/lib/recording', () => ({ getRecordingById: mockGetRecordingById }));
vi.mock('@/lib/recording-pds', () => ({ copyRecordingToPds: mockCopyRecordingToPds }));

import { POST } from '@/app/api/recordings/pds-copy/route';

function cronRequest(body?: unknown): NextRequest {
  return new NextRequest('https://rabble.test/api/recordings/pds-copy', {
    method: 'POST',
    body: body === undefined ? undefined : JSON.stringify(body),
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

describe('POST /api/recordings/pds-copy', () => {
  it('rejects non-cron callers in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const res = await POST(cronRequest({ recordingId: 'rec1' }));
    expect(res.status).toBe(403);
    expect(mockCopyRecordingToPds).not.toHaveBeenCalled();
  });

  it('rejects a body with no recordingId', async () => {
    const res = await POST(cronRequest({}));
    expect(res.status).toBe(400);
  });

  it('rejects an unparsable body', async () => {
    const res = await POST(cronRequest());
    expect(res.status).toBe(400);
  });

  it('404s when the recording does not exist', async () => {
    mockGetRecordingById.mockResolvedValue(null);
    const res = await POST(cronRequest({ recordingId: 'rec1' }));
    expect(res.status).toBe(404);
    expect(mockCopyRecordingToPds).not.toHaveBeenCalled();
  });

  it('runs the copy for an existing recording', async () => {
    const recording = { id: 'rec1' };
    mockGetRecordingById.mockResolvedValue(recording);
    mockCopyRecordingToPds.mockResolvedValue(undefined);
    const res = await POST(cronRequest({ recordingId: 'rec1' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mockCopyRecordingToPds).toHaveBeenCalledWith(recording);
  });

  it('500s, as a last resort, if the copy throws', async () => {
    mockGetRecordingById.mockResolvedValue({ id: 'rec1' });
    mockCopyRecordingToPds.mockRejectedValue(new Error('PDS unreachable at 10.0.0.1'));
    const res = await POST(cronRequest({ recordingId: 'rec1' }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'copy_failed' });
  });
});
