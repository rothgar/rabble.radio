// tests/api/space-delete.test.ts
//
// Exercises DELETE /api/spaces/[id]. Mocks the session/spaces/atproto/db
// modules so we can drive auth, host role, live-state cleanup, the
// best-effort recording-object cleanup, and the final prisma.space.delete
// call.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeSpace } from '../helpers/factories';
import { jsonRequest } from '../helpers/request';
import { mockSession, prismaStub } from '../helpers/mocks';

// The route is imported dynamically inside each test below, so (unlike
// tests/api/reactions.test.ts, which imports it statically) these vi.mock
// factories run lazily at test time: they can call the tests/helpers/mocks
// builders directly, since by then the rest of this file's top level has
// already executed.
const mockGetCurrentUser = mockSession();
const prisma = prismaStub({ space: ['delete'], showAiring: ['delete', 'deleteMany'] });

const {
  mockResolveSpaceForUser,
  mockEndLiveShow,
  mockUpdateCalendarEventStatus,
  mockListRecordingObjectsForSpace,
  mockDeleteRecordingObjects,
  mockFindActiveRecordingForSpace,
  mockRetractShowTopicLabels,
  mockCollectShowRetractions,
  mockApplyShowRetractions,
  mockDeleteShowRecordingsAndCollectRetractions,
  mockMergeShowRetractions,
  mockLogger,
} = vi.hoisted(() => ({
  mockResolveSpaceForUser: vi.fn(),
  mockEndLiveShow: vi.fn(),
  mockUpdateCalendarEventStatus: vi.fn(),
  mockListRecordingObjectsForSpace: vi.fn(),
  mockDeleteRecordingObjects: vi.fn(),
  mockFindActiveRecordingForSpace: vi.fn(),
  mockRetractShowTopicLabels: vi.fn(async () => undefined),
  mockCollectShowRetractions: vi.fn(
    async (): Promise<{ values: string[]; subjects: string[] } | null> => null
  ),
  mockApplyShowRetractions: vi.fn(async (): Promise<void> => undefined),
  mockDeleteShowRecordingsAndCollectRetractions: vi.fn(
    async (): Promise<{ values: string[]; subjects: string[] } | null> => null
  ),
  mockMergeShowRetractions: vi.fn(),
  mockLogger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn(),
  },
}));

vi.mock('@/lib/session', () => ({
  getCurrentUser: mockGetCurrentUser,
}));

vi.mock('@/lib/spaces', () => ({
  resolveSpaceForUser: mockResolveSpaceForUser,
  toPublicSpace: vi.fn((s: unknown) => s),
  originFromRequest: (request: Request) => new URL(request.url).origin,
  defaultPublicOrigin: () => 'https://rabble.invalid',
}));

vi.mock('@/lib/live', () => ({
  endLiveShow: mockEndLiveShow,
}));

vi.mock('@/lib/atproto', () => ({
  updateCalendarEventStatus: mockUpdateCalendarEventStatus,
  CALENDAR_EVENT_STATUS: {
    scheduled: 'community.lexicon.calendar.event#scheduled',
    cancelled: 'community.lexicon.calendar.event#cancelled',
  },
}));

vi.mock('@/lib/recording', () => ({
  listRecordingObjectsForSpace: mockListRecordingObjectsForSpace,
  deleteRecordingObjects: mockDeleteRecordingObjects,
  findActiveRecordingForSpace: mockFindActiveRecordingForSpace,
}));

vi.mock('@/lib/db', () => ({ prisma }));

vi.mock('@/lib/show-records', () => ({
  deleteShowRecord: vi.fn(async () => ({ ok: true })),
}));

vi.mock('@/lib/show-labels', () => ({
  retractShowTopicLabels: mockRetractShowTopicLabels,
  collectShowRetractions: mockCollectShowRetractions,
  applyShowRetractions: mockApplyShowRetractions,
  deleteShowRecordingsAndCollectRetractions:
    mockDeleteShowRecordingsAndCollectRetractions,
  mergeShowRetractions: mockMergeShowRetractions,
}));

vi.mock('@/lib/logger', () => ({
  logger: mockLogger,
}));

const HOST = {
  did: 'did:plc:host123',
  handle: 'alice.bsky.social',
};

