// tests/security/sibling-existence-oracle.test.ts
//
// Regression guard for issue #778: sibling routes of GET /api/spaces/[id]
// must not confirm a show's existence to a caller who fails the access gate,
// where the GET route (fixed in #758) answers 404. Before the fixes below,
// each of these routes answered a distinguishing code (403/200) to a viewer
// who is blocked, uninvited, or not the host, where a missing show answers
// 404:
//
//   - PATCH/DELETE /api/spaces/[id]   -> 403 to a non-host   (fixed #778)
//   - POST /api/spaces/[id]/live      -> 403 to a non-host   (fixed #778)
//   - POST /api/spaces/[id]/join      -> 403 to a blocked or
//                                         uninvited viewer    (fixed #778)
//   - GET /api/spaces/[id]/cohosts    -> 200 to anyone
//                                         (already gated by #761; this case
//                                         guards that fix against regression)
//
// The rule: the same visibility rule as GET /api/spaces/[id] — a caller who
// fails the access gate gets the same 404 as a missing show.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeSpace } from '../helpers/factories';
import { jsonRequest } from '../helpers/request';

const {
  mockGetCurrentUser,
  mockResolveSpace,
  mockResolveSpaceForUser,
  mockIsShowHost,
  mockMayHostAiring,
  mockIsBlocked,
  mockCanJoin,
} = vi.hoisted(() => ({
  mockGetCurrentUser: vi.fn(),
  mockResolveSpace: vi.fn(),
  mockResolveSpaceForUser: vi.fn(),
  mockIsShowHost: vi.fn(async () => false),
  mockMayHostAiring: vi.fn(async () => ({ allowed: false })),
  mockIsBlocked: vi.fn(async () => false),
  mockCanJoin: vi.fn(async () => false),
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: mockGetCurrentUser }));

vi.mock('@/lib/db', () => ({
  prisma: {
    user: { findUnique: vi.fn(async () => null) },
    subscription: { findMany: vi.fn(async () => []) },
    showHost: { findUnique: vi.fn(async () => null) },
    space: { delete: vi.fn(async () => ({ count: 0 })) },
  },
}));

vi.mock('@/lib/spaces', () => ({
  resolveSpace: mockResolveSpace,
  resolveSpaceForUser: mockResolveSpaceForUser,
  getSpaceById: vi.fn(async () => null),
  getSpaceBySlug: vi.fn(async () => null),
  defaultPublicOrigin: () => 'https://rabble.rodeo',
  originFromRequest: () => 'https://rabble.rodeo',
  toPublicSpace: (s: unknown) => s,
  updateSpace: vi.fn(),
  setCalendarEvent: vi.fn(),
  setSpaceLive: vi.fn(async () => undefined),
  SPACE_STATUS: {
    ACTIVE: 'active',
    LIVE: 'live',
    SCHEDULED: 'scheduled',
    ENDED: 'ended',
    EXPIRED: 'expired',
  },
}));

vi.mock('@/lib/cohosts', () => ({
  CoHostError: class CoHostError extends Error {
    code: string;
    status: number;
    constructor(code: string, status: number, message: string) {
      super(message);
      this.name = 'CoHostError';
      this.code = code;
      this.status = status;
    }
  },
  isShowHost: mockIsShowHost,
  mayHostAiring: mockMayHostAiring,
  withCoHosts: vi.fn(async (s: unknown) => s),
  listAcceptedCoHosts: vi.fn(async () => []),
  inviteCoHost: vi.fn(),
  respondToCoHostInvite: vi.fn(),
  removeCoHost: vi.fn(),
  leaveCoHost: vi.fn(),
  listCoHosts: vi.fn(async () => []),
}));

vi.mock('@/lib/stage', () => ({
  isBlocked: mockIsBlocked,
  isSpeaker: vi.fn(async () => false),
  listActiveSpeakers: vi.fn(async () => []),
  kickFromSpace: vi.fn(async () => undefined),
}));

vi.mock('@/lib/audience', () => ({
  SPACE_AUDIENCE: {
    PUBLIC: 'public',
    FOLLOWERS: 'followers',
    FOLLOWING: 'following',
    INVITED: 'invited',
  },
  audienceModes: (a: string) => (a === 'public' ? [] : a.split(',')),
  encodeAudienceModes: (modes: string[]) => modes.join(','),
  normalizeAudience: (a: string) => a,
  audienceHasMode: (a: string, m: string) => a.split(',').includes(m),
  isValidAudience: (v: unknown) => typeof v === 'string',
  isRestrictedAudience: (a: string) => a !== 'public',
  isValidDidString: (v: unknown) => typeof v === 'string' && v.startsWith('did:'),
  listShowInvites: vi.fn(async () => []),
  MAX_SHOW_INVITES: 500,
  setShowInvites: vi.fn(async () => undefined),
  canJoinRestrictedSpace: mockCanJoin,
}));

