// tests/api/live-unclaimed-session.test.ts
//
// #772: a "start" that lands on an *unclaimed* open session (the orphan a
// failed claim rollback left behind, #555) is mishandled in two ways:
//
//   1. Every concurrent "start" that lands on it pays for it. Each request
//      reads the session as unclaimed, claims an owner slot, and marks it
//      claimed — so N racing starts leave N owner ShowAiring rows for one
//      session instead of one.
//
//   2. A *refused* start (the owner is out of weekly allowance) still flips
//      the Space live, because `setSpaceLive(true)` runs before the owner's
//      slot claim is checked. The Space is left `isLive` over an open,
//      unclaimed session with no slot behind it, and the next "start" then
//      sails through the already-live fast path for free.
//
// Both are reproduced here against the real route handler with the metrics
// and weekly-limit modules stood in, so the assertions are about the route's
// own control flow, not the SQL.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const HOST = 'did:plc:host123';

// The unclaimed open session a failed claim rollback left behind (#555).
const ORPHAN = {
  id: 'orphan-1',
  spaceId: 'sp1',
  hostDid: HOST,
  startedAt: new Date('2025-01-02T00:00:00Z'),
  endedAt: null,
  claimed: false,
  tags: [] as string[],
};

// The same session after a racing "start" has claimed it: same id, now claimed.
const CLAIMED_ORPHAN = { ...ORPHAN, claimed: true };

const {
  mockGetCurrentUser,
  mockResolveSpaceForUser,
  mockSetSpaceLive,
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
  mockDiscardShowSession,
  mockClaimWeeklyShowSlot,
  mockReleaseWeeklyShowSlot,
  mockWeeklyShowUsage,
} = vi.hoisted(() => ({
  mockGetCurrentUser: vi.fn(),
  mockResolveSpaceForUser: vi.fn(),
  mockSetSpaceLive: vi.fn(),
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
  mockMarkSessionClaimed: vi.fn(async (): Promise<boolean | undefined> => undefined),
  mockDiscardShowSession: vi.fn(async () => true),
  mockClaimWeeklyShowSlot: vi.fn(),
  mockReleaseWeeklyShowSlot: vi.fn(async () => undefined),
  mockWeeklyShowUsage: vi.fn(),
}));

vi.mock('@/lib/metrics', () => ({
  startShowSession: mockStartShowSession,
  getOpenSession: mockGetOpenSession,
  getLiveSession: mockGetLiveSession,
  markSessionClaimed: mockMarkSessionClaimed,
  discardShowSession: mockDiscardShowSession,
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
  weeklyShowUsage: mockWeeklyShowUsage,
  weeklyShowLimitMessage: (usage: { limit: number | null; resetsAt: string | null }) =>
    `You have aired ${usage.limit} shows this week, the most your plan allows.`,
}));

vi.mock('@/lib/cohosts', () => ({
  mayHostAiring: vi.fn(async () => ({ allowed: true })),
  listAcceptedCoHosts: vi.fn(async () => []),
  isShowHost: vi.fn(async () => true),
  // #773 wraps every live response in withCoHosts(...); mirror the real helper
  // (see tests/api/live.test.ts) so the route's withCoHosts(...) calls resolve.
  withCoHosts: vi.fn(async (space: unknown) => ({ ...(space as object), coHosts: [] })),
}));

// The route decorates its success response with plan badges via
// `withPlanBadges`, which pulls in `@/lib/space-extras` -> `@/lib/stage` ->
// `@/lib/cohosts`. This test only exercises the slot-claiming control flow, so
// keep `withPlanBadges` a passthrough: it stops the test from dragging in that
// whole chain (and its incomplete `cohosts` mock surface) and keeps the test
// focused on the claim/charge logic it is actually asserting on.
vi.mock('@/lib/space-extras', () => ({
  withPlanBadges: (space: unknown) => Promise.resolve(space),
}));

