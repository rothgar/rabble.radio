// tests/lib/space-extras.test.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicSpace } from '@/types';

const m = vi.hoisted(() => ({
  getLatestAvailableRecordings: vi.fn(),
  getAvailableRecordingsForSpaces: vi.fn(),
  getRemindedSpaceIds: vi.fn(),
  getFollowedHostDids: vi.fn(),
  getFollowedSpaceIds: vi.fn(),
  getFollowedDids: vi.fn(),
  getPresentIdentities: vi.fn(),
  getTunedInCounts: vi.fn(),
  getCumulativeCounts: vi.fn(),
  getUsersByDid: vi.fn(),
  listActiveSpeakersForSpaces: vi.fn(),
  planBadgesFor: vi.fn(),
}));

vi.mock('@/lib/recording', async () => {
  const actual = await vi.importActual<typeof import('@/lib/recording')>('@/lib/recording');
  return {
    ...actual,
    getLatestAvailableRecordings: m.getLatestAvailableRecordings,
    getAvailableRecordingsForSpaces: m.getAvailableRecordingsForSpaces,
  };
});
vi.mock('@/lib/reminders', () => ({ getRemindedSpaceIds: m.getRemindedSpaceIds }));
vi.mock('@/lib/host-follows', () => ({ getFollowedHostDids: m.getFollowedHostDids }));
vi.mock('@/lib/show-follows', () => ({ getFollowedSpaceIds: m.getFollowedSpaceIds }));
vi.mock('@/lib/follows', () => ({ getFollowedDids: m.getFollowedDids, getPresentIdentities: m.getPresentIdentities }));
vi.mock('@/lib/metrics', () => ({ getTunedInCounts: m.getTunedInCounts, getCumulativeCounts: m.getCumulativeCounts }));
vi.mock('@/lib/users', () => ({ getUsersByDid: m.getUsersByDid }));
vi.mock('@/lib/stage', () => ({ listActiveSpeakersForSpaces: m.listActiveSpeakersForSpaces }));
vi.mock('@/lib/plans', () => ({ planBadgesFor: m.planBadgesFor }));
vi.mock('@/lib/db', () => ({ prisma: {} }));
vi.mock('@/lib/storage', () => ({
  deleteObject: vi.fn(),
  getObjectSize: vi.fn(),
  getSignedDownloadUrl: vi.fn(),
  getStorageConfig: vi.fn(() => ({ bucket: 'b' })),
}));
// recording.ts pulls this in for the publish/unpublish audioUrl sync, which
// this test doesn't exercise; mock it out rather than its whole transitive
// chain (cohosts -> weekly-show-limit -> plans).
vi.mock('@/lib/recording-pds', () => ({ syncSharedRecordAudioUrl: vi.fn() }));

import { attachPlanBadges, decoratePublicSpaces, toPublicReplay } from '@/lib/space-extras';
import type { PublicHost } from '@/types';

function space(overrides: Partial<PublicSpace>): PublicSpace {
  return {
    id: 'sp1', slug: 'sp1', title: 'T', description: null, isLive: false, status: 'active',
    scheduledAt: null, expiresAt: null, listenerCount: 0, speakerCount: 0, reactionCount: 0,
    tunedInCount: 0, likeCount: 0, sessionCount: 0, totalListeners: 0, hostedSeconds: 0, lastLiveAt: null,
    tags: [], createdAt: '', updatedAt: '', shareableUrl: '',
    host: { did: 'did:h', handle: 'h', displayName: null, avatarUrl: null, planBadge: null },
    onStageHosts: [{ did: 'did:h', handle: 'h', displayName: null, avatarUrl: null, planBadge: null }],
    replay: null, reminded: false, isNamedShow: false, podcastFeedEnabled: false, podcastFeedUrl: null, tipsEnabled: false,
    ...overrides,
  };
}

const rec = {
  id: 'rec1', spaceId: 'sp1', egressId: 'e', status: 'available' as const,
  startedAt: new Date('2026-11-07T00:00:00Z'), endedAt: new Date('2026-11-07T00:40:30Z'),
  expiresAt: new Date('2026-12-07T00:00:00Z'), s3Key: 'k', s3Bucket: 'b', contentType: 'audio/mp4',
  sizeBytes: 1234, downloadUrl: null, hostDid: 'did:h', published: false, publishedAt: null,
  pdsUploadStatus: null, pdsBlobCid: null, pdsSharedRecordUri: null, pdsRecordUri: null,
  pdsUploadError: null,
  transcripts: [], transcriptError: null, transcriptAttempts: 0, topics: [],
  createdAt: new Date(), updatedAt: new Date(),
};

