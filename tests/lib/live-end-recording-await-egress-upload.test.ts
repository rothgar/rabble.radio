import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockSetSpaceLive,
  mockEndShowSession,
  mockGetOpenSession,
  mockDeleteLiveStatus,
  mockSetAudienceSubscriptions,
  mockBroadcastRoomData,
  mockStopRecording,
  mockGetObjectSize,
  mockGetSignedDownloadUrl,
  mockEnqueuePdsCopy,
  mockEnqueueTranscription,
  mockRecordingFindFirst,
  mockRecordingFindUnique,
  mockRecordingUpdate,
} = vi.hoisted(() => ({
  mockSetSpaceLive: vi.fn(async () => ({ id: 'sp1', isLive: false, liveGeneration: 3 })),
  mockEndShowSession: vi.fn(async () => undefined),
  mockGetOpenSession: vi.fn(async () => null),
  mockDeleteLiveStatus: vi.fn(async () => ({ ok: true })),
  mockSetAudienceSubscriptions: vi.fn(async () => true),
  mockBroadcastRoomData: vi.fn(async () => true),
  mockStopRecording: vi.fn(async () => true), // stop RPC ok, upload still in flight
  mockGetObjectSize: vi.fn(async () => null), // object NOT in R2 yet
  mockGetSignedDownloadUrl: vi.fn(async () => 'https://r2.invalid/signed'),
  mockEnqueuePdsCopy: vi.fn(async () => undefined),
  mockEnqueueTranscription: vi.fn(async () => undefined),
  mockRecordingFindFirst: vi.fn(),
  mockRecordingFindUnique: vi.fn(),
  mockRecordingUpdate: vi.fn(),
}));

const rawRow = {
  id: 'rec1',
  spaceId: 'sp1',
  egressId: 'eg1',
  status: 'starting',
  startedAt: new Date(),
  endedAt: null,
  expiresAt: new Date(),
  s3Key: 'recordings/sp1-1.mp4',
  s3Bucket: 'rabble-recordings',
  contentType: 'video/mp4',
  sizeBytes: null,
  downloadUrl: null,
  hostDid: 'did:plc:host',
  published: false,
  publishedAt: null,
  pdsUploadStatus: null,
  pdsBlobCid: null,
  pdsSharedRecordUri: null,
  pdsRecordUri: null,
  pdsUploadError: null,
  transcriptUrl: null,
  transcriptError: null,
  topics: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

vi.mock('@/lib/db', () => ({
  prisma: {
    recording: {
      findFirst: mockRecordingFindFirst,
      findUnique: mockRecordingFindUnique,
      update: mockRecordingUpdate,
    },
    space: { findUnique: vi.fn(async () => null), findMany: vi.fn(async () => []) },
  },
}));
vi.mock('@/lib/storage', () => ({
  getObjectSize: mockGetObjectSize,
  getSignedDownloadUrl: mockGetSignedDownloadUrl,
  getStorageConfig: vi.fn(() => ({
    endpoint: 'http://r2.invalid',
    region: 'us-east-1',
    accessKey: 'k',
    secretKey: 's',
    bucket: 'rabble-recordings',
    forcePathStyle: true,
  })),
  deleteObject: vi.fn(async () => true),
}));
vi.mock('@/lib/livekit', () => ({
  roomNameForSpace: (id: string) => `space-${id}`,
  setAudienceSubscriptions: mockSetAudienceSubscriptions,
  broadcastRoomData: mockBroadcastRoomData,
  stopRecording: mockStopRecording,
}));
vi.mock('@/lib/spaces', () => ({ setSpaceLive: mockSetSpaceLive }));
vi.mock('@/lib/stage', () => ({ clearStageForSpace: vi.fn(async () => undefined) }));
vi.mock('@/lib/metrics', () => ({
  endShowSession: mockEndShowSession,
  getOpenSession: mockGetOpenSession,
}));
vi.mock('@/lib/atproto', () => ({ deleteLiveStatus: mockDeleteLiveStatus }));
vi.mock('@/lib/show-limits', () => ({
  showLimitsFor: vi.fn(async () => ({ maxListeners: 100, maxShowMinutes: 75, plan: 'free' })),
}));
vi.mock('@/lib/recording-pds', () => ({
  enqueuePdsCopyIfEligible: mockEnqueuePdsCopy,
  syncSharedRecordAudioUrl: vi.fn(async () => undefined),
}));
vi.mock('@/lib/transcription', () => ({
  enqueueTranscriptionIfEligible: mockEnqueueTranscription,
}));
// @/lib/recording is NOT mocked: the real findActiveRecordingForSpace /
// completeRecording run.

import { endLiveShow } from '@/lib/live';

beforeEach(() => {
  vi.clearAllMocks();
  mockRecordingFindFirst.mockResolvedValue(rawRow);
  mockRecordingFindUnique.mockResolvedValue(rawRow);
  mockRecordingUpdate.mockImplementation(async (args) => ({ ...rawRow, ...args.data }));
});

describe('endLiveShow while the egress upload is still in flight (#1041)', () => {
  it('does not mark the recording available or enqueue its PDS copy / transcription until the object is in R2', async () => {
    await endLiveShow('sp1', { did: 'did:plc:host' });
    expect(mockRecordingUpdate).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'available' }) })
    );
    expect(mockEnqueuePdsCopy).not.toHaveBeenCalled();
    expect(mockEnqueueTranscription).not.toHaveBeenCalled();
  });
});
