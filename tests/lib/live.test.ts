// tests/lib/live.test.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockSetSpaceLive,
  mockEndShowSession,
  mockGetOpenSession,
  mockDeleteLiveStatus,
  mockSetAudienceSubscriptions,
  mockBroadcastRoomData,
  mockStopRecording,
  mockFindActiveRecordingForSpace,
  mockCompleteRecording,
  mockFailRecording,
  mockSpaceFindMany,
  mockSpaceFindUnique,
  mockShowLimitsFor,
  mockClearStageForSpace,
  mockRecordPlanLimitEvent,
} = vi.hoisted(() => ({
  mockSetSpaceLive: vi.fn(),
  mockEndShowSession: vi.fn(async () => undefined),
  mockGetOpenSession: vi.fn(async (): Promise<{ startedAt: Date; claimed?: boolean } | null> => null),
  mockDeleteLiveStatus: vi.fn(),
  mockSetAudienceSubscriptions: vi.fn(async () => 0),
  mockBroadcastRoomData: vi.fn(async () => true),
  mockStopRecording: vi.fn(async () => true),
  mockFindActiveRecordingForSpace: vi.fn(),
  mockCompleteRecording: vi.fn(async () => true),
  mockFailRecording: vi.fn(async () => undefined),
  mockSpaceFindMany: vi.fn(async (): Promise<{ id: string; hostId: string }[]> => []),
  mockSpaceFindUnique: vi.fn(async (): Promise<{ isLive: boolean } | null> => ({ isLive: true })),
  mockShowLimitsFor: vi.fn(
    async (): Promise<{ maxListeners: number | null; maxShowMinutes: number | null; plan: string }> => ({
      maxListeners: 100,
      maxShowMinutes: 75,
      plan: 'free',
    })
  ),
  mockClearStageForSpace: vi.fn(async () => undefined),
  mockRecordPlanLimitEvent: vi.fn(async () => undefined),
}));

vi.mock('@/lib/db', () => ({
  prisma: { space: { findMany: mockSpaceFindMany, findUnique: mockSpaceFindUnique } },
}));
vi.mock('@/lib/spaces', () => ({ setSpaceLive: mockSetSpaceLive }));
vi.mock('@/lib/stage', () => ({ clearStageForSpace: mockClearStageForSpace }));
vi.mock('@/lib/metrics', () => ({ endShowSession: mockEndShowSession, getOpenSession: mockGetOpenSession }));
vi.mock('@/lib/atproto', () => ({ deleteLiveStatus: mockDeleteLiveStatus }));
vi.mock('@/lib/show-limits', () => ({ showLimitsFor: mockShowLimitsFor }));
vi.mock('@/lib/plan-limit-events', () => ({ recordPlanLimitEvent: mockRecordPlanLimitEvent }));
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

import { endLiveShow, endOverlongShows } from '@/lib/live';

beforeEach(() => {
  vi.clearAllMocks();
  mockSetSpaceLive.mockResolvedValue({ id: 'sp1', isLive: false, liveGeneration: 3 });
  mockDeleteLiveStatus.mockResolvedValue({ ok: true });
  mockFindActiveRecordingForSpace.mockResolvedValue(null);
  mockShowLimitsFor.mockResolvedValue({ maxListeners: 100, maxShowMinutes: 75, plan: 'free' });
});

