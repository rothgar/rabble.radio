// tests/security/existence-oracle.test.ts
//
// Regression tests for issue #758: a signed-in viewer who fails the access
// gate must not be able to tell that a show exists. Each test below pins an
// existence oracle that once let a blocked or uninvited viewer distinguish
// "show exists" from "show does not exist", and asserts it stays closed:
//
//   - POST /api/spaces/[id]/remind and /follow must answer the same 404 as a
//     missing show (not 200 to { on: false }), and must consume the request
//     body identically whether or not the show exists (issue #783)
//   - GET/POST /api/spaces/[id]/recording and POST /api/reports must answer
//     404, not 403, to a non-host (a missing show answers 404)
//   - GET /api/me/shows must not return the title or on-air state of shows
//     the caller can no longer access

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { makeSpace } from '../helpers/factories';
import { jsonRequest } from '../helpers/request';

const {
  mockGetCurrentUser,
  mockGetSpaceById,
  mockGetSpaceBySlug,
  mockResolveSpaceForUser,
  mockIsBlocked,
  mockCanJoin,
  mockSetReminder,
  mockSetShowFollow,
  mockGetJoinedShows,
} = vi.hoisted(() => ({
  mockGetCurrentUser: vi.fn(),
  mockGetSpaceById: vi.fn(),
  mockGetSpaceBySlug: vi.fn(),
  mockResolveSpaceForUser: vi.fn(),
  mockIsBlocked: vi.fn(async () => false),
  mockCanJoin: vi.fn(async () => true),
  mockSetReminder: vi.fn(async () => true),
  mockSetShowFollow: vi.fn(async () => true),
  mockGetJoinedShows: vi.fn(async (): Promise<unknown[]> => []),
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: mockGetCurrentUser }));
vi.mock('@/lib/stage', () => ({
  isBlocked: mockIsBlocked,
  listActiveSpeakers: vi.fn(async () => []),
  getPendingInvite: vi.fn(async () => null),
}));
vi.mock('@/lib/audience', () => ({
  canJoinRestrictedSpace: mockCanJoin,
  isRestrictedAudience: (audience: string) => audience !== 'public',
  SPACE_AUDIENCE: {
    PUBLIC: 'public',
    FOLLOWERS: 'followers',
    FOLLOWING: 'following',
    INVITED: 'invited',
  },
}));
vi.mock('@/lib/reminders', () => ({
  hasReminder: vi.fn(async () => false),
  setReminder: mockSetReminder,
}));
vi.mock('@/lib/show-follows', () => ({
  hasShowFollow: vi.fn(async () => false),
  setShowFollow: mockSetShowFollow,
}));
vi.mock('@/lib/spaces', () => ({
  getSpaceById: mockGetSpaceById,
  getSpaceBySlug: mockGetSpaceBySlug,
  resolveSpace: async (id: string) =>
    (await mockGetSpaceById(id)) ?? (await mockGetSpaceBySlug(id)),
  resolveSpaceForUser: mockResolveSpaceForUser,
  getHostedSpaces: vi.fn(async () => []),
  originFromRequest: () => 'https://rabble.rodeo',
  toPublicSpace: (s: unknown) => s,
}));
vi.mock('@/lib/recording', () => ({
  getRecordingForSpace: vi.fn(async () => null),
  refreshSignedUrl: vi.fn(async () => null),
  toPublicRecording: (r: unknown) => r,
  getRecordingsForHost: vi.fn(async () => []),
}));
vi.mock('@/lib/reports', () => ({
  createReport: vi.fn(),
  isReportAdmin: vi.fn(() => false),
  listReports: vi.fn(async () => []),
  ReportValidationError: class ReportValidationError extends Error {},
}));
vi.mock('@/lib/metrics', () => ({ getJoinedShows: mockGetJoinedShows }));
vi.mock('@/lib/space-extras', () => ({
  decoratePublicSpaces: async (spaces: unknown[]) => spaces,
}));
vi.mock('@/lib/host-follows', () => ({
  getFollowedHostDids: vi.fn(async () => new Set<string>()),
}));
vi.mock('@/lib/reaction-buffer', () => ({
  bufferReaction: vi.fn(async () => 0),
}));
vi.mock('@/lib/share-buffer', () => ({
  bufferShare: vi.fn(async () => 0),
}));
vi.mock('@/lib/livekit', () => ({
  broadcastRoomData: vi.fn(async () => {}),
  roomNameForSpace: vi.fn(() => 'room'),
  getLiveKitClient: vi.fn(() => ({})),
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    user: { findUnique: vi.fn(async () => null) },
    space: { delete: vi.fn(async () => ({})) },
  },
}));
vi.mock('@/lib/cohosts', () => ({
  withCoHosts: vi.fn(async (space: unknown) => space),
  isShowHost: vi.fn(async () => false),
  getPendingCoHostInvites: vi.fn(async () => []),
}));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));
vi.mock('@/lib/plans', () => ({
  planBadgesFor: vi.fn(async () => new Map()),
  planBadgeFor: vi.fn(async () => null),
  planFor: vi.fn(async () => ({ plan: 'free' })),
  limitsFor: vi.fn(async () => ({ canRecord: false })),
  PLAN_DISPLAY_NAMES: { free: 'Free', plus: 'Plus', pro: 'Pro', admin: 'Admin' },
  // show-limits.ts reads PLAN_LIMITS.free.* at module load (via the
  // cohosts -> weekly-show-limit chain), so the mock must supply it.
  PLAN_LIMITS: {
    free: { maxListeners: 100, maxStageSize: 3, maxShowMinutes: 75, maxShowsPerWeek: 3, maxListenSecondsPerWeek: 14400, canRecord: false, hasPodcastFeed: false },
    plus: { maxListeners: 250, maxStageSize: 6, maxShowMinutes: 120, maxShowsPerWeek: 10, maxListenSecondsPerWeek: null, canRecord: true, hasPodcastFeed: false },
    pro: { maxListeners: null, maxStageSize: 6, maxShowMinutes: null, maxShowsPerWeek: null, maxListenSecondsPerWeek: null, canRecord: true, hasPodcastFeed: true },
    admin: { maxListeners: null, maxStageSize: null, maxShowMinutes: null, maxShowsPerWeek: null, maxListenSecondsPerWeek: null, canRecord: true, hasPodcastFeed: true },
  },
}));

