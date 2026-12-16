// tests/api/live-end-start-session-race.test.ts
//
// Reproduction for issue #557: an "end" that is still working through
// endShowSession (one query per participant still in the room) can be overtaken
// by a "start" that reuses the still-open session. The start re-checks the
// session once, sees it open, and writes isLive=true; the in-flight end then
// closes that session. The Space is left isLive=true with no open ShowSession.
//
// This drives the REAL route handler for both "end" and "start" (so the real
// endLiveShow orchestration in src/lib/live.ts runs) against a faithful model
// of the persisted state: one { isLive, session, generation } triple that the
// mocked setSpaceLive / getOpenSession / startShowSession / endShowSession all
// read and write. `generation` mirrors the real `liveGeneration` column
// (src/lib/spaces.ts#setSpaceLive): setSpaceLive bumps it on every flip, and
// endShowSession's mock only closes the session when the generation it was
// given (src/lib/live.ts's `expectedGeneration`) still matches when its slow
// teardown finishes -- the same conditional-UPDATE contract the real
// endShowSession enforces with one `$executeRaw` (tests/lib/metrics.test.ts
// covers that implementation directly). The end's endShowSession is held open
// on a gate so the test can interleave a start between "end cleared isLive"
// and "end closed the session" -- exactly the window the bug lives in.
//
// See also tests/api/live-end-start-race.test.ts (issue #541): a sibling race
// on the same code, closed by a different fix; its expectNoOrphan() notes
// where the two meet.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const {
  mockGetCurrentUser,
  mockResolveSpaceForUser,
  mockSetSpaceLive,
  mockToPublicSpace,
  mockPublishLiveStatus,
  mockDeleteLiveStatus,
  mockSetAudienceSubscriptions,
  mockBroadcastRoomData,
  mockPushRemindersOnAir,
  mockPushHostFollowersOnAir,
  mockPushShowFollowersOnAir,
  mockStartRecording,
  mockFindActiveRecordingForSpace,
  mockCheckHostEligibility,
  mockCanUsePaidFeatures,
  mockGetOpenSession,
  mockStartShowSession,
  mockEndShowSession,
  mockWeeklyShowUsage,
  mockClaimWeeklyShowSlot,
  mockGetRoomListenerIdentities,
  mockGetRoomSpeakerIdentities,
  mockSpaceFindMany,
} = vi.hoisted(() => ({
  mockGetCurrentUser: vi.fn(),
  mockResolveSpaceForUser: vi.fn(),
  mockSetSpaceLive: vi.fn(),
  mockToPublicSpace: vi.fn(),
  mockPublishLiveStatus: vi.fn(),
  mockDeleteLiveStatus: vi.fn(),
  mockSetAudienceSubscriptions: vi.fn(async () => 0),
  mockBroadcastRoomData: vi.fn(async () => true),
  mockPushRemindersOnAir: vi.fn(async () => ({ users: 0, delivered: 0 })),
  mockPushHostFollowersOnAir: vi.fn(async () => ({ users: 0, delivered: 0 })),
  mockPushShowFollowersOnAir: vi.fn(async () => ({ users: 0, delivered: 0 })),
  mockStartRecording: vi.fn(async () => null),
  mockFindActiveRecordingForSpace: vi.fn(async () => null),
  mockCheckHostEligibility: vi.fn(),
  mockCanUsePaidFeatures: vi.fn(async () => true),
  mockGetOpenSession: vi.fn(),
  mockStartShowSession: vi.fn(),
  mockEndShowSession: vi.fn(),
  mockWeeklyShowUsage: vi.fn(),
  mockClaimWeeklyShowSlot: vi.fn(),
  mockGetRoomListenerIdentities: vi.fn(async () => [] as string[]),
  mockGetRoomSpeakerIdentities: vi.fn(async () => [] as string[]),
  mockSpaceFindMany: vi.fn(),
}));