beforeEach(() => {
  vi.clearAllMocks();
  m.getLatestAvailableRecordings.mockResolvedValue(new Map());
  m.getAvailableRecordingsForSpaces.mockResolvedValue(new Map());
  m.getRemindedSpaceIds.mockResolvedValue(new Set());
  m.getFollowedHostDids.mockResolvedValue(new Set());
  m.getFollowedSpaceIds.mockResolvedValue(new Set());
  m.getFollowedDids.mockResolvedValue(new Set());
  m.getPresentIdentities.mockResolvedValue(new Map());
  m.getTunedInCounts.mockResolvedValue(new Map());
  m.getCumulativeCounts.mockResolvedValue(new Map());
  m.getUsersByDid.mockResolvedValue([]);
  m.listActiveSpeakersForSpaces.mockResolvedValue(new Map());
  m.planBadgesFor.mockResolvedValue(new Map());
});

describe('toPublicReplay', () => {
  it('builds the stable audio URL and duration', () => {
    expect(toPublicReplay(rec)).toEqual({
      recordingId: 'rec1',
      audioUrl: '/api/recordings/rec1/audio',
      contentType: 'audio/mp4',
      startedAt: '2026-11-07T00:00:00.000Z',
      endedAt: '2026-11-07T00:40:30.000Z',
      durationSeconds: 2430,
      sizeBytes: 1234,
    });
  });
});