import { POST as postRemind } from '@/app/api/spaces/[id]/remind/route';
import { POST as postFollow } from '@/app/api/spaces/[id]/follow/route';
import { GET as getSpaceById } from '@/app/api/spaces/[id]/route';
import { POST as postReactions } from '@/app/api/spaces/[id]/reactions/route';
import { POST as postShares } from '@/app/api/spaces/[id]/shares/route';
import { GET as getStage } from '@/app/api/spaces/[id]/stage/route';
import { GET as getRecording, POST as postRecording } from '@/app/api/spaces/[id]/recording/route';
import { POST as postReport } from '@/app/api/reports/route';
import PodcastShowPage from '@/app/podcast/[handle]/show/[id]/page';
import { GET as getMeShows } from '@/app/api/me/shows/route';

const VIEWER = { did: 'did:plc:listener', handle: 'listener.bsky.social' };
const params = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  mockGetCurrentUser.mockResolvedValue(VIEWER);
  // clearAllMocks() keeps implementations, so pin both space lookups to a
  // missing show unless a test says otherwise.
  mockGetSpaceById.mockResolvedValue(null);
  mockGetSpaceBySlug.mockResolvedValue(null);
  mockIsBlocked.mockResolvedValue(false);
  mockCanJoin.mockResolvedValue(true);
});

