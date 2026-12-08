// tests/security/existence-oracle.test.ts
//
// Repro for issue #758: a signed-in viewer who fails the access gate must not
// be able to tell that a show exists. These routes still let a blocked or
// uninvited viewer distinguish "show exists" from "show does not exist":
//
//   - POST /api/spaces/[id]/remind and /follow answer 200 to { on: false }
//     (and 400 to a non-boolean on) where a missing show answers 404
//   - GET/POST /api/spaces/[id]/recording and POST /api/reports answer 403
//     to a non-host where a missing show answers 404
//   - GET /api/me/shows still returns the title and on-air state of shows
//     the caller can no longer access

import { describe, it, expect, vi, beforeEach } from 'vitest';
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
}));
vi.mock('@/lib/audience', () => ({
  canJoinRestrictedSpace: mockCanJoin,
  isRestrictedAudience: (audience: string) => audience !== 'public',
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
vi.mock('@/lib/plans', () => ({
  planBadgesFor: vi.fn(async () => new Map()),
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
import { GET as getRecording, POST as postRecording } from '@/app/api/spaces/[id]/recording/route';
import { POST as postReport } from '@/app/api/reports/route';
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