beforeEach(() => {
  // resetAllMocks clears both call history AND queued implementations so
  // leftover mockResolvedValueOnce values from earlier tests do not leak.
  vi.resetAllMocks();
  // Space deletion always succeeds unless a test wants to simulate failure.
  prisma.space.delete.mockResolvedValue({ id: 'sp1' });
  // External cleanup helpers succeed by default.
  mockEndLiveShow.mockResolvedValue({ space: {}, atproto: { ok: true } });
  mockUpdateCalendarEventStatus.mockResolvedValue({ ok: true });
  mockListRecordingObjectsForSpace.mockResolvedValue([]);
  mockDeleteRecordingObjects.mockResolvedValue(undefined);
  mockFindActiveRecordingForSpace.mockResolvedValue(null);
  mockDeleteShowRecordingsAndCollectRetractions.mockResolvedValue(null);
  // Mirror the real union so the route's wiring can be asserted end to end.
  mockMergeShowRetractions.mockImplementation(
    (a: { values: string[]; subjects: string[] } | null,
      b: { values: string[]; subjects: string[] } | null) => {
      if (!a) return b;
      if (!b) return a;
      return {
        values: [...new Set([...a.values, ...b.values])],
        subjects: [...new Set([...a.subjects, ...b.subjects])],
      };
    }
  );
});

function makeRequest(id: string) {
  return jsonRequest('DELETE', `http://localhost/api/spaces/${id}`);
}

/**
 * Return the global invocation index of the first call to a vi.fn(), or -1
 * if the mock was never called. Vitest shares a global counter across all
 * mocks (jest-compatible `invocationCallOrder`), so a single index is
 * enough to compare two mocks' call ordering.
 */
type MockFn = { mock: { invocationCallOrder: number[] } };
function callIndex(mockFn: MockFn): number {
  return mockFn.mock.invocationCallOrder[0] ?? -1;
}