describe('endLiveShow', () => {
  it('flips isLive off, ends the session, deletes the status record and closes the audience', async () => {
    // No opts: the default, unconditional close every caller but the host's
    // own direct "end" uses (issue #557 security follow-up) -- the cron
    // sweep, admin kick/ban and the LiveKit webhook all call it this way.
    const out = await endLiveShow('sp1', { did: 'did:plc:host' });
    expect(mockSetSpaceLive).toHaveBeenCalledWith('sp1', false);
    expect(mockEndShowSession).toHaveBeenCalledWith({
      spaceId: 'sp1',
      expectedGeneration: undefined,
    });
    // Stage seats and pending invites are keyed by spaceId, not by show: the
    // next show on this station must not start with the last one's seats
    // already taken against the plan cap (issue #549).
    expect(mockClearStageForSpace).toHaveBeenCalledWith('sp1');
    expect(mockDeleteLiveStatus).toHaveBeenCalledWith({ session: { did: 'did:plc:host' } });
    expect(mockSetAudienceSubscriptions).toHaveBeenCalledWith('space-sp1', false);
    expect(mockBroadcastRoomData).toHaveBeenCalledWith('space-sp1', {
      type: 'on_air_changed',
      spaceId: 'sp1',
      onAir: false,
      endsAt: null,
      maxShowMinutes: null,
    });
    expect(out.atproto).toEqual({ ok: true });
    expect(out.space).toEqual({ id: 'sp1', isLive: false, liveGeneration: 3 });
  });

  it('stops an active recording without finalizing it (finalization is deferred to the egress_ended webhook, issue #1041)', async () => {
    mockFindActiveRecordingForSpace.mockResolvedValueOnce({ egressId: 'eg1' });
    await endLiveShow('sp1', { did: 'did:plc:host' });
    expect(mockStopRecording).toHaveBeenCalledWith('eg1');
    // The egress worker uploads the file to R2 only after it finishes, which
    // is after stopEgress returns, so the recording is finalized by the
    // egress_ended webhook rather than here (issue #1041).
    expect(mockCompleteRecording).not.toHaveBeenCalled();
    expect(mockFailRecording).not.toHaveBeenCalled();
  });

  it('leaves the recording starting when the egress stop fails (issue #721)', async () => {
    mockFindActiveRecordingForSpace.mockResolvedValueOnce({ egressId: 'eg1' });
    mockStopRecording.mockResolvedValueOnce(false);
    await endLiveShow('sp1', { did: 'did:plc:host' });
    // The egress may still be running: neither completeRecording nor
    // failRecording may run, so the row stays `starting` and both delete
    // routes keep refusing to delete around it.
    expect(mockCompleteRecording).not.toHaveBeenCalled();
    expect(mockFailRecording).not.toHaveBeenCalled();
  });

  it('swallows a recording lookup failure', async () => {
    mockFindActiveRecordingForSpace.mockRejectedValueOnce(new Error('egress down'));
    await expect(endLiveShow('sp1', { did: 'did:plc:host' })).resolves.toBeDefined();
  });

  it('broadcasts the reason when given one, omits it for a plain manual end', async () => {
    await endLiveShow('sp1', { did: 'did:plc:host' }, 'duration_limit');
    expect(mockBroadcastRoomData).toHaveBeenCalledWith('space-sp1', {
      type: 'on_air_changed',
      spaceId: 'sp1',
      onAir: false,
      endsAt: null,
      maxShowMinutes: null,
      reason: 'duration_limit',
    });
  });

  it('records a show_length plan-limit event (issue #727) only for a duration_limit end', async () => {
    await endLiveShow('sp1', { did: 'did:plc:host' }, 'duration_limit');
    expect(mockRecordPlanLimitEvent).toHaveBeenCalledWith({
      kind: 'show_length',
      subjectDid: 'did:plc:host',
      plan: 'free',
      spaceId: 'sp1',
    });

    mockRecordPlanLimitEvent.mockClear();
    await endLiveShow('sp1', { did: 'did:plc:host' });
    expect(mockRecordPlanLimitEvent).not.toHaveBeenCalled();
  });

  it('never double-records show_length for a second duration_limit end of the same already-ended show (review, issue #727)', async () => {
    // A retry of the host's own "end" past the first success, or the sweep
    // landing within the same tick, reaches this with no isLive check of
    // its own -- only the wasLive read before setSpaceLive flips it tells
    // the two calls apart.
    mockSpaceFindUnique.mockResolvedValueOnce({ isLive: true });
    await endLiveShow('sp1', { did: 'did:plc:host' }, 'duration_limit');
    expect(mockRecordPlanLimitEvent).toHaveBeenCalledTimes(1);

    mockRecordPlanLimitEvent.mockClear();
    mockSpaceFindUnique.mockResolvedValueOnce({ isLive: false });
    await endLiveShow('sp1', { did: 'did:plc:host' }, 'duration_limit');
    expect(mockRecordPlanLimitEvent).not.toHaveBeenCalled();
  });

  it('guards its close against a concurrent start only when told this is the host\'s own direct end (issue #557 security follow-up)', async () => {
    await endLiveShow('sp1', { did: 'did:plc:host' }, undefined, { hostInitiated: true });
    expect(mockEndShowSession).toHaveBeenCalledWith({
      spaceId: 'sp1',
      expectedGeneration: 3,
    });
  });
});

