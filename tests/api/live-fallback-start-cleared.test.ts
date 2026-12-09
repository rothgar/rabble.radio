// tests/api/live-fallback-start-cleared.test.ts
//
// #820: a "start" that reused a session which then closed re-opens a FRESH
// session AFTER it has already written isLive=true (the fallback
// `startShowSession` at the bottom of the start handler runs after
// `setSpaceLive(true)`). If anything flips `isLive` false in that window —
// a host's End, or a rider's clearLiveIfNoOpenSession — the freshly opened,
// paid session is left open under isLive=false. That is invisible to every
// sweep (all gated on isLive: true) and its whole wall-clock age accrues to
// hostedSeconds.
//
// The fix re-checks isLive right after the fallback startShowSession: if the
// flag was cleared under us, it discards the session it just opened and
// releases the slot it claimed, rather than leaving a paid session open off
// air. This drives the REAL route handler and interleaves (a) a host's End
// and (b) a rider's clear between the isLive=true write and the fallback
// startShowSession, asserting that no open session is left under isLive=false.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const HOST = 'did:plc:host123';
const SPACE_ID = 'sp1';

const {
  mockGetCurrentUser,
  mockResolveSpaceForUser,
  mockSetSpaceLive,
  mockToPublicSpace,
  mockPublishLiveStatus,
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
  mockDiscardShowSession,
  mockClaimWeeklyShowSlot,
  mockReleaseWeeklyShowSlot,
} = vi.hoisted(() => ({
  mockGetCurrentUser: vi.fn(),
  mockResolveSpaceForUser: vi.fn(),
  mockSetSpaceLive: vi.fn(),
  mockToPublicSpace: vi.fn(),
  mockPublishLiveStatus: vi.fn(),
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
  mockDiscardShowSession: vi.fn(async () => true),
  mockClaimWeeklyShowSlot: vi.fn(),
  mockReleaseWeeklyShowSlot: vi.fn(async () => undefined),
}));

vi.mock('@/lib/metrics', () => ({
  startShowSession: mockStartShowSession,
  getOpenSession: mockGetOpenSession,
  getLiveSession: mockGetLiveSession,
  discardShowSession: mockDiscardShowSession,
  markSessionClaimed: vi.fn(async () => true),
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
  weeklyShowLimitMessage: (u: { limit: number | null; resetsAt: string | null }) =>
    `You've aired ${u.limit} shows this week, the most your plan allows.`,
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
  clearLiveIfNoOpenSession: vi.fn(async () => true),
  toPublicSpace: mockToPublicSpace,
  getSpaceById: vi.fn(async () => makeSpace()),
}));

vi.mock('@/lib/session', () => ({
  getCurrentUser: mockGetCurrentUser,
}));