describe('decoratePublicSpaces', () => {
  it('attaches replays to off-air shows and reminders for the viewer', async () => {
    m.getLatestAvailableRecordings.mockResolvedValue(new Map([['sp1', rec]]));
    m.getRemindedSpaceIds.mockResolvedValue(new Set(['sp2']));
    const out = await decoratePublicSpaces(
      [space({ id: 'sp1' }), space({ id: 'sp2', status: 'scheduled' }), space({ id: 'sp3', isLive: true, status: 'live' })],
      'did:v'
    );
    expect(m.getLatestAvailableRecordings).toHaveBeenCalledWith(['sp1', 'sp2']);
    expect(m.getRemindedSpaceIds).toHaveBeenCalledWith('did:v', ['sp1', 'sp2', 'sp3']);
    expect(out[0].replay?.recordingId).toBe('rec1');
    expect(out[1].replay).toBeNull();
    expect(out[1].reminded).toBe(true);
    expect(out[2].replay).toBeNull();
  });

  it('still returns the rows when a lookup throws', async () => {
    m.getLatestAvailableRecordings.mockImplementation(() => {
      throw new Error('boom');
    });
    const out = await decoratePublicSpaces([space({})], null);
    expect(out).toHaveLength(1);
    expect(out[0].replay).toBeNull();
  });

  it('skips lookups for an empty list', async () => {
    expect(await decoratePublicSpaces([], 'did:v')).toEqual([]);
    expect(m.getLatestAvailableRecordings).not.toHaveBeenCalled();
  });

  it('attaches the full recording list only when asked for (issue #965)', async () => {
    m.getAvailableRecordingsForSpaces.mockResolvedValue(new Map([['sp1', [rec]]]));
    const out = await decoratePublicSpaces(
      [space({ id: 'sp1' }), space({ id: 'sp2' })],
      'did:v',
      { withRecordings: true }
    );
    expect(m.getAvailableRecordingsForSpaces).toHaveBeenCalledWith(['sp1', 'sp2']);
    expect(out[0].recordings).toEqual([
      {
        recordingId: 'rec1',
        audioUrl: '/api/recordings/rec1/audio',
        contentType: 'audio/mp4',
        startedAt: '2026-11-07T00:00:00.000Z',
        endedAt: '2026-11-07T00:40:30.000Z',
        durationSeconds: 2430,
        sizeBytes: 1234,
        published: false,
      },
    ]);
    expect(out[1].recordings).toEqual([]);
  });

  it('keeps list payloads lean: no recordings lookup or field by default', async () => {
    const out = await decoratePublicSpaces([space({ id: 'sp1' })], 'did:v');
    expect(m.getAvailableRecordingsForSpaces).not.toHaveBeenCalled();
    expect('recordings' in out[0]).toBe(false);
  });

  it('still decorates when the recording list lookup fails', async () => {
    m.getAvailableRecordingsForSpaces.mockRejectedValue(new Error('boom'));
    const out = await decoratePublicSpaces([space({ id: 'sp1' })], 'did:v', { withRecordings: true });
    expect(out[0].recordings).toEqual([]);
    expect(out[0].replay).toBeNull();
  });

  it('marks followed hosts and followed people in live rooms for signed-in viewers', async () => {
    m.getFollowedDids.mockResolvedValue(new Set(['did:h', 'did:friend']));
    m.getPresentIdentities.mockResolvedValue(new Map([['sp2', ['did:friend', 'did:stranger', 'did:v']]]));
    m.getUsersByDid.mockResolvedValue([{ did: 'did:friend', handle: 'friend.test', displayName: 'Friend', avatarUrl: null }]);
    const out = await decoratePublicSpaces(
      [space({ id: 'sp1' }), space({ id: 'sp2', isLive: true, status: 'live', host: { did: 'did:other', handle: 'o', displayName: null, avatarUrl: null, planBadge: null } })],
      'did:v'
    );
    expect(m.getPresentIdentities).toHaveBeenCalledWith(['sp2']);
    expect(out[0].hostFollowed).toBe(true);
    expect(out[0].followedInRoom).toEqual([]);
    expect(out[1].hostFollowed).toBe(false);
    expect(out[1].followedInRoom).toEqual([
      { did: 'did:friend', handle: 'friend.test', displayName: 'Friend', avatarUrl: null, planBadge: null, isSupporter: false },
    ]);
  });

  it('marks hosts the viewer is subscribed to (notify on any show)', async () => {
    m.getFollowedHostDids.mockResolvedValue(new Set(['did:h']));
    const out = await decoratePublicSpaces(
      [
        space({ id: 'sp1', host: { did: 'did:h', handle: 'h', displayName: null, avatarUrl: null, planBadge: null } }),
        space({ id: 'sp2', host: { did: 'did:other', handle: 'o', displayName: null, avatarUrl: null, planBadge: null } }),
      ],
      'did:v'
    );
    expect(m.getFollowedHostDids).toHaveBeenCalledWith('did:v', ['did:h', 'did:other']);
    expect(out[0].hostSubscribed).toBe(true);
    expect(out[1].hostSubscribed).toBe(false);
  });

  it('adds no social fields for anonymous viewers', async () => {
    const out = await decoratePublicSpaces([space({})], null);
    expect(m.getFollowedDids).not.toHaveBeenCalled();
    expect('hostFollowed' in out[0]).toBe(false);
    expect(out[0].hostSubscribed).toBe(false);
    expect(out[0].showFollowed).toBe(false);
  });

  it('marks shows the viewer follows by name', async () => {
    m.getFollowedSpaceIds.mockResolvedValue(new Set(['sp1']));
    const out = await decoratePublicSpaces([space({ id: 'sp1' }), space({ id: 'sp2' })], 'did:v');
    expect(m.getFollowedSpaceIds).toHaveBeenCalledWith('did:v', ['sp1', 'sp2']);
    expect(out[0].showFollowed).toBe(true);
    expect(out[1].showFollowed).toBe(false);
  });

  it('overlays the cumulative tuned-in count for live shows only', async () => {
    m.getTunedInCounts.mockResolvedValue(new Map([['sp2', 7]]));
    const out = await decoratePublicSpaces(
      [space({ id: 'sp1', listenerCount: 4, tunedInCount: 4 }), space({ id: 'sp2', isLive: true, status: 'live', listenerCount: 3, tunedInCount: 3 })],
      null
    );
    expect(m.getTunedInCounts).toHaveBeenCalledWith(['sp2']);
    expect(out[0].tunedInCount).toBe(4);
    expect(out[1].tunedInCount).toBe(7);
  });

  it('falls back to the live occupancy count when the lookup throws or omits a show', async () => {
    m.getTunedInCounts.mockImplementation(() => {
      throw new Error('boom');
    });
    const out = await decoratePublicSpaces([space({ id: 'sp2', isLive: true, status: 'live', listenerCount: 3, tunedInCount: 3 })], null);
    expect(out[0].tunedInCount).toBe(3);
  });

  it('skips the tuned-in lookup when nothing is live', async () => {
    await decoratePublicSpaces([space({ id: 'sp1' })], null);
    expect(m.getTunedInCounts).not.toHaveBeenCalled();
  });

  it('attaches cumulative hosts/audience for every show, live or not (issue #458)', async () => {
    m.getCumulativeCounts.mockResolvedValue(
      new Map([
        ['sp1', { hostsCount: 2, audienceCount: 9 }],
        ['sp2', { hostsCount: 1, audienceCount: 0 }],
      ])
    );
    const out = await decoratePublicSpaces(
      [space({ id: 'sp1' }), space({ id: 'sp2', isLive: true, status: 'live' })],
      null
    );
    expect(m.getCumulativeCounts).toHaveBeenCalledWith([
      { id: 'sp1', hostDid: 'did:h' },
      { id: 'sp2', hostDid: 'did:h' },
    ]);
    expect(out[0]).toMatchObject({ hostsCount: 2, audienceCount: 9 });
    expect(out[1]).toMatchObject({ hostsCount: 1, audienceCount: 0 });
  });

  it('defaults hosts/audience to zero when the lookup throws or omits a show', async () => {
    m.getCumulativeCounts.mockImplementation(() => {
      throw new Error('boom');
    });
    const out = await decoratePublicSpaces([space({ id: 'sp1' })], null);
    expect(out[0]).toMatchObject({ hostsCount: 0, audienceCount: 0 });
  });

  it('is just the host when a show is off air, even with stale stage rows', async () => {
    m.listActiveSpeakersForSpaces.mockResolvedValue(new Map([['sp1', ['did:stale']]]));
    const out = await decoratePublicSpaces([space({ id: 'sp1' })], null);
    expect(m.listActiveSpeakersForSpaces).not.toHaveBeenCalled();
    expect(out[0].onStageHosts).toEqual([
      { did: 'did:h', handle: 'h', displayName: null, avatarUrl: null, planBadge: null },
    ]);
  });

  it('adds live on-stage speakers after the host, capped at 4, deduped', async () => {
    m.listActiveSpeakersForSpaces.mockResolvedValue(
      new Map([['sp1', ['did:a', 'did:b', 'did:a', 'did:c', 'did:d', 'did:h']]])
    );
    m.getUsersByDid.mockResolvedValue([
      { did: 'did:a', handle: 'a', displayName: 'A', avatarUrl: null },
      { did: 'did:b', handle: 'b', displayName: 'B', avatarUrl: null },
      { did: 'did:c', handle: 'c', displayName: 'C', avatarUrl: null },
      { did: 'did:d', handle: 'd', displayName: 'D', avatarUrl: null },
    ]);
    const out = await decoratePublicSpaces([space({ id: 'sp1', isLive: true, status: 'live' })], null);
    expect(m.listActiveSpeakersForSpaces).toHaveBeenCalledWith(['sp1']);
    expect(m.getUsersByDid).toHaveBeenCalledWith(expect.arrayContaining(['did:a', 'did:b', 'did:c', 'did:d']));
    expect(out[0].onStageHosts).toEqual([
      { did: 'did:h', handle: 'h', displayName: null, avatarUrl: null, planBadge: null },
      { did: 'did:a', handle: 'a', displayName: 'A', avatarUrl: null, planBadge: null, isSupporter: false },
      { did: 'did:b', handle: 'b', displayName: 'B', avatarUrl: null, planBadge: null, isSupporter: false },
      { did: 'did:c', handle: 'c', displayName: 'C', avatarUrl: null, planBadge: null, isSupporter: false },
    ]);
  });
});


