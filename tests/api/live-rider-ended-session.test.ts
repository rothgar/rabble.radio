// tests/api/live-rider-ended-session.test.ts
//
// #776: a "start" that converges on a session it does not pay for (a "rider")
// must not leave the Space live once that session is gone. A rider flips
// `isLive` true, but if the session it rode on is then torn down (the payer's
// publish fails and rolls the session back), the rider is left with
// `isLive` true, no open session and no ShowAiring row behind it. The rider
// must clear `isLive` once it discovers, after its own publish, that the
// session it rode on is gone.
//
// Both riders are covered: the converger that lands on an already-claimed
// session (the `confirmed?.claimed` branch) and a creator that lost the
// single-winner mark and rode along on the winner's session.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const HOST = 'did:plc:host123';
const SPACE_ID = 'sp1';

const {
  mockGetCurrentUser,
  mockResolveSpaceForUser,
  mockSetSpaceLive,
  mockClearLiveIfNoOpenSession,
  mockPublishLiveStatus,
  mockToPublicSpace,
  mockSetAudienceSubscriptions,
  mockBroadcastRoomData,
  mockPushRemindersOnAir,
  mockPushHostFollowersOnAir,
  mockPushShowFollowersOnAir,
  mockFindActiveRecordingForSpace,
  mockCheckHostEligibility,
  mockCanUsePaidFeatures,
  mockGetOpenSession,
  mockGetLiveSession,
  mockStartShowSession,
  mockMarkSessionClaimed,
  mockClaimWeeklyShowSlot,
  mockReleaseWeeklyShowSlot,
} = vi.hoisted(() => ({
  mockGetCurrentUser: vi.fn(),
  mockResolveSpaceForUser: vi.fn(),
  mockSetSpaceLive: vi.fn(),
  mockClearLiveIfNoOpenSession: vi.fn(async () => true),
  mockPublishLiveStatus: vi.fn(),
  mockToPublicSpace: vi.fn(),
  mockSetAudienceSubscriptions: vi.fn(async () => 0),
  mockBroadcastRoomData: vi.fn(async () => true),
  mockPushRemindersOnAir: vi.fn(async () => ({ users: 0, delivered: 0 })),
  mockPushHostFollowersOnAir: vi.fn(async () => ({ users: 0, delivered: 0 })),
  mockPushShowFollowersOnAir: vi.fn(async () => ({ users: 0, delivered: 0 })),
  mockFindActiveRecordingForSpace: vi.fn(async () => null),
  mockCheckHostEligibility: vi.fn(),
  mockCanUsePaidFeatures: vi.fn(async () => true),
  mockGetOpenSession: vi.fn(),
  mockGetLiveSession: vi.fn(),
  mockStartShowSession: vi.fn(),
  mockMarkSessionClaimed: vi.fn(async () => true),
  mockClaimWeeklyShowSlot: vi.fn(),
  mockReleaseWeeklyShowSlot: vi.fn(async () => undefined),
}));

vi.mock('@/lib/metrics', () => ({
  startShowSession: mockStartShowSession,
  getOpenSession: mockGetOpenSession,
  getLiveSession: mockGetLiveSession,
  markSessionClaimed: mockMarkSessionClaimed,
  discardShowSession: vi.fn(async () => true),
  endShowSession: vi.fn(async () => undefined),
  setSessionLiveStatusDid: vi.fn(async () => undefined),
  recordJoin: vi.fn(async () => undefined),
  recordLeave: vi.fn(async () => undefined),
  recordStageChange: vi.fn(async () => undefined),
}));

vi.mock('@/lib/weekly-show-limit', () => ({
  claimWeeklyShowSlot: mockClaimWeeklyShowSlot,
  releaseWeeklyShowSlot: mockReleaseWeeklyShowSlot,
  claimCoHostWeeklySlot: vi.fn(async () => ({ charged: true, slotId: 'cs1' })),
  releaseCoHostWeeklySlot: vi.fn(async () => undefined),
  weeklyShowUsage: vi.fn(async () => ({ limit: null, used: 0, resetsAt: null })),
  weeklyShowLimitMessage: (usage: { limit: number | null; resetsAt: string | null }) =>
    `You've aired ${usage.limit} shows this week, the most your plan allows.`,
}));