vi.mock('@/lib/atproto', () => ({
  publishLiveStatus: mockPublishLiveStatus,
  deleteLiveStatus: vi.fn(async () => ({ ok: true })),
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
    // isLive false in the snapshot so the "already on air" fast path is not
    // taken and the full start flow (including the fallback) is exercised.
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

// The session that was on air when this start began. The start reuses it
// (created: false); by the time the fallback re-opens a session it has been
// closed by the interleaved End / rider clear.
const S1 = { id: 'sess-1', spaceId: SPACE_ID, hostDid: HOST, startedAt: new Date('2025-01-02T00:00:00Z'), endedAt: null, claimed: true, tags: [] as string[] };
// The fresh session the fallback startShowSession opens after S1 is gone.
const S2 = { id: 'sess-2', spaceId: SPACE_ID, hostDid: HOST, startedAt: new Date('2025-01-02T00:00:01Z'), endedAt: null, claimed: true, tags: [] as string[] };

beforeEach(() => {
  vi.clearAllMocks();
  mockGetCurrentUser.mockResolvedValue({ did: HOST, handle: 'alice.bsky.social' });
  mockResolveSpaceForUser.mockResolvedValue({ space: makeSpace(), isHost: true });
  mockToPublicSpace.mockImplementation((space: unknown) => space);
  mockSetSpaceLive.mockImplementation(async (_id: string, isLive: boolean) => ({ ...makeSpace(), isLive }));
  mockCheckHostEligibility.mockResolvedValue({ eligible: true, followers: 500, follows: 500 });
  mockCanUsePaidFeatures.mockResolvedValue(true);
  mockPublishLiveStatus.mockResolvedValue({
    ok: true,
    uri: 'at://did:plc:host123/app.bsky.actor.status/self',
    record: { status: 'live' },
  });
  mockFindActiveRecordingForSpace.mockResolvedValue(null);
  mockClaimWeeklyShowSlot.mockResolvedValue({ claimed: true, id: 'air-fallback' });
  mockReleaseWeeklyShowSlot.mockResolvedValue(undefined);
  // The fallback opens a fresh, claimed session.
  mockStartShowSession
    .mockResolvedValueOnce({ session: S1, created: false }) // the reused (then-closed) session
    .mockResolvedValue({ session: S2, created: true }); // the fallback re-open
});

describe('POST /api/spaces/[id]/live — fallback start after isLive is cleared (#820)', () => {
  it('discards the freshly opened session and releases the slot when a host End clears isLive', async () => {
    // The start reuses S1 (created: false). Between its setSpaceLive(true) and
    // the fallback startShowSession, a host End runs: it closes S1 and flips
    // isLive false. Model that by the re-confirm getOpenSession finding nothing
    // (S1 closed) and the isLive re-check (getLiveSession) finding no live
    // session.
    mockGetOpenSession
      .mockResolvedValueOnce(S1) // upfront hint: S1 is open
      .mockResolvedValueOnce(null); // re-confirm: the End has closed S1
    mockGetLiveSession.mockResolvedValue(null); // isLive cleared under us

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest(), { params: Promise.resolve({ id: SPACE_ID }) });

    // The start fails rather than leaving a paid session open off air.
    expect(res.status).toBe(409);
    // The freshly opened session is discarded so no session is left open under
    // isLive=false (which would accrue hostedSeconds off air).
    expect(mockDiscardShowSession).toHaveBeenCalledWith(S2.id);
    // The slot this request claimed for the fresh session is released.
    expect(mockReleaseWeeklyShowSlot).toHaveBeenCalledWith('air-fallback');
  });

  it('discards the freshly opened session and releases the slot when a rider clear clears isLive', async () => {
    // Same observable state as the End case, but produced by a rider's
    // clearLiveIfNoOpenSession: S1 is already gone (no open session) and the
    // rider's conditional clear flips isLive false. The route cannot tell the
    // two causes apart — it only sees isLive cleared under it — so it must
    // clean up identically.
    mockGetOpenSession
      .mockResolvedValueOnce(S1) // upfront hint: S1 is open
      .mockResolvedValueOnce(null); // re-confirm: no open session left
    mockGetLiveSession.mockResolvedValue(null); // isLive cleared by the rider

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest(), { params: Promise.resolve({ id: SPACE_ID }) });

    expect(res.status).toBe(409);
    expect(mockDiscardShowSession).toHaveBeenCalledWith(S2.id);
    expect(mockReleaseWeeklyShowSlot).toHaveBeenCalledWith('air-fallback');
  });

  it('does not discard the session when isLive was NOT cleared (a racing start left it live)', async () => {
    // Control case: the fallback opens S2 and isLive is still true (e.g. a
    // racing start is airing). The re-check must NOT discard the session; the
    // start proceeds to publish.
    mockGetOpenSession
      .mockResolvedValueOnce(S1)
      .mockResolvedValueOnce(null);
    // isLive is still true after the fallback: getLiveSession returns the
    // (now open) session, so the #820 re-check passes and the start proceeds.
    mockGetLiveSession.mockResolvedValue(S2);
    // The publish then fails, which is where this control path is expected to
    // stop (proving we did NOT take the #820 discard path).
    mockPublishLiveStatus.mockResolvedValueOnce({ ok: false, error: 'PDS unavailable' });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest(), { params: Promise.resolve({ id: SPACE_ID }) });

    // We did NOT take the #820 discard path: the session was not discarded,
    // and the failure is the publish failure (502), not the 409 conflict.
    expect(mockDiscardShowSession).not.toHaveBeenCalled();
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe('atproto_failed');
  });
});