describe('existence oracles left for viewers who fail the access gate (#758)', () => {
  it('remind and follow answer 404, not 200, to a blocked viewer turning one off', async () => {
    mockGetSpaceById.mockResolvedValue(makeSpace());
    mockIsBlocked.mockResolvedValue(true);

    const remind = await postRemind(
      jsonRequest('POST', 'http://x/api/spaces/sp1/remind', { on: false }),
      params('sp1')
    );
    expect(remind.status).toBe(404);

    const follow = await postFollow(
      jsonRequest('POST', 'http://x/api/spaces/sp1/follow', { on: false }),
      params('sp1')
    );
    expect(follow.status).toBe(404);
  });

  it('answers 404, not 400, for a non-boolean on from a blocked viewer (same as a missing show)', async () => {
    mockIsBlocked.mockResolvedValue(true);

    const missing = await postRemind(
      jsonRequest('POST', 'http://x/api/spaces/nope/remind', { on: 'yes' }),
      params('nope')
    );
    expect(missing.status).toBe(404);

    mockGetSpaceById.mockResolvedValue(makeSpace());
    const existing = await postRemind(
      jsonRequest('POST', 'http://x/api/spaces/sp1/remind', { on: 'yes' }),
      params('sp1')
    );
    expect(existing.status).toBe(404);
  });

  it('remind and follow consume the body identically for a missing and a gated show (#783)', async () => {
    // A missing show...
    const missingRemindReq = jsonRequest('POST', 'http://x/api/spaces/nope/remind', { on: true });
    const missingRemindJson = vi.spyOn(missingRemindReq, 'json');
    const missingRemind = await postRemind(missingRemindReq, params('nope'));

    // ...and a gated show must consume the body the same way, so a stalled
    // body can never confirm the show exists.
    mockGetSpaceById.mockResolvedValue(makeSpace());
    mockIsBlocked.mockResolvedValue(true);
    const gatedRemindReq = jsonRequest('POST', 'http://x/api/spaces/sp1/remind', { on: true });
    const gatedRemindJson = vi.spyOn(gatedRemindReq, 'json');
    const gatedRemind = await postRemind(gatedRemindReq, params('sp1'));

    expect(missingRemindJson).toHaveBeenCalledTimes(1);
    expect(gatedRemindJson).toHaveBeenCalledTimes(1);
    expect(gatedRemind.status).toBe(missingRemind.status);
    expect(await gatedRemind.text()).toBe(await missingRemind.text());

    // ...and follow, the same way.
    const missingFollowReq = jsonRequest('POST', 'http://x/api/spaces/nope/follow', { on: true });
    const missingFollowJson = vi.spyOn(missingFollowReq, 'json');
    const missingFollow = await postFollow(missingFollowReq, params('nope'));

    const gatedFollowReq = jsonRequest('POST', 'http://x/api/spaces/sp1/follow', { on: true });
    const gatedFollowJson = vi.spyOn(gatedFollowReq, 'json');
    const gatedFollow = await postFollow(gatedFollowReq, params('sp1'));

    expect(missingFollowJson).toHaveBeenCalledTimes(1);
    expect(gatedFollowJson).toHaveBeenCalledTimes(1);
    expect(gatedFollow.status).toBe(missingFollow.status);
    expect(await gatedFollow.text()).toBe(await missingFollow.text());
  });

  it('remind and follow answer the same 400 to a missing and a gated show for an unparseable body (#783)', async () => {
    // An unparseable body must be indistinguishable too: a missing show and a
    // gated show both answer 400, so a malformed body can never confirm the
    // show exists either. This pins the #758 invariant for the malformed-body
    // path, which the well-formed-body test above does not cover.
    const missingRemind = await postRemind(
      new NextRequest('http://x/api/spaces/nope/remind', {
        method: 'POST',
        body: '{not valid json',
        headers: { 'content-type': 'application/json' },
      }),
      params('nope')
    );
    expect(missingRemind.status).toBe(400);

    mockGetSpaceById.mockResolvedValue(makeSpace());
    mockIsBlocked.mockResolvedValue(true);
    const gatedRemind = await postRemind(
      new NextRequest('http://x/api/spaces/sp1/remind', {
        method: 'POST',
        body: '{not valid json',
        headers: { 'content-type': 'application/json' },
      }),
      params('sp1')
    );
    expect(gatedRemind.status).toBe(missingRemind.status);
    expect(await gatedRemind.text()).toBe(await missingRemind.text());

    // ...and follow, the same way.
    const missingFollow = await postFollow(
      new NextRequest('http://x/api/spaces/nope/follow', {
        method: 'POST',
        body: '{not valid json',
        headers: { 'content-type': 'application/json' },
      }),
      params('nope')
    );
    const gatedFollow = await postFollow(
      new NextRequest('http://x/api/spaces/sp1/follow', {
        method: 'POST',
        body: '{not valid json',
        headers: { 'content-type': 'application/json' },
      }),
      params('sp1')
    );
    expect(missingFollow.status).toBe(400);
    expect(gatedFollow.status).toBe(missingFollow.status);
    expect(await gatedFollow.text()).toBe(await missingFollow.text());
  });

  it('recording answers 404, not 403, to a non-host', async () => {
    mockResolveSpaceForUser.mockResolvedValue({ space: makeSpace(), isHost: false });

    const get = await getRecording(
      jsonRequest('GET', 'http://x/api/spaces/sp1/recording'),
      params('sp1')
    );
    expect(get.status).toBe(404);

    const post = await postRecording(
      jsonRequest('POST', 'http://x/api/spaces/sp1/recording'),
      params('sp1')
    );
    expect(post.status).toBe(404);
  });

  it('reports answers 404, not 403, to a non-host', async () => {
    mockGetSpaceById.mockResolvedValue(makeSpace());
    const res = await postReport(
      jsonRequest('POST', 'http://x/api/reports', {
        spaceId: 'sp1',
        targetIdentity: 'did:plc:speaker',
        reason: 'bad behavior',
      })
    );
    expect(res.status).toBe(404);
  });

  it('me/shows does not expose the title or on-air state of a show the caller can no longer access', async () => {
    const gone = makeSpace({ id: 'sp-inv', audience: 'invited', isLive: true, title: 'Secret Show' });
    mockGetSpaceById.mockResolvedValue(gone);
    mockCanJoin.mockResolvedValue(false); // no longer invited
    mockGetJoinedShows.mockResolvedValue([
      {
        sessionId: 's1',
        role: 'speaker',
        joinedAt: new Date('2026-01-01T00:00:00Z'),
        stageSeconds: 5,
        space: {
          id: 'sp-inv',
          title: 'Secret Show',
          status: 'live',
          isLive: true,
          tags: [],
          host: {
            did: 'did:plc:host',
            handle: 'host.bsky.social',
            displayName: 'Host',
            avatarUrl: null,
          },
        },
      },
    ]);

    const res = await getMeShows(jsonRequest('GET', 'http://x/api/me/shows'));
    const body = (await res.json()) as {
      joined: Array<{ space: { id: string; title?: string; isLive?: boolean } }>;
    };
    const entry = body.joined.find((j) => j.space.id === 'sp-inv');
    const hidden =
      !entry || (entry.space.title === undefined && entry.space.isLive === undefined);
    expect(hidden, 'an inaccessible show must not expose its title or on-air state').toBe(true);
  });
});