describe('DELETE /api/spaces/[id]', () => {
  it('returns 401 when no user is signed in', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(null);
    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe('unauthorized');
    expect(prisma.space.delete).not.toHaveBeenCalled();
    expect(mockResolveSpaceForUser).not.toHaveBeenCalled();
  });

  it('returns 404 when id route param is empty', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest(''), {
      params: Promise.resolve({ id: '' }),
    });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe('not_found');
    expect(mockResolveSpaceForUser).not.toHaveBeenCalled();
    expect(prisma.space.delete).not.toHaveBeenCalled();
  });

  it('returns 404 when user is not the host', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace(),
      isHost: false,
    });
    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    // 404, not 403: a non-host must not be able to confirm the show exists
    // (issue #778).
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe('not_found');
    expect(prisma.space.delete).not.toHaveBeenCalled();
    expect(mockEndLiveShow).not.toHaveBeenCalled();
  });

  it('returns 404 when resolveSpaceForUser returns null', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    mockResolveSpaceForUser.mockResolvedValueOnce(null);
    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('missing'), {
      params: Promise.resolve({ id: 'missing' }),
    });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe('not_found');
    expect(prisma.space.delete).not.toHaveBeenCalled();
  });

  it('deletes an offline space and returns ok', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true });

    // Not live → the live-show teardown must NOT be called.
    expect(mockEndLiveShow).not.toHaveBeenCalled();
    // The space row is removed.
    expect(prisma.space.delete).toHaveBeenCalledTimes(1);
    expect(prisma.space.delete).toHaveBeenCalledWith({
      where: { id: 'sp1' },
    });
    // The show's `radio.rabble.show` PDS record is removed too (issue #978).
    const { deleteShowRecord } = await import('@/lib/show-records');
    expect(deleteShowRecord).toHaveBeenCalledWith('did:plc:host123', 'sp1');
  });

  it('collects the topic labels before deleting and applies the retraction after (issue #1057)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    const retraction = {
      values: ['music'],
      subjects: ['at://did:plc:host123/radio.rabble.show/sp1'],
    };
    mockCollectShowRetractions.mockResolvedValueOnce(retraction);

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);

    // The topics/subjects must be read BEFORE the row delete (recordings
    // cascade with the space, so their topics are unreadable afterwards)...
    expect(mockCollectShowRetractions).toHaveBeenCalledWith('did:plc:host123', 'sp1');
    expect(callIndex(mockCollectShowRetractions)).toBeLessThan(callIndex(prisma.space.delete));
    // ...and the retraction itself is applied AFTER the delete, so the host-DID
    // rollup check sees the post-delete state and a concurrently-deleted sibling
    // show is already gone (issue #1057).
    expect(mockApplyShowRetractions).toHaveBeenCalledWith(
      'did:plc:host123',
      'sp1',
      retraction
    );
    expect(callIndex(prisma.space.delete)).toBeLessThan(callIndex(mockApplyShowRetractions));
  });

  it('deletes the recording rows just before the space row so their delete-time state is captured (issue #1095)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);

    // The recording rows are deleted (and read back) BEFORE the space row, so
    // the RETURNING rows reflect what the cascade is about to remove.
    expect(mockDeleteShowRecordingsAndCollectRetractions).toHaveBeenCalledWith(
      'did:plc:host123',
      'sp1'
    );
    expect(
      callIndex(mockDeleteShowRecordingsAndCollectRetractions)
    ).toBeLessThan(callIndex(prisma.space.delete));
  });

  it('retracts topics stored after the early read, unioning the delete-time collect (issue #1095)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    // The early collect predates the classification, so it sees nothing...
    mockCollectShowRetractions.mockResolvedValueOnce(null);
    // ...but the classification finishes before the delete, so the delete-time
    // collect (RETURNING) carries the topics.
    const late = {
      values: ['music'],
      subjects: ['at://did:plc:host123/radio.rabble.show.recording/TID1'],
    };
    mockDeleteShowRecordingsAndCollectRetractions.mockResolvedValueOnce(late);

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);

    // The delete-time topics are retracted even though the early read was empty.
    expect(mockApplyShowRetractions).toHaveBeenCalledWith(
      'did:plc:host123',
      'sp1',
      late
    );
  });

  it('unions the early collect with the delete-time collect (issue #1095)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    const early = {
      values: ['music'],
      subjects: ['at://did:plc:host123/radio.rabble.show/sp1'],
    };
    const late = {
      values: ['gaming'],
      subjects: ['at://did:plc:host123/radio.rabble.show.recording/TID1'],
    };
    mockCollectShowRetractions.mockResolvedValueOnce(early);
    mockDeleteShowRecordingsAndCollectRetractions.mockResolvedValueOnce(late);

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);

    // Both the early and the delete-time collects are retracted.
    expect(mockApplyShowRetractions).toHaveBeenCalledWith('did:plc:host123', 'sp1', {
      values: ['music', 'gaming'],
      subjects: [
        'at://did:plc:host123/radio.rabble.show/sp1',
        'at://did:plc:host123/radio.rabble.show.recording/TID1',
      ],
    });
  });

  it('still applies the early retraction when the delete-time collect throws (issue #1095)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    const early = {
      values: ['music'],
      subjects: ['at://did:plc:host123/radio.rabble.show/sp1'],
    };
    mockCollectShowRetractions.mockResolvedValueOnce(early);
    // The delete-time collect (DELETE ... RETURNING) rejects, e.g. a transient
    // D1 error. The early collect must still be retracted and the delete must
    // still proceed.
    mockDeleteShowRecordingsAndCollectRetractions.mockRejectedValueOnce(
      new Error('D1 unavailable')
    );

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    // The delete-time failure is logged...
    expect(mockLogger.warn).toHaveBeenCalledWith(
      'space.delete.retract_delete_collect_failed',
      expect.objectContaining({ spaceId: 'sp1' })
    );
    // ...but the early retraction is still applied and the space is deleted.
    expect(mockApplyShowRetractions).toHaveBeenCalledWith(
      'did:plc:host123',
      'sp1',
      early
    );
    expect(prisma.space.delete).toHaveBeenCalledWith({ where: { id: 'sp1' } });
  });

  it('still retracts and cleans up S3 when the space-row delete fails, then 500s (issue #1095)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    const early = {
      values: ['music'],
      subjects: ['at://did:plc:host123/radio.rabble.show/sp1'],
    };
    mockCollectShowRetractions.mockResolvedValueOnce(early);
    const refs = [{ s3Key: 'recordings/a.mp4', s3Bucket: 'b' }];
    mockListRecordingObjectsForSpace.mockResolvedValueOnce(refs);
    // The space-row delete throws (a documented transient D1 failure). The
    // recording rows are already gone at this point, so the retraction and S3
    // cleanup must still run or they would leak / orphan forever.
    prisma.space.delete.mockRejectedValueOnce(new Error('D1 internal error'));

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    // The delete did not fully complete, so it is a retryable 500...
    expect(res.status).toBe(500);
    // ...but the retraction and S3 cleanup still ran, so a retry (which only
    // has to delete the now-orphaned space row) does not leak labels or orphan
    // the objects.
    expect(mockApplyShowRetractions).toHaveBeenCalledWith(
      'did:plc:host123',
      'sp1',
      early
    );
    expect(mockDeleteRecordingObjects).toHaveBeenCalledWith(refs);
    expect(mockLogger.warn).toHaveBeenCalledWith(
      'space.delete.row_delete_failed',
      expect.objectContaining({ spaceId: 'sp1' })
    );
  });

  it('skips the retraction apply when there is nothing to retract', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    // No topics to retract: collectShowRetractions returns null.
    mockCollectShowRetractions.mockResolvedValueOnce(null);

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    expect(mockCollectShowRetractions).toHaveBeenCalledWith('did:plc:host123', 'sp1');
    expect(mockApplyShowRetractions).not.toHaveBeenCalled();
  });

  it('ends the live show (stopping its egress) before deleting the space row', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: true }),
      isHost: true,
    });

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true });

    // The show is ended the way the "end" action ends it (src/lib/live.ts),
    // which stops any active recording's egress and turns audience
    // subscriptions off, before the row is removed (issue #709).
    expect(mockEndLiveShow).toHaveBeenCalledWith('sp1', {
      did: HOST.did,
      handle: HOST.handle,
    });
    expect(callIndex(mockEndLiveShow)).toBeLessThan(callIndex(prisma.space.delete));

    expect(prisma.space.delete).toHaveBeenCalledWith({
      where: { id: 'sp1' },
    });
  });

  it('500s and does not delete the space when ending the live show fails', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: true }),
      isHost: true,
    });
    // Ending the show stops the egress; failing here must not fall through
    // to deleting the row, or the egress is left running with nothing left
    // to show for it (the bug issue #709 fixes).
    mockEndLiveShow.mockRejectedValueOnce(new Error('LiveKit unavailable'));

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(500);
    expect(prisma.space.delete).not.toHaveBeenCalled();
  });

  it('still ends the show on retry when isLive already flipped false but an egress is still active (issue #709)', async () => {
    // A previous DELETE's endLiveShow got partway through (setSpaceLive(false)
    // already landed) before failing, so this retry sees isLive: false — but
    // the recording it left behind is still "starting", meaning its egress
    // never got stopped. The route must not treat "not live" as "nothing to
    // tear down".
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockFindActiveRecordingForSpace.mockResolvedValueOnce({
      id: 'rec1',
      spaceId: 'sp1',
      egressId: 'eg1',
      status: 'starting',
    });

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);

    expect(mockFindActiveRecordingForSpace).toHaveBeenCalledWith('sp1');
    expect(mockEndLiveShow).toHaveBeenCalledWith('sp1', {
      did: HOST.did,
      handle: HOST.handle,
    });
    expect(callIndex(mockEndLiveShow)).toBeLessThan(callIndex(prisma.space.delete));
  });

  it('does not end a show for an offline space whose past recording already finished', async () => {
    // A space can carry an "available" recording long after the show ended
    // — the gate must stay narrowed to "starting" (still-running egress),
    // or every such delete would run endLiveShow and wipe the Bluesky
    // live-status banner of a show the host has live elsewhere right now.
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockFindActiveRecordingForSpace.mockResolvedValueOnce({
      id: 'rec1',
      spaceId: 'sp1',
      egressId: 'eg1',
      status: 'available',
    });

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    expect(mockEndLiveShow).not.toHaveBeenCalled();
    expect(prisma.space.delete).toHaveBeenCalledWith({ where: { id: 'sp1' } });
  });

  it('best-effort deletes the show\'s recording objects after removing the space row (issue #681)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    const refs = [{ s3Key: 'recordings/a.mp4', s3Bucket: 'b' }];
    mockListRecordingObjectsForSpace.mockResolvedValueOnce(refs);

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    // Read before the row is gone, deleted only after: a failed row delete
    // (a documented transient D1 failure mode) must never leave an object
    // gone out from under a recording that's still listed as available.
    expect(mockListRecordingObjectsForSpace).toHaveBeenCalledWith('sp1');
    expect(mockDeleteRecordingObjects).toHaveBeenCalledWith(refs);
    expect(callIndex(mockListRecordingObjectsForSpace)).toBeLessThan(callIndex(prisma.space.delete));
    expect(callIndex(prisma.space.delete)).toBeLessThan(callIndex(mockDeleteRecordingObjects));
  });

  it('does not call deleteRecordingObjects when the show has no recordings', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    expect(mockDeleteRecordingObjects).not.toHaveBeenCalled();
  });

  it('still deletes the space when listing its recordings throws', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockListRecordingObjectsForSpace.mockRejectedValueOnce(new Error('D1 unavailable'));

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    expect(mockLogger.warn).toHaveBeenCalled();
    expect(prisma.space.delete).toHaveBeenCalledWith({ where: { id: 'sp1' } });
    expect(mockDeleteRecordingObjects).not.toHaveBeenCalled();
  });

  it('still responds ok when deleting the recording objects fails', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });
    mockListRecordingObjectsForSpace.mockResolvedValueOnce([
      { s3Key: 'recordings/a.mp4', s3Bucket: 'b' },
    ]);
    mockDeleteRecordingObjects.mockRejectedValueOnce(new Error('S3 unavailable'));

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    expect(mockLogger.warn).toHaveBeenCalled();
    expect(prisma.space.delete).toHaveBeenCalledWith({ where: { id: 'sp1' } });
  });

  it('never touches ShowAiring rows (issue #479 weekly-cap integrity: deleting a show must not lower a host\'s weekly usage)', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ isLive: false }),
      isHost: true,
    });

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    // ShowAiring (src/lib/weekly-show-limit.ts) has no relation to Space, on
    // purpose: counting ShowSession rows directly let a host delete an aired
    // show and recreate it to bypass the weekly cap, since ShowSession
    // cascade-deletes with its Space and this route never checked whether
    // the show had aired. Nothing here may remove a ShowAiring row.
    expect(prisma.showAiring.delete).not.toHaveBeenCalled();
    expect(prisma.showAiring.deleteMany).not.toHaveBeenCalled();
  });

  it('does not touch the calendar event when none was published', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({ calendarEventUri: null }),
      isHost: true,
    });

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    expect(mockUpdateCalendarEventStatus).not.toHaveBeenCalled();
    expect(prisma.space.delete).toHaveBeenCalledWith({
      where: { id: 'sp1' },
    });
  });

  it('cancels the calendar event for a scheduled show before deleting it', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    const scheduledAt = new Date('2026-02-01T18:00:00.000Z');
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({
        status: 'scheduled',
        scheduledAt,
        calendarEventUri: 'at://did:plc:host123/community.lexicon.calendar.event/sp1',
      }),
      isHost: true,
    });

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true });

    expect(mockUpdateCalendarEventStatus).toHaveBeenCalledWith({
      session: { did: HOST.did, handle: HOST.handle },
      rkey: 'sp1',
      title: 'My room',
      description: null,
      spaceUrl: 'https://rabble.invalid/show/sp1',
      startsAt: scheduledAt.toISOString(),
      status: 'community.lexicon.calendar.event#cancelled',
    });
    expect(callIndex(mockUpdateCalendarEventStatus)).toBeLessThan(
      callIndex(prisma.space.delete)
    );
    expect(prisma.space.delete).toHaveBeenCalledWith({
      where: { id: 'sp1' },
    });
  });

  it('still deletes the space when updateCalendarEventStatus fails', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(HOST);
    mockResolveSpaceForUser.mockResolvedValueOnce({
      space: makeSpace({
        status: 'scheduled',
        scheduledAt: new Date('2026-02-01T18:00:00.000Z'),
        calendarEventUri: 'at://did:plc:host123/community.lexicon.calendar.event/sp1',
      }),
      isHost: true,
    });
    mockUpdateCalendarEventStatus.mockResolvedValueOnce({ ok: false, error: 'PDS unavailable' });

    const { DELETE } = await import('@/app/api/spaces/[id]/route');
    const res = await DELETE(makeRequest('sp1'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true });
    expect(mockLogger.warn).toHaveBeenCalled();
    expect(prisma.space.delete).toHaveBeenCalledWith({
      where: { id: 'sp1' },
    });
  });
});