// Only `endOverlongShows` (src/lib/live.ts) reaches `prisma` directly, to
// find every currently-live Space; everything else here goes through the
// mocked @/lib/metrics and @/lib/spaces leaves below.
vi.mock('@/lib/db', () => ({
  prisma: {
    space: {
      findMany: mockSpaceFindMany,
      // endLiveShow's wasLive read (issue #727): reflects live state at
      // call time, the same way the @/lib/metrics mock's getLiveSession
      // does below.
      findUnique: vi.fn(async () => ({ isLive: state.isLive })),
    },
    // endLiveShow's stage cleanup (issue #549): clearStageForSpace's
    // `DELETE ... RETURNING` finds nothing to revoke in this fixture.
    $queryRaw: vi.fn(async () => []),
    stageInvite: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    // isAcceptedCoHost / isShowHost (issue #682): no co-hosts in this fixture.
    showHost: { findUnique: vi.fn(async () => null) },
  },
}));
// The go-live route re-arms the in-app due-poll (issue #972); no-op these so
// the fake prisma above is never touched by the reset.
vi.mock('@/lib/host-follows', () => ({
  resetHostFollowNotifications: vi.fn(async () => undefined),
}));
vi.mock('@/lib/show-follows', () => ({
  resetShowFollowNotifications: vi.fn(async () => undefined),
}));
vi.mock('@/lib/show-limits', () => ({
  showLimitsFor: vi.fn(async () => ({ maxListeners: 100, maxShowMinutes: 75, canRecord: false })),
}));
vi.mock('@/lib/weekly-show-limit', () => ({
  weeklyShowUsage: mockWeeklyShowUsage,
  claimWeeklyShowSlot: mockClaimWeeklyShowSlot,
  weeklyShowLimitMessage: (u: { limit: number | null; resetsAt: string | null }) =>
    `You've aired ${u.limit} shows this week, the most your plan allows.`,
}));
vi.mock('@/lib/metrics', () => ({
  startShowSession: mockStartShowSession,
  endShowSession: mockEndShowSession,
  getOpenSession: mockGetOpenSession,
  // getLiveSession joins on isLive (issue #576): read it straight off the
  // shared `state` model below rather than off whatever getOpenSession was
  // last told to return, so it reflects the same single source of truth.
  getLiveSession: vi.fn(async () => (state.isLive ? state.session : null)),
  discardShowSession: vi.fn(async () => undefined),
  markSessionClaimed: vi.fn(async () => undefined),
  recordJoin: vi.fn(async () => undefined),
  recordLeave: vi.fn(async () => undefined),
  recordStageChange: vi.fn(async () => undefined),
  setSessionLiveStatusDid: vi.fn(async () => undefined),
}));
vi.mock('@/lib/paid-features', () => ({
  canUsePaidFeatures: mockCanUsePaidFeatures,
  PAID_FEATURE_MESSAGES: {
    schedule: 'Scheduling a show is part of a paid plan.',
    audience: 'Choosing who can join is part of a paid plan.',
  },
  PLAN_REQUIRED: 'plan_required',
}));
vi.mock('@/lib/push', () => ({
  pushRemindersOnAir: mockPushRemindersOnAir,
  pushHostFollowersOnAir: mockPushHostFollowersOnAir,
  pushShowFollowersOnAir: mockPushShowFollowersOnAir,
}));
vi.mock('@/lib/livekit', () => ({
  roomNameForSpace: (id: string) => `space-${id}`,
  startRecording: mockStartRecording,
  stopRecording: vi.fn(async () => false),
  setAudienceSubscriptions: mockSetAudienceSubscriptions,
  broadcastRoomData: mockBroadcastRoomData,
  getRoomListenerIdentities: mockGetRoomListenerIdentities,
  getRoomSpeakerIdentities: mockGetRoomSpeakerIdentities,
}));
vi.mock('@/lib/recording', () => ({
  findActiveRecordingForSpace: mockFindActiveRecordingForSpace,
  createRecording: vi.fn(async () => undefined),
  buildRecordingKey: () => 'key',
}));
vi.mock('@/lib/session', () => ({ getCurrentUser: mockGetCurrentUser }));
vi.mock('@/lib/spaces', () => ({
  originFromRequest: (request: Request) => new URL(request.url).origin,
  defaultPublicOrigin: () => 'https://rabble.invalid',
  resolveSpaceForUser: mockResolveSpaceForUser,
  setSpaceLive: mockSetSpaceLive,
  toPublicSpace: mockToPublicSpace,
}));
vi.mock('@/lib/atproto', () => ({
  publishLiveStatus: mockPublishLiveStatus,
  deleteLiveStatus: mockDeleteLiveStatus,
}));
vi.mock('@/lib/host-eligibility', () => ({
  checkHostEligibility: mockCheckHostEligibility,
  hostIneligibleMessage: (e: { followers: number; follows: number }) =>
    `Hosting needs 100 followers and 20 follows on Bluesky; you have ${e.followers} and ${e.follows}.`,
  MIN_FOLLOWERS: 100,
  MIN_FOLLOWS: 20,
}));

