// tests/lib/live-end-egress-stop-failure.test.ts
//
// Reproduction for #721: when the LiveKit egress stop fails (the stopEgress
// call errors or times out), endLiveShow must not mark the recording
// `available`. The egress may still be running, so the row must stay
// `starting` — that is what keeps both delete routes from deleting around a
// live egress. Today endLiveShow (src/lib/live.ts) ignores the boolean
// stopRecording returns and calls completeRecording unconditionally.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockSetSpaceLive,
  mockEndShowSession,
  mockDeleteLiveStatus,
  mockSetAudienceSubscriptions,
  mockBroadcastRoomData,
  mockStopRecording,
  mockFindActiveRecordingForSpace,
  mockCompleteRecording,
  mockFailRecording,
  mockClearStageForSpace,
} = vi.hoisted(() => ({
  mockSetSpaceLive: vi.fn(),
  mockEndShowSession: vi.fn(async () => undefined),
  mockDeleteLiveStatus: vi.fn(),
  mockSetAudienceSubscriptions: vi.fn(async () => 0),
  mockBroadcastRoomData: vi.fn(async () => true),
  mockStopRecording: vi.fn(),
  mockFindActiveRecordingForSpace: vi.fn(),
  mockCompleteRecording: vi.fn(async () => true),
  mockFailRecording: vi.fn(async () => undefined),
  mockClearStageForSpace: vi.fn(async () => undefined),
}));

vi.mock('@/lib/db', () => ({ prisma: { space: { findMany: vi.fn(async () => []) } } }));
vi.mock('@/lib/spaces', () => ({ setSpaceLive: mockSetSpaceLive }));
vi.mock('@/lib/stage', () => ({ clearStageForSpace: mockClearStageForSpace }));
vi.mock('@/lib/metrics', () => ({
  endShowSession: mockEndShowSession,
  getOpenSession: vi.fn(async () => null),
}));
vi.mock('@/lib/atproto', () => ({ deleteLiveStatus: mockDeleteLiveStatus }));
vi.mock('@/lib/show-limits', () => ({
  showLimitsFor: vi.fn(async () => ({ maxListeners: 100, maxShowMinutes: 75 })),
}));
vi.mock('@/lib/livekit', () => ({
  roomNameForSpace: (id: string) => `space-${id}`,
  setAudienceSubscriptions: mockSetAudienceSubscriptions,
  broadcastRoomData: mockBroadcastRoomData,
  stopRecording: mockStopRecording,
}));
vi.mock('@/lib/recording', () => ({
  findActiveRecordingForSpace: mockFindActiveRecordingForSpace,
  completeRecording: mockCompleteRecording,
  failRecording: mockFailRecording,
}));

import { endLiveShow } from '@/lib/live';

beforeEach(() => {
  vi.clearAllMocks();
  mockSetSpaceLive.mockResolvedValue({ id: 'sp1', isLive: false, liveGeneration: 3 });
  mockDeleteLiveStatus.mockResolvedValue({ ok: true });
});

describe('endLiveShow when the egress stop fails', () => {
  it('keeps the recording starting instead of marking it available', async () => {
    mockFindActiveRecordingForSpace.mockResolvedValueOnce({ egressId: 'eg1' });
    // The LiveKit stopEgress call errored (API error / timeout):
    // stopRecording reports false.
    mockStopRecording.mockResolvedValueOnce(false);

    await endLiveShow('sp1', { did: 'did:plc:host' });

    // The egress may still be running: the row must stay `starting` so the
    // delete routes keep refusing instead of deleting around a live egress.
    expect(mockCompleteRecording).not.toHaveBeenCalled();
    expect(mockFailRecording).not.toHaveBeenCalled();
  });
});
