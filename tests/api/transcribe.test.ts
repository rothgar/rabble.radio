// tests/api/transcribe.test.ts — POST /api/recordings/transcribe

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { mockGetRecordingById, mockTranscribeRecording } = vi.hoisted(() => ({
  mockGetRecordingById: vi.fn(),
  mockTranscribeRecording: vi.fn(),
}));

vi.mock('@/lib/recording', () => ({ getRecordingById: mockGetRecordingById }));
vi.mock('@/lib/transcription', () => ({ transcribeRecording: mockTranscribeRecording }));

import { POST } from '@/app/api/recordings/transcribe/route';

function cronRequest(body?: unknown): NextRequest {
  return new NextRequest('https://rabble.test/api/recordings/transcribe', {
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

describe('POST /api/recordings/transcribe', () => {
  it('rejects non-cron callers in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const res = await POST(cronRequest({ recordingId: 'rec1' }));
    expect(res.status).toBe(403);
    expect(mockTranscribeRecording).not.toHaveBeenCalled();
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
    expect(mockTranscribeRecording).not.toHaveBeenCalled();
  });

  it('transcribes an existing recording', async () => {
    const recording = { id: 'rec1' };
    mockGetRecordingById.mockResolvedValue(recording);
    mockTranscribeRecording.mockResolvedValue(undefined);
    const res = await POST(cronRequest({ recordingId: 'rec1' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mockTranscribeRecording).toHaveBeenCalledWith(recording);
  });

  it('500s, as a last resort, if transcription throws', async () => {
    mockGetRecordingById.mockResolvedValue({ id: 'rec1' });
    mockTranscribeRecording.mockRejectedValue(new Error('boom'));
    const res = await POST(cronRequest({ recordingId: 'rec1' }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'transcription_failed' });
  });
});