// The persisted state the bug corrupts: whether the Space is flagged live,
// which ShowSession (if any) is open, and the generation setSpaceLive bumps
// on every flip (src/lib/spaces.ts). Every mocked leaf reads and writes this
// single source of truth so the interleaving is real.
const state: {
  isLive: boolean;
  session: { id: string; startedAt: Date; claimed: boolean } | null;
  generation: number;
} = {
  isLive: false,
  session: null,
  generation: 0,
};

function makeSpace(id: string, isLive: boolean) {
  return {
    id,
    slug: id,
    title: `Show ${id}`,
    description: null,
    hostId: 'did:plc:host123',
    isLive,
    audience: 'public',
    tags: [],
    createdAt: new Date('2025-01-02T00:00:00Z'),
    updatedAt: new Date('2025-01-02T00:00:00Z'),
    host: {
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
      displayName: null,
      avatarUrl: null,
    },
  };
}

function makeRequest(id: string, action: 'start' | 'end') {
  return new NextRequest(`http://localhost/api/spaces/${id}/live`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  state.isLive = false;
  state.session = null;
  state.generation = 0;

  mockGetCurrentUser.mockResolvedValue({ did: 'did:plc:host123', handle: 'alice.bsky.social' });
  mockResolveSpaceForUser.mockImplementation(async (id: string) => ({
    space: makeSpace(id, state.isLive),
    isHost: true,
  }));
  mockToPublicSpace.mockImplementation((s: { id: string; isLive: boolean; title: string }) => ({
    id: s.id,
    isLive: s.isLive,
    title: s.title,
  }));
  mockCheckHostEligibility.mockResolvedValue({ eligible: true, followers: 500, follows: 500 });
  mockCanUsePaidFeatures.mockResolvedValue(true);
  mockPublishLiveStatus.mockResolvedValue({
    ok: true,
    uri: 'at://did:plc:host123/app.bsky.actor.status/self',
    record: { status: 'live' },
  });
  mockDeleteLiveStatus.mockResolvedValue({ ok: true });
  mockWeeklyShowUsage.mockResolvedValue({ limit: null, used: 0, resetsAt: null });
  mockClaimWeeklyShowSlot.mockResolvedValue({ claimed: true, id: 'air-1' });
  mockFindActiveRecordingForSpace.mockResolvedValue(null);

  // Faithful model of the persisted state, shared by every mocked leaf.
  mockSetSpaceLive.mockImplementation(async (_id: string, live: boolean) => {
    state.isLive = live;
    state.generation += 1;
    return { id: 'sp1', isLive: live, title: 'Show sp1', liveGeneration: state.generation };
  });
  mockGetOpenSession.mockImplementation(async () => state.session);
  // Every session this model ever holds is a legitimate, already-claimed
  // show (issue #555's unclaimed-orphan case is a different test's job):
  // `created` reflects whether this call is the one that opened it, same
  // contract as the real startShowSession.
  mockStartShowSession.mockImplementation(async () => {
    if (state.session) return { session: state.session, created: false };
    const s = { id: 'ss-new', startedAt: new Date(), claimed: true };
    state.session = s;
    return { session: s, created: true };
  });
  // endOverlongShows's own "which Spaces are live" read.
  mockSpaceFindMany.mockImplementation(async () =>
    state.isLive ? [{ id: 'sp1', hostId: 'did:plc:host123' }] : []
  );
});