vi.mock('@/lib/cohosts', () => ({
  mayHostAiring: vi.fn(async () => ({ allowed: true })),
  listAcceptedCoHosts: vi.fn(async () => []),
  isShowHost: vi.fn(async () => true),
  withCoHosts: vi.fn(async (space: unknown) => ({ ...(space as object), coHosts: [] })),
}));

vi.mock('@/lib/space-extras', () => ({
  withPlanBadges: (space: unknown) => Promise.resolve(space),
}));

vi.mock('@/lib/spaces', () => ({
  originFromRequest: (request: Request) => new URL(request.url).origin,
  defaultPublicOrigin: () => 'https://rabble.invalid',
  resolveSpaceForUser: mockResolveSpaceForUser,
  setSpaceLive: mockSetSpaceLive,
  clearLiveIfNoOpenSession: mockClearLiveIfNoOpenSession,
  toPublicSpace: mockToPublicSpace,
  getSpaceById: vi.fn(async () => makeSpace()),
}));

vi.mock('@/lib/session', () => ({
  getCurrentUser: mockGetCurrentUser,
}));

vi.mock('@/lib/atproto', () => ({
  publishLiveStatus: mockPublishLiveStatus,
  deleteLiveStatus: vi.fn(),
}));

vi.mock('@/lib/livekit', () => ({
  roomNameForSpace: (id: string) => `space-${id}`,
  startRecording: vi.fn(async () => null),
  stopRecording: vi.fn(async () => false),
  setAudienceSubscriptions: mockSetAudienceSubscriptions,
  broadcastRoomData: mockBroadcastRoomData,
  getRoomListenerIdentities: vi.fn(async () => [] as string[]),
  getRoomSpeakerIdentities: vi.fn(async () => [] as string[]),
  muteParticipant: vi.fn(async () => undefined),
}));

vi.mock('@/lib/recording', () => ({
  findActiveRecordingForSpace: mockFindActiveRecordingForSpace,
  createRecording: vi.fn(async () => undefined),
  buildRecordingKey: () => 'key',
}));

vi.mock('@/lib/push', () => ({
  pushRemindersOnAir: mockPushRemindersOnAir,
  pushHostFollowersOnAir: mockPushHostFollowersOnAir,
  pushShowFollowersOnAir: mockPushShowFollowersOnAir,
}));

vi.mock('@/lib/show-limits', () => ({
  showLimitsFor: vi.fn(async () => ({
    maxShowsPerWeek: null,
    maxShowMinutes: null,
    canRecord: false,
  })),
}));

vi.mock('@/lib/paid-features', () => ({
  canUsePaidFeatures: mockCanUsePaidFeatures,
  PAID_FEATURE_MESSAGES: {
    schedule: 'Scheduling a show is part of a paid plan.',
    audience: 'Choosing who can join is part of a paid plan.',
  },
  PLAN_REQUIRED: 'plan_required',
}));

vi.mock('@/lib/host-eligibility', () => ({
  checkHostEligibility: mockCheckHostEligibility,
  hostIneligibleMessage: (e: { followers: number; follows: number }) =>
    `Hosting needs 100 followers and 20 follows on Bluesky; you have ${e.followers} and ${e.follows}.`,
  MIN_FOLLOWERS: 100,
  MIN_FOLLOWS: 20,
}));