vi.mock('@/lib/livekit', () => ({
  broadcastRoomData: vi.fn(async () => undefined),
  getLiveKitClient: vi.fn(() => ({})),
  getRoomListenerIdentities: vi.fn(async () => []),
  getRoomSpeakerIdentities: vi.fn(async () => []),
  muteParticipant: vi.fn(async () => undefined),
  roomNameForSpace: (id: string) => `space-${id}`,
  setAudienceSubscriptions: vi.fn(async () => 0),
  startRecording: vi.fn(async () => null),
  createRoom: vi.fn(async () => undefined),
  generateToken: vi.fn(async () => ({ token: 't', wsUrl: 'ws://x' })),
  getRoomListenerCheck: vi.fn(async () => null),
  LiveKitConfigError: class LiveKitConfigError extends Error {},
}));

vi.mock('@/lib/live', () => ({
  endLiveShow: vi.fn(async () => ({ space: {}, atproto: { ok: true } })),
}));

vi.mock('@/lib/atproto', () => ({
  CALENDAR_EVENT_STATUS: { scheduled: 'scheduled', cancelled: 'cancelled' },
  publishCalendarEvent: vi.fn(async () => ({ ok: true })),
  publishLiveStatus: vi.fn(async () => ({ ok: true })),
  updateCalendarEventStatus: vi.fn(async () => ({ ok: true })),
}));

vi.mock('@/lib/metrics', () => ({
  discardShowSession: vi.fn(async () => true),
  endShowSession: vi.fn(async () => undefined),
  getLiveSession: vi.fn(async () => null),
  getOpenSession: vi.fn(async () => null),
  markSessionClaimed: vi.fn(async () => true),
  recordJoin: vi.fn(async () => undefined),
  recordLeave: vi.fn(async () => undefined),
  recordStageChange: vi.fn(async () => undefined),
  setSessionLiveStatusDid: vi.fn(async () => undefined),
  startShowSession: vi.fn(async () => ({ session: undefined, created: true })),
}));

vi.mock('@/lib/push', () => ({
  pushHostFollowersOnAir: vi.fn(async () => undefined),
  pushRemindersOnAir: vi.fn(async () => undefined),
  pushShowFollowersOnAir: vi.fn(async () => undefined),
}));

vi.mock('@/lib/host-eligibility', () => ({
  checkHostEligibility: vi.fn(async () => ({ eligible: true })),
  hostIneligibleMessage: () => 'ineligible',
  MIN_FOLLOWERS: 1,
  MIN_FOLLOWS: 1,
}));

vi.mock('@/lib/show-limits', () => ({
  showLimitsFor: vi.fn(async () => ({
    maxListeners: null,
    maxShowMinutes: null,
    canRecord: true,
  })),
}));

vi.mock('@/lib/weekly-show-limit', () => ({
  claimCoHostWeeklySlot: vi.fn(async () => ({ charged: true, slotId: 's1', fresh: true })),
  claimWeeklyShowSlot: vi.fn(async () => ({ claimed: true, id: 's1' })),
  releaseCoHostWeeklySlot: vi.fn(async () => undefined),
  releaseWeeklyShowSlot: vi.fn(async () => undefined),
  weeklyShowLimitMessage: () => 'limit',
  weeklyShowUsage: vi.fn(async () => ({ limit: 1, used: 0, resetsAt: null })),
}));

vi.mock('@/lib/paid-features', () => ({
  canUsePaidFeatures: vi.fn(async () => true),
  PAID_FEATURE_MESSAGES: { audience: 'paid', cohost: 'paid' },
  PLAN_REQUIRED: 'plan_required',
}));

vi.mock('@/lib/plans', () => ({
  limitsFor: vi.fn(async () => ({ canRecord: true })),
  PLAN_DISPLAY_NAMES: { plus: 'Plus', pro: 'Pro' },
  badgeForPlan: vi.fn(() => null),
  resolvePlan: vi.fn(() => 'free'),
  subscriptionPlanFor: vi.fn(async () => null),
}));

vi.mock('@/lib/space-extras', () => ({
  decoratePublicSpaces: vi.fn(async (s: unknown[]) => s),
  withPlanBadges: vi.fn(async (s: unknown) => s),
}));

vi.mock('@/lib/recording', () => ({
  deleteRecordingObjects: vi.fn(async () => undefined),
  findActiveRecordingForSpace: vi.fn(async () => null),
  listRecordingObjectsForSpace: vi.fn(async () => []),
  buildRecordingKey: (room: string) => `rec/${room}`,
  createRecording: vi.fn(async () => undefined),
}));

