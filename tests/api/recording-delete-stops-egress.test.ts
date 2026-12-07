// tests/api/recording-delete-stops-egress.test.ts
//
// Regression test for #709 (first half): deleting a recording that is still
// being made (`status: 'starting'`) must not leave its LiveKit egress
// running. Either the delete stops the egress first, or the request is
// refused (409) until the show ends. Today `deleteRecording`
// (src/lib/recording.ts) removes the row and the (not-yet-uploaded) object
// without ever touching the egress, so the recording keeps running into an
// orphaned S3 key after the row that pointed at it is gone.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  findUnique: vi.fn(),
  recDelete: vi.fn(),
  deleteObject: vi.fn(async () => true),
  getObjectSize: vi.fn(async () => 1234),
  getSignedDownloadUrl: vi.fn(async () => 'https://signed.example/f'),
  getStorageConfig: vi.fn(() => ({ bucket: 'rabble-dev-recordings' })),
  stopRecording: vi.fn(async (_egressId: string) => true),
  setAudienceSubscriptions: vi.fn(async (_roomName: string, _allowed: boolean) => 0),
  broadcastRoomData: vi.fn(async () => true),
  roomNameForSpace: (id: string) => `space-${id.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/db', () => ({
  prisma: {
    recording: {
      findUnique: m.findUnique,
      delete: m.recDelete,
    },
  },
}));
vi.mock('@/lib/storage', () => ({
  deleteObject: m.deleteObject,
  getObjectSize: m.getObjectSize,
  getSignedDownloadUrl: m.getSignedDownloadUrl,
  getStorageConfig: m.getStorageConfig,
}));
vi.mock('@/lib/livekit', () => ({
  stopRecording: m.stopRecording,
  setAudienceSubscriptions: m.setAudienceSubscriptions,
  broadcastRoomData: m.broadcastRoomData,
  roomNameForSpace: m.roomNameForSpace,
}));

const HOST = {
  did: 'did:plc:host',
  handle: 'host.bsky.social',
  displayName: 'Host',
  locale: 'en',
};

// A Prisma-shaped Recording row still being recorded.
const STARTING_ROW = {
  id: 'rec1',
  spaceId: 'sp1',
  egressId: 'eg1',
  status: 'starting',
  startedAt: '2026-12-01T10:00:00.000Z',
  endedAt: null,
  expiresAt: '2027-01-01T10:00:00.000Z',
  s3Key: 'recordings/space-sp1-1.mp4',
  s3Bucket: 'rabble-dev-recordings',
  contentType: 'audio/mpeg',
  sizeBytes: null,
  downloadUrl: null,
  hostDid: 'did:plc:host',
  published: 0,
  publishedAt: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};

const req = () =>
  new NextRequest('http://localhost/api/recordings/rec1', { method: 'DELETE' });
const ctx = { params: Promise.resolve({ id: 'rec1' }) };

beforeEach(() => {
  vi.clearAllMocks();
  m.getCurrentUser.mockResolvedValue(HOST);
  m.findUnique.mockResolvedValue(STARTING_ROW);
  m.recDelete.mockResolvedValue(STARTING_ROW);
});

describe('DELETE /api/recordings/[id] while the recording is still running', () => {
  it('stops the egress (or refuses the delete) for a starting recording', async () => {
    const { DELETE } = await import('@/app/api/recordings/[id]/route');
    const res = await DELETE(req(), ctx);

    const stoppedEgress = m.stopRecording.mock.calls.some(
      ([egressId]) => egressId === 'eg1'
    );
    // Acceptable end states: the delete was refused (409) until the show
    // ends, or it went through (200) but stopped the egress first.
    expect(res.status === 409 || (res.status === 200 && stoppedEgress)).toBe(
      true
    );
  });
});
