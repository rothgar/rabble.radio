// tests/api/space-delete-live-show.test.ts
//
// Regression test for #709 (second half): DELETE /api/spaces/[id] on a
// space that is live must end the show the way the "end" action does —
// stop the active recording's egress and turn off audience subscriptions
// before the row is removed. Today the route only flips isLive off
// (setSpaceLive + deleteLiveStatus), so the egress keeps recording into
// the green room and audience subscriptions stay on.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { jsonRequest } from '../helpers/request';
import { makeSpace } from '../helpers/factories';

interface ActiveRecording {
  id: string;
  spaceId: string;
  egressId: string;
  status: string;
  s3Key: string;
  s3Bucket: string;
}

const m = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  resolveSpaceForUser: vi.fn(),
  setSpaceLive: vi.fn(async (_spaceId: string, _live: boolean) => undefined),
  deleteLiveStatus: vi.fn(async () => ({ ok: true })),
  updateCalendarEventStatus: vi.fn(async () => ({ ok: true })),
  listRecordingObjectsForSpace: vi.fn(async () => [] as Array<{ s3Key: string; s3Bucket: string }>),
  deleteRecordingObjects: vi.fn(async () => undefined),
  findActiveRecordingForSpace: vi.fn(async (_spaceId: string) => null as ActiveRecording | null),
  endLiveShow: vi.fn(async (_spaceId: string, _session: unknown) => ({ space: {}, atproto: { ok: true } })),
  stopRecording: vi.fn(async (_egressId: string) => true),
  setAudienceSubscriptions: vi.fn(async (_roomName: string, _allowed: boolean) => 0),
  broadcastRoomData: vi.fn(async () => true),
  roomNameForSpace: (id: string) => `space-${id.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
  getLiveKitClient: vi.fn(),
  spaceDelete: vi.fn(async () => ({})),
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn(),
  },
}));

vi.mock('@/lib/session', () => ({
  getCurrentUser: m.getCurrentUser,
}));

vi.mock('@/lib/spaces', () => ({
  resolveSpaceForUser: m.resolveSpaceForUser,
  setSpaceLive: m.setSpaceLive,
  toPublicSpace: (s: unknown) => s,
  originFromRequest: (request: Request) => new URL(request.url).origin,
  defaultPublicOrigin: () => 'https://rabble.invalid',
}));

vi.mock('@/lib/atproto', () => ({
  deleteLiveStatus: m.deleteLiveStatus,
  updateCalendarEventStatus: m.updateCalendarEventStatus,
  CALENDAR_EVENT_STATUS: {
    scheduled: 'community.lexicon.calendar.event#scheduled',
    cancelled: 'community.lexicon.calendar.event#cancelled',
  },
}));

vi.mock('@/lib/recording', () => ({
  listRecordingObjectsForSpace: m.listRecordingObjectsForSpace,
  deleteRecordingObjects: m.deleteRecordingObjects,
  findActiveRecordingForSpace: m.findActiveRecordingForSpace,
}));

vi.mock('@/lib/live', () => ({
  endLiveShow: m.endLiveShow,
}));

vi.mock('@/lib/livekit', () => ({
  stopRecording: m.stopRecording,
  setAudienceSubscriptions: m.setAudienceSubscriptions,
  broadcastRoomData: m.broadcastRoomData,
  roomNameForSpace: m.roomNameForSpace,
  getLiveKitClient: m.getLiveKitClient,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    space: { delete: m.spaceDelete },
  },
}));

vi.mock('@/lib/show-records', () => ({
  deleteShowRecord: vi.fn(async () => ({ ok: true })),
}));

vi.mock('@/lib/logger', () => ({
  logger: m.logger,
}));

const HOST = {
  did: 'did:plc:host123',
  handle: 'alice.bsky.social',
};

// The show's in-flight recording: this is the egress that must be stopped.
const ACTIVE_RECORDING = {
  id: 'rec1',
  spaceId: 'sp1',
  egressId: 'eg1',
  status: 'starting',
  s3Key: 'recordings/space-sp1-1.mp4',
  s3Bucket: 'rabble-dev-recordings',
};

const makeRequest = (id: string) =>
  jsonRequest('DELETE', `http://localhost/api/spaces/${id}`);

beforeEach(() => {
  vi.clearAllMocks();
  m.getCurrentUser.mockResolvedValue(HOST);
  m.spaceDelete.mockResolvedValue({ id: 'sp1' });
  m.findActiveRecordingForSpace.mockResolvedValue(ACTIVE_RECORDING);
});

describe('DELETE /api/spaces/[id] while the show is live', () => {
  it('ends the show the way the "end" action does before removing the row', async () => {
    m.resolveSpaceForUser.mockResolvedValue({
      space: makeSpace({ id: 'sp1', isLive: true }),
      isHost: true,
    });
    // The post-endLiveShow check (issue #721): the egress stop succeeded,
    // so the recording is no longer `starting` and the delete may proceed.
    m.findActiveRecordingForSpace.mockResolvedValueOnce(null);

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);

    // The show must be ended the way the "end" action ends it: either by
    // going through endLiveShow, or by doing the same steps inline — stop
    // the active egress AND turn off audience subscriptions.
    const endedViaEndLiveShow = m.endLiveShow.mock.calls.some(
      ([spaceId]) => spaceId === 'sp1'
    );
    const stoppedEgress = m.stopRecording.mock.calls.some(
      ([egressId]) => egressId === 'eg1'
    );
    const audienceSubscriptionsOff = m.setAudienceSubscriptions.mock.calls.some(
      ([, allowed]) => allowed === false
    );

    expect(
      endedViaEndLiveShow || (stoppedEgress && audienceSubscriptionsOff)
    ).toBe(true);

    // And the row is still removed.
    expect(m.spaceDelete).toHaveBeenCalledWith({ where: { id: 'sp1' } });
  });

  // Issue #721: endLiveShow leaves the recording `starting` when stopping
  // its egress failed for a real reason, instead of marking it `available`.
  // The delete route must notice that and refuse, not delete the space
  // around a possibly still-running egress.
  it('refuses the delete when the egress stop failed, leaving the recording starting', async () => {
    m.resolveSpaceForUser.mockResolvedValue({
      space: makeSpace({ id: 'sp1', isLive: true }),
      isHost: true,
    });
    // The post-endLiveShow check: the recording is still `starting` because
    // the egress stop failed.
    m.findActiveRecordingForSpace.mockResolvedValueOnce(ACTIVE_RECORDING);

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });

    expect(res.status).toBe(409);
    expect(m.spaceDelete).not.toHaveBeenCalled();
  });
});