function makeSpace(id = SPACE_ID) {
  return {
    id,
    slug: id,
    title: `Show ${id}`,
    description: null,
    hostId: HOST,
    isLive: false,
    audience: 'public',
    tags: [],
    createdAt: new Date('2025-01-02T00:00:00Z'),
    updatedAt: new Date('2025-01-02T00:00:00Z'),
    host: {
      did: HOST,
      handle: 'alice.bsky.social',
      displayName: null,
      avatarUrl: null,
    },
  };
}

function makeRequest() {
  return new NextRequest(`http://localhost/api/spaces/${SPACE_ID}/live`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'start' }),
  });
}

// The open, claimed session the payer (W) opened. A rider converges on it.
const PAID_SESSION = {
  id: 'sess-payer',
  spaceId: SPACE_ID,
  hostDid: HOST,
  startedAt: new Date('2025-01-02T00:00:00Z'),
  endedAt: null,
  claimed: true,
  tags: [] as string[],
};

beforeEach(() => {
  vi.clearAllMocks();
  mockGetCurrentUser.mockResolvedValue({ did: HOST, handle: 'alice.bsky.social' });
  mockResolveSpaceForUser.mockResolvedValue({ space: makeSpace(), isHost: true });
  mockToPublicSpace.mockImplementation((space: unknown) => space);
  mockSetSpaceLive.mockImplementation(async (_id: string, isLive: boolean) => ({
    ...makeSpace(SPACE_ID),
    isLive,
  }));
  mockCheckHostEligibility.mockResolvedValue({ eligible: true, followers: 500, follows: 500 });
  mockCanUsePaidFeatures.mockResolvedValue(true);
  // The rider's own publish succeeds; the failure is the payer's, not this one.
  mockPublishLiveStatus.mockResolvedValue({
    ok: true,
    uri: 'at://did:plc:host123/app.bsky.actor.status/self',
    record: { status: 'live' },
  });
  mockFindActiveRecordingForSpace.mockResolvedValue(null);
  // The rider's own slot claim (if any) succeeds; the interesting behaviour is
  // in what happens to isLive once the session it rode on is gone.
  mockClaimWeeklyShowSlot.mockResolvedValue({ claimed: true, id: 'air-1' });
  mockReleaseWeeklyShowSlot.mockResolvedValue(undefined);
});

