// tests/api/recording-delete.test.ts
//
// DELETE /api/recordings/[id]: host-only delete of a recording (S3 object
// + DB row), handled by @/lib/recording's deleteRecording.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => {
  class RecordingStateError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.name = 'RecordingStateError';
      this.code = code;
    }
  }
  return {
    getCurrentUser: vi.fn(),
    getRecordingById: vi.fn(),
    deleteRecording: vi.fn(),
    RecordingStateError,
  };
});

vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/recording', () => ({
  getRecordingById: m.getRecordingById,
  deleteRecording: m.deleteRecording,
  RecordingStateError: m.RecordingStateError,
}));
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

function rec(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rec1',
    spaceId: 'sp1',
    hostDid: 'did:plc:host',
    status: 'available',
    published: false,
    s3Key: 'k',
    s3Bucket: 'b',
    ...overrides,
  };
}
const ctx = { params: Promise.resolve({ id: 'rec1' }) };
const req = () => new NextRequest('http://localhost/api/recordings/rec1', { method: 'DELETE' });

beforeEach(() => {
  vi.clearAllMocks();
  m.getCurrentUser.mockResolvedValue({ did: 'did:plc:host', handle: 'alice.bsky.social' });
  m.getRecordingById.mockResolvedValue(rec());
  m.deleteRecording.mockResolvedValue(rec());
});

describe('DELETE /api/recordings/[id]', () => {
  it('requires a session', async () => {
    m.getCurrentUser.mockResolvedValueOnce(null);
    const { DELETE } = await import('@/app/api/recordings/[id]/route');
    expect((await DELETE(req(), ctx)).status).toBe(401);
    expect(m.deleteRecording).not.toHaveBeenCalled();
  });

  it('404s an unknown recording', async () => {
    m.getRecordingById.mockResolvedValueOnce(null);
    const { DELETE } = await import('@/app/api/recordings/[id]/route');
    expect((await DELETE(req(), ctx)).status).toBe(404);
    expect(m.deleteRecording).not.toHaveBeenCalled();
  });

  it('rejects non-hosts', async () => {
    m.getCurrentUser.mockResolvedValueOnce({ did: 'did:plc:other', handle: 'bob' });
    const { DELETE } = await import('@/app/api/recordings/[id]/route');
    const res = await DELETE(req(), ctx);
    expect(res.status).toBe(403);
    expect(m.deleteRecording).not.toHaveBeenCalled();
  });

  it('deletes for the host', async () => {
    const { DELETE } = await import('@/app/api/recordings/[id]/route');
    const res = await DELETE(req(), ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(m.deleteRecording).toHaveBeenCalledWith('rec1');
  });

  it('500s when deleteRecording throws', async () => {
    m.deleteRecording.mockRejectedValueOnce(new Error('S3 unavailable'));
    const { DELETE } = await import('@/app/api/recordings/[id]/route');
    const res = await DELETE(req(), ctx);
    expect(res.status).toBe(500);
  });

  it('409s a recording whose egress is still running (issue #709)', async () => {
    m.getRecordingById.mockResolvedValueOnce(rec({ status: 'starting' }));
    m.deleteRecording.mockRejectedValueOnce(
      new m.RecordingStateError('in_progress', 'Recording is still in progress.')
    );
    const { DELETE } = await import('@/app/api/recordings/[id]/route');
    const res = await DELETE(req(), ctx);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe('in_progress');
  });
});