vi.mock('@/lib/tags', async (importOriginal) => {
  // Spread the real module so YOUTUBE_CATEGORIES (read at module load by
  // show-topics, pulled in via the space route's retractShowTopicLabels import)
  // is present; only override what this test needs to stub.
  const actual = await importOriginal<typeof import('@/lib/tags')>();
  return { ...actual, normalizeTags: (t: string[]) => t };
});
vi.mock('@/lib/music', () => ({ isValidMood: () => true }));
vi.mock('@/lib/anonymous', () => ({
  isAnonymousIdentity: (id: string) => id.startsWith('anon:'),
  isAnonSecret: (v: string) => /^[0-9a-f]{32}$/.test(v),
  newAnonSecret: () => 'a'.repeat(32),
  identityForSecret: async () => 'anon:uuid',
}));
vi.mock('@/lib/turn', () => ({ getIceServers: vi.fn(async () => undefined) }));
vi.mock('@/lib/listen-limit', () => ({
  BACKSTOP_GRACE_SECONDS: 300,
  listenLimitStatusFor: vi.fn(async () => ({
    limitSeconds: null,
    secondsUsed: 0,
    secondsLeft: null,
    overLimit: false,
    overBySeconds: 0,
    resetsAt: null,
    plan: 'free',
  })),
}));
vi.mock('@/lib/plan-limit-events', () => ({
  recordPlanLimitEvent: vi.fn(async () => undefined),
}));

// NOTE: @/lib/space-access is intentionally NOT mocked here. The co-hosts GET
// route is exercised against the real gate (canAccessSpaceOrHost) so this file
// keeps failing if that gate is ever removed from the handler (issue #797).
// The gate's own primitives are driven through the mocks above: isBlocked
// (mockIsBlocked), isShowHost (mockIsShowHost) and canJoinRestrictedSpace
// (mockCanJoin).

import { PATCH as patchSpace, DELETE as deleteSpace } from '@/app/api/spaces/[id]/route';
import { POST as postLive } from '@/app/api/spaces/[id]/live/route';
import { POST as postJoin } from '@/app/api/spaces/[id]/join/route';
import { GET as getCohosts } from '@/app/api/spaces/[id]/cohosts/route';

const VIEWER = { did: 'did:plc:viewer', handle: 'viewer.bsky.social', displayName: null, locale: 'en' };
const params = (id: string) => ({ params: Promise.resolve({ id }) });

const space = () => makeSpace({ audience: 'public' });

beforeEach(() => {
  vi.clearAllMocks();
  mockGetCurrentUser.mockResolvedValue(VIEWER);
  mockIsBlocked.mockResolvedValue(false);
  mockCanJoin.mockResolvedValue(false);
  mockIsShowHost.mockResolvedValue(false);
  mockMayHostAiring.mockResolvedValue({ allowed: false });
});

describe('issue #778: sibling routes must not confirm a show exists to a caller who fails the access gate', () => {
  it('PATCH /api/spaces/[id] answers 404, not 403, to a non-host', async () => {
    mockResolveSpaceForUser.mockResolvedValue({ space: space(), isHost: false });

    const res = await patchSpace(
      jsonRequest('PATCH', 'http://x/api/spaces/sp1', { title: 'New title' }),
      params('sp1')
    );
    expect(res.status).toBe(404);
  });

  it('DELETE /api/spaces/[id] answers 404, not 403, to a non-host', async () => {
    mockResolveSpaceForUser.mockResolvedValue({ space: space(), isHost: false });

    const res = await deleteSpace(jsonRequest('DELETE', 'http://x/api/spaces/sp1'), params('sp1'));
    expect(res.status).toBe(404);
  });

  it('POST /api/spaces/[id]/live answers 404, not 403, to a non-host', async () => {
    mockResolveSpaceForUser.mockResolvedValue({ space: space(), isHost: false });

    const res = await postLive(
      jsonRequest('POST', 'http://x/api/spaces/sp1/live', { action: 'start' }),
      params('sp1')
    );
    expect(res.status).toBe(404);
  });

  it('POST /api/spaces/[id]/join answers 404, not 403, to a blocked viewer', async () => {
    mockResolveSpace.mockResolvedValue(space());
    mockIsBlocked.mockResolvedValue(true);

    const res = await postJoin(jsonRequest('POST', 'http://x/api/spaces/sp1/join'), params('sp1'));
    expect(res.status).toBe(404);
  });

  it('POST /api/spaces/[id]/join answers 404, not 403, to a viewer who fails the audience gate', async () => {
    mockResolveSpace.mockResolvedValue(makeSpace({ audience: 'invited' }));
    mockCanJoin.mockResolvedValue(false);

    const res = await postJoin(jsonRequest('POST', 'http://x/api/spaces/sp1/join'), params('sp1'));
    expect(res.status).toBe(404);
  });

  it('GET /api/spaces/[id]/cohosts answers 404, not 200, to a viewer who fails the access gate', async () => {
    mockResolveSpace.mockResolvedValue(makeSpace({ audience: 'invited' }));
    mockCanJoin.mockResolvedValue(false);

    const res = await getCohosts(jsonRequest('GET', 'http://x/api/spaces/sp1/cohosts'), params('sp1'));
    expect(res.status).toBe(404);
  });
});