describe('POST /api/spaces/[id]/live, a rider whose session is torn down (#776)', () => {
  it('clears isLive when a converging rider finds its session gone after its publish', async () => {
    // The rider read the Space before the payer's isLive write, so the
    // already-live fast path does not answer; its open-session hint sees the
    // payer's claimed session, so it converges on it without claiming a slot.
    mockGetOpenSession.mockResolvedValue(PAID_SESSION);
    mockStartShowSession.mockResolvedValue({ session: PAID_SESSION, created: false });
    // By the time the rider re-checks after its own publish, the payer's
    // failed publish has torn the session down: no live session remains.
    mockGetLiveSession.mockResolvedValue(null);

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest(), { params: Promise.resolve({ id: SPACE_ID }) });

    // The start itself reports success (its own publish succeeded)...
    expect(res.status).toBe(200);
    // ...and it did flip isLive true on the way through...
    expect(mockSetSpaceLive).toHaveBeenCalledWith(SPACE_ID, true);
    // ...but because the session it rode on is gone, it must clear isLive
    // rather than leave the Space "live" with no open session and no
    // ShowAiring row behind it — via the conditional clear, not an
    // unconditional setSpaceLive(false).
    expect(mockClearLiveIfNoOpenSession).toHaveBeenCalledWith(SPACE_ID);
  });

  it('clears isLive when a creator that lost the mark finds the winner session gone', async () => {
    // A creator that won the session-creation race but LOST the single-winner
    // claim mark rides along on the winner's session. The winner's publish
    // then fails and tears the session down, so this creator's isLive=true
    // must be cleared too.
    //
    // The creator saw an open session in its early hint (so it did not claim
    // upfront) but by the time it opened its own session that one was gone, so
    // it created a fresh one and then lost the claim mark to the winner.
    mockGetOpenSession
      .mockResolvedValueOnce(PAID_SESSION) // early hint: an open session exists
      .mockResolvedValue(PAID_SESSION); // re-read after the lost mark: still open+claimed
    mockStartShowSession.mockResolvedValue({ session: PAID_SESSION, created: true });
    mockClaimWeeklyShowSlot.mockResolvedValue({ claimed: true, id: 'air-creator' });
    // The creator LOST the single-winner mark to the racing winner.
    mockMarkSessionClaimed.mockResolvedValue(false);
    // By the time this creator re-checks after its publish, the winner's
    // failed publish has torn the session down.
    mockGetLiveSession.mockResolvedValue(null);

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest(), { params: Promise.resolve({ id: SPACE_ID }) });

    expect(res.status).toBe(200);
    expect(mockSetSpaceLive).toHaveBeenCalledWith(SPACE_ID, true);
    // The creator rode along on the winner's charge, so it released its own
    // slot...
    expect(mockReleaseWeeklyShowSlot).toHaveBeenCalledWith('air-creator');
    // ...and once the winner's session is gone it must clear isLive rather
    // than leave the Space live with no session and no ShowAiring row.
    expect(mockClearLiveIfNoOpenSession).toHaveBeenCalledWith(SPACE_ID);
  });

  it('does not clear isLive when a different session is live after the rider publishes', async () => {
    // A racing "start" opened and is airing its OWN fresh session while this
    // rider was still publishing. The rider's own publish succeeds, but its
    // re-check now sees someone else's live session, not its own and not
    // nothing: the Space is still legitimately live, just not for this
    // request's session. The rider must not clear isLive out from under it.
    const OTHER_SESSION = { ...PAID_SESSION, id: 'sess-other' };
    mockGetOpenSession.mockResolvedValue(PAID_SESSION);
    mockStartShowSession.mockResolvedValue({ session: PAID_SESSION, created: false });
    mockGetLiveSession.mockResolvedValue(OTHER_SESSION);

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest(), { params: Promise.resolve({ id: SPACE_ID }) });

    expect(res.status).toBe(200);
    expect(mockSetSpaceLive).toHaveBeenCalledWith(SPACE_ID, true);
    // The only isLive write is this rider's own "true": a different session
    // being live must not trigger the rider's #776 clear.
    expect(mockSetSpaceLive).not.toHaveBeenCalledWith(SPACE_ID, false);
    expect(mockClearLiveIfNoOpenSession).not.toHaveBeenCalled();
  });

  it('clears via the conditional path when a host End is in flight (isLive already false)', async () => {
    // A host's own End is in progress: it has already flipped isLive false
    // (so getLiveSession reads null) but has not yet closed its session, so
    // the session is still open. A rider's re-check landing in that window
    // must go through the conditional clear — which is a no-op while isLive
    // is already false, so it does NOT bump liveGeneration and cancel the
    // End's own generation-guarded close (which would leave the paid session
    // open off air for a later start to reuse without a slot claim).
    //
    // getLiveSession is null (isLive is already false) while getOpenSession
    // still sees the open session: the End-in-flight window.
    mockGetOpenSession.mockResolvedValue(PAID_SESSION);
    mockStartShowSession.mockResolvedValue({ session: PAID_SESSION, created: false });
    mockGetLiveSession.mockResolvedValue(null);

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest(), { params: Promise.resolve({ id: SPACE_ID }) });

    expect(res.status).toBe(200);
    // The rider went live on the way through...
    expect(mockSetSpaceLive).toHaveBeenCalledWith(SPACE_ID, true);
    // ...and its clear goes through the conditional path, never the
    // unconditional setSpaceLive(false) that would bump the generation and
    // cancel the in-flight End's close.
    expect(mockClearLiveIfNoOpenSession).toHaveBeenCalledWith(SPACE_ID);
    expect(mockSetSpaceLive).not.toHaveBeenCalledWith(SPACE_ID, false);
  });
});