vi.mock('@/lib/spaces', () => ({
  originFromRequest: (request: Request) => new URL(request.url).origin,
  defaultPublicOrigin: () => 'https://rabble.invalid',
  resolveSpaceForUser: mockResolveSpaceForUser,
  setSpaceLive: mockSetSpaceLive,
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
  getRoomSpeakerIdentities: vi.fn(async () => null),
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

// The go-live route re-arms the in-app due-poll (issue #972); no-op these so
// the route's control flow is what's under test, not the DB writes.
vi.mock('@/lib/host-follows', () => ({
  resetHostFollowNotifications: vi.fn(async () => undefined),
}));
vi.mock('@/lib/show-follows', () => ({
  resetShowFollowNotifications: vi.fn(async () => undefined),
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

function makeSpace(id = 'sp1') {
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

function makeRequest(id = 'sp1') {
  return new NextRequest(`http://localhost/api/spaces/${id}/live`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'start' }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetCurrentUser.mockResolvedValue({ did: HOST, handle: 'alice.bsky.social' });
  mockResolveSpaceForUser.mockResolvedValue({ space: makeSpace(), isHost: true });
  mockToPublicSpace.mockImplementation((space: unknown) => space);
  mockSetSpaceLive.mockImplementation(async (id: string, isLive: boolean) => makeSpace(id));
  mockCheckHostEligibility.mockResolvedValue({ eligible: true, followers: 500, follows: 500 });
  mockCanUsePaidFeatures.mockResolvedValue(true);
  mockPublishLiveStatus.mockResolvedValue({
    ok: true,
    uri: 'at://did:plc:host123/app.bsky.actor.status/self',
    record: { status: 'live' },
  });
  mockFindActiveRecordingForSpace.mockResolvedValue(null);
  // The unclaimed orphan is what every read of the open session returns.
  mockGetOpenSession.mockResolvedValue(ORPHAN);
  mockGetLiveSession.mockResolvedValue(ORPHAN);
  mockStartShowSession.mockResolvedValue({ session: ORPHAN, created: false });
  mockWeeklyShowUsage.mockResolvedValue({ limit: 3, used: 3, resetsAt: null });
});

describe('POST /api/spaces/[id]/live landing on an unclaimed open session (#772)', () => {
  it('does not leave the Space live when the owner is out of allowance', async () => {
    // The owner is at their weekly limit: the claim for this start is refused.
    mockClaimWeeklyShowSlot.mockResolvedValue({ claimed: false });

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest(), { params: Promise.resolve({ id: 'sp1' }) });

    // The start is refused with the weekly-limit error...
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: 'weekly_show_limit' });

    // ...and the Space must NOT have been flipped live. The claim is refused,
    // so no slot backs this start and `isLive` must stay false. (Before the fix
    // the route flipped `isLive` true *before* checking the claim, so a refused
    // start left the Space live over an unclaimed session.)
    expect(mockSetSpaceLive).not.toHaveBeenCalledWith('sp1', true);
  });

  it('leaves exactly one owner ShowAiring row after N concurrent starts', async () => {
    // The owner is within allowance, so each start's claim would succeed.
    mockClaimWeeklyShowSlot.mockImplementation(async () => {
      const id = `air-${mockClaimWeeklyShowSlot.mock.calls.length}`;
      return { claimed: true, id };
    });
    // Simulate the DB's single-winner mark
    // (`UPDATE "ShowSession" SET "claimed"=1 WHERE "id"=? AND "claimed"=0`):
    // exactly one racing caller flips the row, the rest find it already
    // claimed. Without this, no correct implementation could leave exactly one
    // row, because every caller would read the mark as a loss and release.
    let markCalls = 0;
    let claimedNow = false;
    mockMarkSessionClaimed.mockImplementation(async () => {
      markCalls += 1;
      const won = markCalls === 1;
      if (won) claimedNow = true;
      return won;
    });
    // A loser's re-read after a lost mark must see the SAME session now
    // claimed by the winner (issue #772 re-audit) -- never the still-unclaimed
    // object, which would make the id/claimed check added below wrongly
    // refuse a real race winner.
    mockGetOpenSession.mockImplementation(async () => (claimedNow ? CLAIMED_ORPHAN : ORPHAN));

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const [r1, r2, r3, r4] = await Promise.all([
      POST(makeRequest(), { params: Promise.resolve({ id: 'sp1' }) }),
      POST(makeRequest(), { params: Promise.resolve({ id: 'sp1' }) }),
      POST(makeRequest(), { params: Promise.resolve({ id: 'sp1' }) }),
      POST(makeRequest(), { params: Promise.resolve({ id: 'sp1' }) }),
    ]);

    // All four starts succeed (they converge on the same open session)...
    for (const r of [r1, r2, r3, r4]) expect(r.status).toBe(200);

    // ...but only ONE owner ShowAiring row may remain for the single session.
    // Each claim writes a row; a release deletes one. The net must be exactly
    // one — the session's single paying slot.
    const netRows =
      mockClaimWeeklyShowSlot.mock.calls.length -
      mockReleaseWeeklyShowSlot.mock.calls.length;
    expect(netRows).toBe(1);
  });

  it('releases its slot and rides along when a racing start wins the mark (creator branch)', async () => {
    // This request CREATED the session (created: true) but a racing "start"
    // converged on it and claimed it first, so our single-winner mark flips
    // no row (issue #772). We must NOT discard the session the winner is now
    // airing — that would delete a live, paid, in-use session. Instead we
    // release our own (now redundant) slot and ride along on their charge.
    mockStartShowSession.mockResolvedValue({ session: ORPHAN, created: true });
    mockClaimWeeklyShowSlot.mockResolvedValue({ claimed: true, id: 'air-creator' });
    // We LOST the single-winner mark to the racer: the flip touched no row.
    mockMarkSessionClaimed.mockResolvedValue(false);
    // The re-read after the lost mark must see the SAME session, now claimed
    // by the racer that won -- that is what makes this "ride along", not
    // "fail" (issue #772 re-audit: the re-read must be checked for the same
    // id and claimed, not any open session).
    mockGetOpenSession.mockResolvedValueOnce(ORPHAN).mockResolvedValue(CLAIMED_ORPHAN);

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest(), { params: Promise.resolve({ id: 'sp1' }) });

    // The start still succeeds: the show goes live via the winner's charge...
    expect(res.status).toBe(200);
    expect(mockSetSpaceLive).toHaveBeenCalledWith('sp1', true);
    // ...we ride along on the winner's charge by releasing our redundant slot...
    expect(mockReleaseWeeklyShowSlot).toHaveBeenCalledWith('air-creator');
    // ...and we do NOT discard the session the winner is now airing.
    expect(mockDiscardShowSession).not.toHaveBeenCalled();
  });

  it('fails the start and never sets isLive when a lost mark finds the session already gone (creator branch)', async () => {
    // We CREATED this session (created: true) and claimed a slot, but by the
    // time we try to mark it claimed a racing "end" has already deleted it:
    // the mark flips no row AND the open-session re-read comes back empty.
    // The start must fail rather than set isLive true over a session that no
    // longer exists (a free, repeatable show with no ShowAiring row).
    mockStartShowSession.mockResolvedValue({ session: ORPHAN, created: true });
    mockClaimWeeklyShowSlot.mockResolvedValue({ claimed: true, id: 'air-creator-gone' });
    // We LOST the single-winner mark, and the session is gone.
    mockMarkSessionClaimed.mockResolvedValue(false);
    // 1st read (the early hint) saw the session; the re-read after the lost
    // mark finds nothing.
    mockGetOpenSession.mockResolvedValueOnce(ORPHAN).mockResolvedValue(null);

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest(), { params: Promise.resolve({ id: 'sp1' }) });

    // The start is refused with a conflict...
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'session_conflict' });
    // ...and isLive was never written true, and the slot is kept (not
    // released) so a racing re-claim cannot go uncharged.
    expect(mockSetSpaceLive).not.toHaveBeenCalled();
    expect(mockReleaseWeeklyShowSlot).not.toHaveBeenCalled();
  });

  it('fails the start and keeps the slot when a lost mark re-read returns a DIFFERENT session (creator branch)', async () => {
    // We CREATED this session (created: true) and claimed a slot, but lose
    // the single-winner mark. The re-read finds an open, claimed session --
    // but NOT ours: a racing "end" deleted ours and a racing "start" opened
    // an unrelated one on the same space in between. Riding along on it
    // would go live for free with no ShowAiring row of our own (issue #772
    // re-audit: `getOpenSession(space.id)` alone isn't enough -- its result
    // must be the SAME session id, not just any open one).
    mockStartShowSession.mockResolvedValue({ session: ORPHAN, created: true });
    mockClaimWeeklyShowSlot.mockResolvedValue({ claimed: true, id: 'air-creator-foreign' });
    // We LOST the single-winner mark, and a DIFFERENT session is now open.
    mockMarkSessionClaimed.mockResolvedValue(false);
    const FOREIGN_SESSION = { ...ORPHAN, id: 'unrelated-session', claimed: true };
    mockGetOpenSession.mockResolvedValueOnce(ORPHAN).mockResolvedValue(FOREIGN_SESSION);

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest(), { params: Promise.resolve({ id: 'sp1' }) });

    // The start is refused with a conflict...
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'session_conflict' });
    // ...isLive was never written true, and the slot is KEPT (not released):
    // riding along on the foreign session would go live for free.
    expect(mockSetSpaceLive).not.toHaveBeenCalled();
    expect(mockReleaseWeeklyShowSlot).not.toHaveBeenCalled();
    // The foreign session isn't ours to touch either.
    expect(mockDiscardShowSession).not.toHaveBeenCalled();
  });

  it('fails the start and keeps the slot when a lost mark re-read returns a DIFFERENT session (converger branch)', async () => {
    // Converging on an unclaimed orphan (created: false): we claim the slot,
    // flip isLive true, then lose the claim mark. The confirming re-read
    // (the "second #541 window" check) finds nothing yet, so we open a fresh
    // session of our own and lose ITS mark too -- but by then a racing
    // "start" has opened an unrelated session on the same space. Riding
    // along on it would go live for free with no ShowAiring row of our own.
    mockClaimWeeklyShowSlot.mockResolvedValue({ claimed: true, id: 'air-converger-foreign' });
    mockMarkSessionClaimed.mockResolvedValue(false);
    const FOREIGN_SESSION = { ...ORPHAN, id: 'unrelated-session-2', claimed: true };
    // 1st read (early hint) sees the orphan; 2nd read (the confirming re-read)
    // finds nothing yet; 3rd read (after the lost mark) finds the foreign
    // session.
    mockGetOpenSession
      .mockResolvedValueOnce(ORPHAN)
      .mockResolvedValueOnce(null)
      .mockResolvedValue(FOREIGN_SESSION);

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest(), { params: Promise.resolve({ id: 'sp1' }) });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'session_conflict' });
    // isLive was set true then must be cleared, same as the gone-session case.
    expect(mockSetSpaceLive).toHaveBeenLastCalledWith('sp1', false);
    // The slot is kept, not released, so a racing re-claim cannot go uncharged.
    expect(mockReleaseWeeklyShowSlot).not.toHaveBeenCalled();
  });

  it('fails the start and clears isLive when a lost mark finds the session gone (converger branch)', async () => {
    // Converging on an unclaimed orphan (created: false): we claim the slot,
    // flip isLive true, then lose the claim mark to a racing "end" that has
    // already deleted the session. The re-read finds nothing, so the start
    // must fail and the isLive=true write must be undone.
    mockClaimWeeklyShowSlot.mockResolvedValue({ claimed: true, id: 'air-converger' });
    mockMarkSessionClaimed.mockResolvedValue(false);
    // 1st read (early hint) sees the orphan; the confirm + re-read after the
    // lost mark find it gone.
    mockGetOpenSession.mockResolvedValueOnce(ORPHAN).mockResolvedValue(null);

    const { POST } = await import('@/app/api/spaces/[id]/live/route');
    const res = await POST(makeRequest(), { params: Promise.resolve({ id: 'sp1' }) });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'session_conflict' });
    // isLive was set true then must be cleared: the last write wins and is the
    // "off" write, so the Space is not left live over a missing session.
    expect(mockSetSpaceLive).toHaveBeenLastCalledWith('sp1', false);
    // The slot is kept, not released, so a racing re-claim cannot go uncharged.
    expect(mockReleaseWeeklyShowSlot).not.toHaveBeenCalled();
  });
});