// Issue #585: attachPlanBadges is what every space payload that doesn't
// decorate (create, patch, go live) goes through, so it has to ring the
// host, the stage and the people you follow in the room alike.
describe('attachPlanBadges', () => {
  const ringed = (h: Partial<PublicHost>): PublicHost => ({
    did: 'did:x', handle: 'x', displayName: null, avatarUrl: null, planBadge: null, ...h,
  });

  it('rings the host, the stage and the room in one lookup', async () => {
    m.planBadgesFor.mockResolvedValue(
      new Map([
        ['did:h', 'producer'],
        ['did:a', 'dj'],
        ['did:friend', 'dj'],
      ])
    );
    const [out] = await attachPlanBadges([
      space({
        id: 'sp1',
        onStageHosts: [ringed({ did: 'did:h', handle: 'h' }), ringed({ did: 'did:a', handle: 'a' })],
        followedInRoom: [ringed({ did: 'did:friend', handle: 'friend' })],
      }),
    ]);
    expect(out.host.planBadge).toBe('producer');
    expect(out.onStageHosts?.map((h) => h.planBadge)).toEqual(['producer', 'dj']);
    expect(out.followedInRoom?.map((h) => h.planBadge)).toEqual(['dj']);
    expect(m.planBadgesFor).toHaveBeenCalledTimes(1);
  });

  it('leaves everyone unringed when the lookup fails, rather than failing the payload', async () => {
    m.planBadgesFor.mockRejectedValue(new Error('d1 is down'));
    const [out] = await attachPlanBadges([space({ id: 'sp1' })]);
    expect(out.host.planBadge).toBeNull();
  });

  it('does nothing at all for an empty list', async () => {
    await expect(attachPlanBadges([])).resolves.toEqual([]);
    expect(m.planBadgesFor).not.toHaveBeenCalled();
  });
});