describe('POST /api/spaces/[id]/live — end/start race (#557)', () => {
  it('does not leave the Space live with no open session when an in-flight end is overtaken by a start', async () => {
    const { POST } = await import('@/app/api/spaces/[id]/live/route');

    // A show is on air: isLive=true and session S1 is open, well within its
    // duration cap (75 minutes, mocked above) so the new expiry check below
    // (issue #557 security follow-up) never fires here -- this test is
    // about the end/start race, not the cap.
    state.isLive = true;
    state.session = { id: 's1', startedAt: new Date(Date.now() - 5 * 60_000), claimed: true };

    // The host's "end" is in flight: it has cleared isLive (bumping the
    // generation) and is now working through endShowSession (one query per
    // participant still in the room), so the session is still open. Hold it
    // there on a gate. The real endShowSession is given the generation
    // endLiveShow read right after that flip (src/lib/live.ts); this mock
    // models its same conditional close, gating on it only once released.
    let releaseEnd!: () => void;
    const endReleased = new Promise<void>((res) => (releaseEnd = res));
    let endEnteredResolve!: () => void;
    const endEntered = new Promise<void>((res) => (endEnteredResolve = res));
    mockEndShowSession.mockImplementation(
      async ({ expectedGeneration }: { spaceId: string; expectedGeneration?: number }) => {
        endEnteredResolve(); // the end has reached endShowSession (isLive already false)
        await endReleased; // model the slow per-participant teardown
        // Only close when the Space is still at the generation this end set:
        // a concurrent "start" that reused the session bumps it again, same
        // as the real endShowSession's $executeRaw-gated close.
        if (expectedGeneration === undefined || state.generation === expectedGeneration) {
          state.session = null;
        }
      }
    );

    // Fire the end but do not wait for it to finish.
    const endPromise = POST(makeRequest('sp1', 'end'), {
      params: Promise.resolve({ id: 'sp1' }),
    });

    // Wait until the end has cleared isLive and parked inside endShowSession.
    await endEntered;
    expect(state.isLive).toBe(false);
    expect(state.session).not.toBeNull();

    // A "start" lands in that window: it reuses the still-open session and
    // flips isLive back on.
    const startRes = await POST(makeRequest('sp1', 'start'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
    expect(startRes.status).toBe(200);
    expect(state.isLive).toBe(true);

    // Now the in-flight end finishes. Its close is stale (the start bumped
    // the generation past what this end expects), so it backs off instead
    // of closing the session the start reused.
    releaseEnd();
    await endPromise;

    // The invariant the system must maintain: a live Space has an open
    // session. The fix keeps it from being orphaned by this race.
    if (state.isLive) {
      expect(
        state.session,
        'isLive is true but no ShowSession is open: the end/start race orphaned the live flag'
      ).not.toBeNull();
    }
  });
});

describe('endOverlongShows vs. a racing start (issue #557 security follow-up)', () => {
  it('ends an over-cap show unconditionally and never lets a racing start reuse it for free', async () => {
    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const { endOverlongShows } = await import('@/lib/live');

    // The show has run 80 minutes against this host's 75-minute cap
    // (maxShowMinutes, mocked above): it is the sweep's to end, and that end
    // must not be swayed by a concurrent "start" the way the host's own
    // "end" legitimately can be.
    const staleStartedAt = new Date(Date.now() - 80 * 60_000);
    state.isLive = true;
    state.session = { id: 's1', startedAt: staleStartedAt, claimed: true };

    let releaseEnd!: () => void;
    const endReleased = new Promise<void>((res) => (releaseEnd = res));
    let sweepEnteredResolve!: () => void;
    const sweepEntered = new Promise<void>((res) => (sweepEnteredResolve = res));
    let sweepSeen = false;
    mockEndShowSession.mockImplementation(
      async ({ expectedGeneration }: { spaceId: string; expectedGeneration?: number }) => {
        // Neither the sweep's own close nor this route's own refusal to
        // resuscitate an expired session (both below) is the host's direct
        // "end" -- so neither ever receives expectedGeneration.
        expect(expectedGeneration).toBeUndefined();
        if (!sweepSeen) {
          sweepSeen = true;
          sweepEnteredResolve();
        }
        await endReleased;
        if (state.session?.id === 's1') state.session = null;
      }
    );

    const sweepPromise = endOverlongShows(new Date());

    // Wait until the sweep has cleared isLive and parked inside
    // endShowSession, same as a host's own end would.
    await sweepEntered;
    expect(state.isLive).toBe(false);
    expect(state.session?.id).toBe('s1');

    // A "start" lands in that window and finds the over-cap session still
    // open.
    const startPromise = POST(makeRequest('sp1', 'start'), {
      params: Promise.resolve({ id: 'sp1' }),
    });

    releaseEnd();
    const [ended, startRes] = await Promise.all([sweepPromise, startPromise]);

    expect(ended).toBe(1);
    expect(startRes.status).toBe(200);
    // Reusing a session this far past cap must never be free: whatever
    // "start" ended up live on, it is a fresh, claimed session -- never the
    // expired one the sweep was closing.
    expect(state.session?.id).not.toBe('s1');
    if (state.isLive) {
      expect(state.session).not.toBeNull();
      expect(mockClaimWeeklyShowSlot).toHaveBeenCalled();
    }
  });
});