describe('gated and missing shows cost the caller the same D1 round trips (#790)', () => {
  // A response-time existence oracle: a gated show must not cost the caller
  // more D1 round trips than a missing one, or the response time itself
  // confirms the show exists (issue #790).
  const d1Queries = () =>
    mockGetSpaceById.mock.calls.length +
    mockGetSpaceBySlug.mock.calls.length +
    mockIsBlocked.mock.calls.length +
    mockCanJoin.mock.calls.length;

  it('gated and missing shows cost the same number of D1 queries (timing oracle)', async () => {
    // A gated show must not cost the caller more D1 round trips than a
    // missing one, or the response time itself confirms the show exists.
    // A missing show: the two lookups and nothing else.
    const missing = await postRemind(
      jsonRequest('POST', 'http://x/api/spaces/nope/remind', { on: true }),
      params('nope')
    );
    expect(missing.status).toBe(404);
    const missingQueries = d1Queries();

    // A gated show must cost the caller the same number of round trips.
    vi.clearAllMocks();
    mockGetSpaceById.mockResolvedValue(makeSpace({ audience: 'invited' }));
    mockCanJoin.mockResolvedValue(false);
    const gated = await postRemind(
      jsonRequest('POST', 'http://x/api/spaces/sp1/remind', { on: true }),
      params('sp1')
    );
    expect(gated.status).toBe(404);
    const gatedQueries = d1Queries();

    expect(gatedQueries).toBe(missingQueries);
  });

  it('gated and missing shows cost the same number of D1 queries on follow', async () => {
    const missing = await postFollow(
      jsonRequest('POST', 'http://x/api/spaces/nope/follow', { on: true }),
      params('nope')
    );
    expect(missing.status).toBe(404);
    const missingQueries = d1Queries();

    vi.clearAllMocks();
    mockGetSpaceById.mockResolvedValue(makeSpace({ audience: 'invited' }));
    mockCanJoin.mockResolvedValue(false);
    const gated = await postFollow(
      jsonRequest('POST', 'http://x/api/spaces/sp1/follow', { on: true }),
      params('sp1')
    );
    expect(gated.status).toBe(404);
    expect(d1Queries()).toBe(missingQueries);
  });

  it('a blocked viewer pays the same D1 cost for a gated and a missing show', async () => {
    // A blocked viewer's gate is cheaper (the block check short-circuits the
    // audience gate); a missing show must cost them the same.
    mockIsBlocked.mockResolvedValue(true);

    const missing = await postRemind(
      jsonRequest('POST', 'http://x/api/spaces/nope/remind', { on: true }),
      params('nope')
    );
    expect(missing.status).toBe(404);
    const missingQueries = d1Queries();

    vi.clearAllMocks();
    mockIsBlocked.mockResolvedValue(true);
    mockGetSpaceById.mockResolvedValue(makeSpace({ audience: 'invited' }));
    const gated = await postRemind(
      jsonRequest('POST', 'http://x/api/spaces/sp1/remind', { on: true }),
      params('sp1')
    );
    expect(gated.status).toBe(404);
    expect(d1Queries()).toBe(missingQueries);
  });

  it.each([
    ['GET /api/spaces/[id]', (id: string) =>
      getSpaceById(jsonRequest('GET', `http://x/api/spaces/${id}`), params(id))],
    ['POST /api/spaces/[id]/reactions', (id: string) =>
      postReactions(jsonRequest('POST', `http://x/api/spaces/${id}/reactions`), params(id))],
    ['POST /api/spaces/[id]/shares', (id: string) =>
      postShares(jsonRequest('POST', `http://x/api/spaces/${id}/shares`), params(id))],
    ['GET /api/spaces/[id]/stage', (id: string) =>
      getStage(jsonRequest('GET', `http://x/api/spaces/${id}/stage`), params(id))],
  ])('gated and missing shows cost the same on %s', async (_label, call) => {
    const missing = await call('nope');
    expect(missing.status).toBe(404);
    const missingQueries = d1Queries();

    vi.clearAllMocks();
    mockGetSpaceById.mockResolvedValue(makeSpace({ audience: 'invited' }));
    mockCanJoin.mockResolvedValue(false);
    const gated = await call('sp1');
    expect(gated.status).toBe(404);
    expect(d1Queries()).toBe(missingQueries);
  });
});

describe('the podcast page 404s with its feed (issue #885)', () => {
  const renderPage = (id = 'sp1') =>
    PodcastShowPage({ params: Promise.resolve({ handle: 'alice.bsky.social', id }) });

  it('404s for an unknown show', async () => {
    mockGetSpaceById.mockResolvedValue(null);
    await expect(renderPage()).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('404s when the show has not turned its feed on', async () => {
    mockGetSpaceById.mockResolvedValue(makeSpace({ podcastFeedEnabled: false }));
    await expect(renderPage()).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('404s a restricted show even with its feed on (issue #679)', async () => {
    mockGetSpaceById.mockResolvedValue(makeSpace({ podcastFeedEnabled: true, audience: 'invited' }));
    await expect(renderPage()).rejects.toThrow('NEXT_NOT_FOUND');
  });
});