describe('endOverlongShows (issue #476)', () => {
  it('ends a live show whose open session has run past the host effective limit', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([{ id: 'sp1', hostId: 'did:plc:host' }]);
    mockGetOpenSession.mockResolvedValueOnce({ startedAt: new Date('2026-12-04T12:00:00Z'), claimed: true });
    const now = new Date('2026-12-04T13:16:00Z'); // 76 minutes in, past the 75-minute default
    const ended = await endOverlongShows(now);
    expect(ended).toBe(1);
    expect(mockSetSpaceLive).toHaveBeenCalledWith('sp1', false);
    expect(mockBroadcastRoomData).toHaveBeenCalledWith('space-sp1', {
      type: 'on_air_changed',
      spaceId: 'sp1',
      onAir: false,
      endsAt: null,
      maxShowMinutes: null,
      reason: 'duration_limit',
    });
  });

  it('leaves a show alone while still inside its limit', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([{ id: 'sp1', hostId: 'did:plc:host' }]);
    mockGetOpenSession.mockResolvedValueOnce({ startedAt: new Date('2026-12-04T12:00:00Z'), claimed: true });
    const now = new Date('2026-12-04T13:00:00Z'); // 60 minutes in, still under 75
    const ended = await endOverlongShows(now);
    expect(ended).toBe(0);
    expect(mockSetSpaceLive).not.toHaveBeenCalled();
  });

  // #603: a session whose weekly slot was claimed must never be swept as an
  // orphan, however soon after it opened this sweep runs -- the route now
  // guarantees `isLive` is only ever set once the session is `claimed`, so
  // this is the only shape a genuinely airing show can be in by the time
  // the sweep sees it.
  it('never ends a show whose weekly slot was claimed, even moments after it started (issue #603)', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([{ id: 'sp1', hostId: 'did:plc:host' }]);
    const now = new Date('2026-12-04T12:00:01Z');
    mockGetOpenSession.mockResolvedValueOnce({ startedAt: now, claimed: true });
    const ended = await endOverlongShows(now);
    expect(ended).toBe(0);
    expect(mockSetSpaceLive).not.toHaveBeenCalled();
    expect(mockEndShowSession).not.toHaveBeenCalled();
  });

  it('never ends an unlimited host (a platform admin) whose session is still properly open', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([{ id: 'sp1', hostId: 'did:plc:admin' }]);
    mockGetOpenSession.mockResolvedValueOnce({ startedAt: new Date('2026-12-04T12:00:00Z'), claimed: true });
    mockShowLimitsFor.mockResolvedValueOnce({ maxListeners: null, maxShowMinutes: null, plan: 'admin' });
    const ended = await endOverlongShows(new Date('2026-12-04T23:59:00Z'));
    expect(ended).toBe(0);
    expect(mockSetSpaceLive).not.toHaveBeenCalled();
  });

  // The #541 follow-up audit: `isLive=true` with no open session is not a
  // legitimate show in progress for anyone -- it is the orphan a #541-class
  // race leaves behind. This sweep is the backstop that cleans it up,
  // independent of plan: even an unlimited host's Space gets ended, not
  // skipped.
  it('ends a live Space outright when no session is open, even for an unlimited host', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([{ id: 'sp1', hostId: 'did:plc:admin' }]);
    mockGetOpenSession.mockResolvedValueOnce(null);
    // showLimitsFor is never reached on this path -- there's no session to
    // measure a duration against, so queuing a value for it here would only
    // leak into whichever test runs next (clearAllMocks doesn't drain a
    // queued mockResolvedValueOnce).
    const ended = await endOverlongShows(new Date('2026-12-04T23:59:00Z'));
    expect(ended).toBe(1);
    expect(mockSetSpaceLive).toHaveBeenCalledWith('sp1', false);
    expect(mockEndShowSession).toHaveBeenCalledWith({ spaceId: 'sp1', expectedGeneration: undefined });
    expect(mockBroadcastRoomData).toHaveBeenCalledWith('space-sp1', {
      type: 'on_air_changed',
      spaceId: 'sp1',
      onAir: false,
      endsAt: null,
      maxShowMinutes: null,
    });
    expect(mockShowLimitsFor).not.toHaveBeenCalled();
  });

  // The other way to reach the same "not a real show" state (issue #588): a
  // failed claim rollback (#555) can leave an open session that is never
  // `claimed` under a Space that is already `isLive=true`, not just under
  // one with no session at all. Its `startedAt` is not a show's to measure
  // a duration cap against, so this discards it the same way, rather than
  // waiting out a cap measured from a row that never aired.
  it('discards an unclaimed open session under a live Space instead of measuring its duration cap', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([{ id: 'sp1', hostId: 'did:plc:admin' }]);
    mockGetOpenSession.mockResolvedValueOnce({
      startedAt: new Date('2026-12-01T00:00:00Z'), // long enough ago it would otherwise trip the cap
      claimed: false,
    });
    const ended = await endOverlongShows(new Date('2026-12-04T23:59:00Z'));
    expect(ended).toBe(1);
    expect(mockSetSpaceLive).toHaveBeenCalledWith('sp1', false);
    expect(mockEndShowSession).toHaveBeenCalledWith({ spaceId: 'sp1', expectedGeneration: undefined });
    expect(mockShowLimitsFor).not.toHaveBeenCalled();
  });

  it('does not let one failing space stop the sweep over the rest', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([
      { id: 'sp1', hostId: 'did:plc:host1' },
      { id: 'sp2', hostId: 'did:plc:host2' },
    ]);
    mockGetOpenSession
      .mockResolvedValueOnce({ startedAt: new Date('2026-12-04T12:00:00Z') })
      .mockResolvedValueOnce({ startedAt: new Date('2026-12-04T12:00:00Z') });
    mockSetSpaceLive.mockRejectedValueOnce(new Error('db down')).mockResolvedValueOnce({ id: 'sp2', isLive: false });
    const ended = await endOverlongShows(new Date('2026-12-04T13:30:00Z'));
    expect(ended).toBe(1);
    expect(mockSetSpaceLive).toHaveBeenCalledTimes(2);
  });
});
