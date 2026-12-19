// tests/lib/recording.test.ts
//
// Recording service on the Prisma model API: row mapping (D1 hands back
// strings for dates), podcast publishing and the expiry sweep.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  create: vi.fn(),
  findFirst: vi.fn(),
  findMany: vi.fn(),
  findUnique: vi.fn(),
  update: vi.fn(),
  updateMany: vi.fn(),
  delete: vi.fn(),
  deleteMany: vi.fn(),
  queryRaw: vi.fn(),
  spaceFindMany: vi.fn(),
  spaceFindUnique: vi.fn(),
  speakerCreate: vi.fn(),
  speakerFindMany: vi.fn(),
  deleteObject: vi.fn(async () => true),
  getObjectSize: vi.fn(async () => 1234),
  getSignedDownloadUrl: vi.fn(async () => 'https://signed.example/file'),
  retractRecordingLabels: vi.fn(async () => {}),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    $queryRaw: m.queryRaw,
    recording: {
      create: m.create,
      findFirst: m.findFirst,
      findMany: m.findMany,
      findUnique: m.findUnique,
      update: m.update,
      updateMany: m.updateMany,
      delete: m.delete,
      deleteMany: m.deleteMany,
    },
    speakerTimelineEvent: {
      create: m.speakerCreate,
      findMany: m.speakerFindMany,
    },
    space: {
      findMany: m.spaceFindMany,
      findUnique: m.spaceFindUnique,
    },
  },
}));

vi.mock('@/lib/storage', () => ({
  deleteObject: m.deleteObject,
  getObjectSize: m.getObjectSize,
  getSignedDownloadUrl: m.getSignedDownloadUrl,
  getStorageConfig: () => ({ bucket: 'rabble-dev-recordings' }),
}));

// deleteRecording retracts a recording's topic labels (issue #1057); stub it so
// these tests can assert the delete/retract ordering without a labeler.
vi.mock('@/lib/show-labels', () => ({
  retractRecordingLabels: m.retractRecordingLabels,
}));

import {
  buildRecordingKey,
  completeRecording,
  createRecording,
  deleteRecording,
  deleteRecordingObjects,
  expireOldRecordings,
  getAvailableRecordingsForSpaces,
  getHostShowPodcasts,
  getPodcastHosts,
  getPublishedEpisodesForFollowedHosts,
  getPublishedEpisodesForHost,
  getPublishedEpisodesForSpace,
  getRecordingById,
  getSpacesWithOwnPodcastFeeds,
  getSpeakerTimeline,
  listRecordingObjectsForSpace,
  RecordingStateError,
  recordSpeakerTimelineEvent,
  setRecordingPublished,
  setRecordingTopics,
  toPublicRecording,
} from '@/lib/recording';

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rec1',
    spaceId: 'sp1',
    egressId: 'eg1',
    status: 'available',
    startedAt: '2026-11-01T10:00:00.000Z',
    endedAt: '2026-11-01T11:00:00.000Z',
    expiresAt: '2026-12-01T10:00:00.000Z',
    s3Key: 'recordings/space-sp1-1.mp4',
    s3Bucket: 'rabble-dev-recordings',
    contentType: 'video/mp4',
    sizeBytes: 1234,
    downloadUrl: null,
    hostDid: 'did:plc:host',
    published: 0,
    publishedAt: null,
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T11:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('buildRecordingKey', () => {
  it('sanitises the room name and appends the timestamp', () => {
    expect(buildRecordingKey('space/evil', new Date(5))).toBe('recordings/space_evil-5.mp4');
  });
});

describe('row mapping', () => {
  it('coerces string dates and numeric booleans from D1', async () => {
    m.findUnique.mockResolvedValueOnce(row({ published: 1, publishedAt: '2026-11-02T00:00:00.000Z' }));
    const rec = await getRecordingById('rec1');
    expect(rec?.startedAt).toBeInstanceOf(Date);
    expect(rec?.published).toBe(true);
    expect(rec?.publishedAt?.toISOString()).toBe('2026-11-02T00:00:00.000Z');
    const pub = toPublicRecording(rec!);
    expect(pub.startedAt).toBe('2026-11-01T10:00:00.000Z');
    expect(pub.published).toBe(true);
  });
});

describe('getAvailableRecordingsForSpaces', () => {
  it('returns an empty map without querying for no spaces', async () => {
    await expect(getAvailableRecordingsForSpaces([])).resolves.toEqual(new Map());
    expect(m.findMany).not.toHaveBeenCalled();
  });

  it('asks for available recordings and published episodes, newest first', async () => {
    m.findMany.mockResolvedValueOnce([
      row({ id: 'rec-new', startedAt: '2026-12-01T10:00:00.000Z' }),
      row({ id: 'rec-old', startedAt: '2026-11-01T10:00:00.000Z' }),
    ]);
    const out = await getAvailableRecordingsForSpaces(['sp1', 'sp2']);
    expect(m.findMany).toHaveBeenCalledWith({
      where: {
        spaceId: { in: ['sp1', 'sp2'] },
        OR: [{ status: 'available' }, { published: true }],
      },
      orderBy: { startedAt: 'desc' },
    });
    const rows = out.get('sp1') ?? [];
    expect(rows.map((r) => r.id)).toEqual(['rec-new', 'rec-old']);
  });

  it('groups rows by space, keeping newest first within each', async () => {
    m.findMany.mockResolvedValueOnce([
      row({ id: 'b2', startedAt: '2026-12-02T10:00:00.000Z' }),
      row({ id: 'a2', spaceId: 'sp2', startedAt: '2026-12-01T10:00:00.000Z' }),
      row({ id: 'b1', startedAt: '2026-11-01T10:00:00.000Z' }),
      row({ id: 'a1', spaceId: 'sp2', startedAt: '2026-10-01T10:00:00.000Z' }),
    ]);
    const out = await getAvailableRecordingsForSpaces(['sp1', 'sp2']);
    expect(out.get('sp1')?.map((r) => r.id)).toEqual(['b2', 'b1']);
    expect(out.get('sp2')?.map((r) => r.id)).toEqual(['a2', 'a1']);
  });
});

describe('createRecording', () => {
  it('inserts a starting row with the default bucket and 30-day expiry', async () => {
    const now = new Date('2026-11-01T10:00:00Z');
    m.create.mockImplementationOnce(async ({ data }: { data: Record<string, unknown> }) =>
      row({ ...data, id: 'new', status: 'starting', published: false })
    );
    const rec = await createRecording({
      spaceId: 'sp1',
      hostDid: 'did:plc:host',
      egressId: 'eg9',
      s3Key: 'recordings/x.mp4',
      contentType: 'video/mp4',
      now,
    });
    expect(rec.status).toBe('starting');
    expect(rec.s3Bucket).toBe('rabble-dev-recordings');
    const data = m.create.mock.calls[0][0].data;
    expect(data.expiresAt.getTime() - now.getTime()).toBe(30 * 24 * 60 * 60 * 1000);
  });
});

describe('completeRecording', () => {
  it('completes a starting recording and claims the finalize atomically', async () => {
    m.findUnique
      .mockResolvedValueOnce(row({ status: 'starting' }))
      .mockResolvedValueOnce(row({ status: 'available' }));
    m.updateMany.mockResolvedValueOnce({ count: 1 });
    const rec = await completeRecording('eg1');
    expect(rec?.status).toBe('available');
    // The finalize is claimed with an atomic conditional update, not an
    // unconditional write, so a redelivered webhook cannot re-finalize it.
    expect(m.updateMany).toHaveBeenCalledWith({
      where: { egressId: 'eg1', status: 'starting' },
      data: expect.objectContaining({ status: 'available' }),
    });
  });

  it('is a no-op when the row is already settled (redelivered webhook)', async () => {
    m.findUnique.mockResolvedValueOnce(row({ status: 'available' }));
    const rec = await completeRecording('eg1');
    expect(rec).toBeNull();
    expect(m.updateMany).not.toHaveBeenCalled();
  });

  it('returns null when it loses the atomic claim to a concurrent delivery', async () => {
    m.findUnique.mockResolvedValueOnce(row({ status: 'starting' }));
    m.updateMany.mockResolvedValueOnce({ count: 0 });
    const rec = await completeRecording('eg1');
    expect(rec).toBeNull();
  });
});

describe('setRecordingPublished', () => {
  it('publishes an available recording and stamps publishedAt once', async () => {
    const now = new Date('2026-11-03T00:00:00Z');
    m.findUnique.mockResolvedValueOnce(row());
    m.update.mockImplementationOnce(async ({ data }: { data: Record<string, unknown> }) =>
      row({ ...data })
    );
    const rec = await setRecordingPublished('rec1', true, now);
    expect(rec?.published).toBe(true);
    expect(m.update).toHaveBeenCalledWith({
      where: { id: 'rec1' },
      data: { published: true, publishedAt: now },
    });
  });

  it('unpublishing clears publishedAt', async () => {
    m.findUnique.mockResolvedValueOnce(row({ published: 1, publishedAt: '2026-11-02T00:00:00.000Z' }));
    m.update.mockImplementationOnce(async ({ data }: { data: Record<string, unknown> }) => row(data));
    const rec = await setRecordingPublished('rec1', false);
    expect(rec?.published).toBe(false);
    expect(m.update.mock.calls[0][0].data).toEqual({ published: false, publishedAt: null });
  });

  it('refuses to publish a recording that is not available', async () => {
    m.findUnique.mockResolvedValueOnce(row({ status: 'starting' }));
    await expect(setRecordingPublished('rec1', true)).rejects.toBeInstanceOf(RecordingStateError);
    expect(m.update).not.toHaveBeenCalled();
  });

  it('returns null for an unknown recording', async () => {
    m.findUnique.mockResolvedValueOnce(null);
    expect(await setRecordingPublished('nope', true)).toBeNull();
  });
});

describe('getPublishedEpisodesForHost', () => {
  it('returns recordings with their station details', async () => {
    m.findMany.mockResolvedValueOnce([
      {
        ...row({ published: 1 }),
        space: { id: 'sp1', title: 'Friday jams', description: null, tags: [{ tag: 'Music' }] },
      },
    ]);
    const episodes = await getPublishedEpisodesForHost('did:plc:host');
    expect(episodes).toHaveLength(1);
    expect(episodes[0].space).toEqual({
      id: 'sp1',
      title: 'Friday jams',
      description: null,
      tags: ['Music'],
    });
    expect(episodes[0].recording.published).toBe(true);
    expect(m.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          hostDid: 'did:plc:host',
          published: true,
          status: 'available',
          space: { audience: 'public' },
        },
      })
    );
  });
});

describe('getHostShowPodcasts', () => {
  it('groups episodes by show, newest first, with resolved podcast values', async () => {
    m.findMany.mockResolvedValueOnce([
      { ...row({ published: 1, startedAt: '2025-02-01T00:00:00Z' }), space: { id: 'sp1', title: 'Show A', description: null, tags: [] } },
      { ...row({ published: 1, startedAt: '2025-01-10T00:00:00Z' }), space: { id: 'sp1', title: 'Show A', description: null, tags: [] } },
      { ...row({ published: 1, startedAt: '2025-01-15T00:00:00Z' }), space: { id: 'sp2', title: 'Show B', description: null, tags: [] } },
    ]);
    m.spaceFindMany.mockResolvedValueOnce([
      { id: 'sp1', title: 'Show A', description: null, podcastFeedEnabled: true, podcastTitle: null, podcastDescription: null, podcastArtKey: null, host: { handle: 'alice.bsky.social', displayName: 'Alice' }, tags: [] },
      { id: 'sp2', title: 'Show B', description: null, podcastFeedEnabled: false, podcastTitle: null, podcastDescription: null, podcastArtKey: null, host: { handle: 'alice.bsky.social', displayName: 'Alice' }, tags: [] },
    ]);

    const cards = await getHostShowPodcasts('did:plc:host', 'https://rabble.rodeo');

    // Newest episode first: sp1 (Feb) before sp2 (Jan).
    expect(cards.map((c) => c.spaceId)).toEqual(['sp1', 'sp2']);
    expect(cards[0]).toMatchObject({
      spaceId: 'sp1',
      episodeCount: 2,
      latestAt: '2025-02-01T00:00:00.000Z',
      title: 'Show A — Alice on Rabble Radio',
      artUrl: 'https://rabble.rodeo/podcast/alice.bsky.social/show/sp1/artwork',
      pageUrl: 'https://rabble.rodeo/podcast/alice.bsky.social/show/sp1',
    });
    // A show without its own feed has no page URL (the client falls back to /show/<id>).
    expect(cards[1].spaceId).toBe('sp2');
    expect(cards[1].episodeCount).toBe(1);
    expect(cards[1].pageUrl).toBeNull();
    expect(m.spaceFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['sp1', 'sp2'] } } })
    );
  });

  it('returns nothing without querying spaces when there are no published episodes', async () => {
    m.findMany.mockResolvedValueOnce([]);
    const cards = await getHostShowPodcasts('did:plc:host', 'https://rabble.rodeo');
    expect(cards).toEqual([]);
    expect(m.spaceFindMany).not.toHaveBeenCalled();
  });
});

describe('getPublishedEpisodesForSpace', () => {
  it('scopes the query to one show', async () => {
    m.findMany.mockResolvedValueOnce([
      {
        ...row({ published: 1 }),
        space: { id: 'sp1', title: 'Friday jams', description: null, tags: [{ tag: 'Music' }] },
      },
    ]);
    const episodes = await getPublishedEpisodesForSpace('sp1');
    expect(episodes).toHaveLength(1);
    expect(episodes[0].space.id).toBe('sp1');
    expect(m.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          spaceId: 'sp1',
          published: true,
          status: 'available',
          space: { audience: 'public' },
        },
      })
    );
  });
});

describe('getPublishedEpisodesForFollowedHosts', () => {
  it('unions published episodes across every followed host', async () => {
    m.findMany.mockResolvedValueOnce([
      {
        ...row({ published: 1, hostDid: 'did:plc:h1' }),
        space: { id: 'sp1', title: 'Friday jams', description: null, tags: [{ tag: 'Music' }] },
      },
    ]);
    const episodes = await getPublishedEpisodesForFollowedHosts(['did:plc:h1', 'did:plc:h2']);
    expect(episodes).toHaveLength(1);
    expect(m.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          hostDid: { in: ['did:plc:h1', 'did:plc:h2'] },
          published: true,
          status: 'available',
          space: { audience: 'public' },
        },
        take: 300,
      })
    );
  });

  it('skips the query entirely when the listener follows no one', async () => {
    const episodes = await getPublishedEpisodesForFollowedHosts([]);
    expect(episodes).toEqual([]);
    expect(m.findMany).not.toHaveBeenCalled();
  });

  it('chunks a listener following more than BIND_CHUNK_SIZE hosts, merging and re-sorting the result (issue #355)', async () => {
    // Bluesky-follow import has no cap (issue #240), so an active account's
    // HostFollow count routinely crosses D1's 98-bind-parameter limit;
    // spreading the whole list into one `in:` filter 500s /api/me with
    // Prisma's P2029 ("query parameter limit...exceeded") the instant it
    // does, reading as signed out everywhere (#355).
    const hostDids = Array.from({ length: 120 }, (_, i) => `did:plc:h${i}`);
    m.findMany
      .mockResolvedValueOnce([
        {
          ...row({ hostDid: 'did:plc:h1', published: 1, startedAt: '2026-11-01T10:00:00.000Z' }),
          space: { id: 'sp-older', title: 'Older', description: null, tags: [] },
        },
      ])
      .mockResolvedValueOnce([
        {
          ...row({ hostDid: 'did:plc:h99', published: 1, startedAt: '2026-11-05T10:00:00.000Z' }),
          space: { id: 'sp-newer', title: 'Newer', description: null, tags: [] },
        },
      ]);

    const episodes = await getPublishedEpisodesForFollowedHosts(hostDids);

    expect(m.findMany).toHaveBeenCalledTimes(2);
    const batches = m.findMany.mock.calls.map((call) => (call[0] as { where: { hostDid: { in: string[] } } }).where.hostDid.in);
    expect(batches[0]).toHaveLength(90);
    expect(batches[1]).toHaveLength(30);
    expect(batches.flat()).toEqual(hostDids);
    // Merged across both chunks and re-sorted newest first, not left in
    // per-chunk order.
    expect(episodes.map((e) => e.space.id)).toEqual(['sp-newer', 'sp-older']);
  });
});

describe('getPodcastHosts', () => {
  it('returns one entry per host with a published episode', async () => {
    m.findMany.mockResolvedValueOnce([
      { space: { host: { handle: 'alice.bsky.social' } } },
      { space: { host: { handle: 'bob.bsky.social' } } },
    ]);
    const hosts = await getPodcastHosts();
    expect(hosts).toEqual([{ handle: 'alice.bsky.social' }, { handle: 'bob.bsky.social' }]);
    expect(m.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          published: true,
          status: 'available',
          space: { audience: 'public' },
        },
        distinct: ['hostDid'],
      })
    );
  });
});

describe('getSpacesWithOwnPodcastFeeds', () => {
  it('returns shows with the feed flag on and a published episode', async () => {
    m.spaceFindMany.mockResolvedValueOnce([
      { id: 'sp1', host: { handle: 'alice.bsky.social' } },
    ]);
    const shows = await getSpacesWithOwnPodcastFeeds();
    expect(shows).toEqual([{ id: 'sp1', handle: 'alice.bsky.social' }]);
    expect(m.spaceFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          podcastFeedEnabled: true,
          audience: 'public',
          recordings: { some: { published: true, status: 'available' } },
        },
      })
    );
  });
});

describe('expireOldRecordings', () => {
  it('deletes the object and marks unpublished rows expired', async () => {
    m.findMany.mockResolvedValueOnce([row()]);
    const n = await expireOldRecordings(new Date('2027-01-01T00:00:00Z'));
    expect(n).toBe(1);
    expect(m.deleteObject).toHaveBeenCalledWith('recordings/space-sp1-1.mp4', 'rabble-dev-recordings');
    expect(m.update).toHaveBeenCalledWith({
      where: { id: 'rec1' },
      data: { status: 'expired', downloadUrl: null },
    });
    // Published episodes are excluded by the query itself.
    expect(m.findMany.mock.calls[0][0].where.published).toBe(false);
  });
});

describe('deleteRecording', () => {
  it('deletes the S3 object and the row', async () => {
    m.findUnique.mockResolvedValueOnce(row());
    m.queryRaw.mockResolvedValueOnce([row()]);
    const deleted = await deleteRecording('rec1');
    expect(deleted?.id).toBe('rec1');
    expect(m.deleteObject).toHaveBeenCalledWith('recordings/space-sp1-1.mp4', 'rabble-dev-recordings');
    // The row is removed by a DELETE ... RETURNING so the retraction can use
    // the row exactly as it was at delete time (issue #1087).
    const [sql, ...bound] = m.queryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    expect(sql.join('')).toContain('DELETE FROM "Recording"');
    expect(sql.join('')).toContain('RETURNING');
    expect(bound).toEqual(['rec1']);
  });

  it('still deletes the row when the S3 object is already gone', async () => {
    m.findUnique.mockResolvedValueOnce(row());
    m.deleteObject.mockResolvedValueOnce(false);
    m.queryRaw.mockResolvedValueOnce([row()]);
    await deleteRecording('rec1');
    expect(m.queryRaw).toHaveBeenCalledTimes(1);
  });

  it('returns null for an unknown recording', async () => {
    m.findUnique.mockResolvedValueOnce(null);
    expect(await deleteRecording('nope')).toBeNull();
    expect(m.queryRaw).not.toHaveBeenCalled();
  });

  it('refuses a recording whose egress is still running', async () => {
    m.findUnique.mockResolvedValue(row({ status: 'starting' }));
    let caught: unknown;
    try {
      await deleteRecording('rec1');
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RecordingStateError);
    expect((caught as RecordingStateError).code).toBe('in_progress');
    expect(m.deleteObject).not.toHaveBeenCalled();
    expect(m.queryRaw).not.toHaveBeenCalled();
  });

  it('deletes each row before retracting its labels, so overlapping deletes cannot strand a label (issue #1057)', async () => {
    // Two recordings in the same space sharing a topic: the overlap that used
    // to strand the show-record/rollup label when both retracted before either
    // row was gone.
    m.findUnique.mockImplementation(({ where }) =>
      Promise.resolve(row({ id: where.id }))
    );
    m.queryRaw.mockImplementation(async () => [row()]);

    await deleteRecording('recA');
    await deleteRecording('recB');

    // Each delete must remove its row BEFORE retracting its labels, so the
    // "still carries" checks see the post-delete state and a concurrently
    // deleted sibling is already gone. Take the last two calls of each so the
    // assertion holds even if the global call counter was not reset.
    const dels = m.queryRaw.mock.invocationCallOrder;
    const rets = m.retractRecordingLabels.mock.invocationCallOrder;
    const [delA, delB] = [dels[dels.length - 2], dels[dels.length - 1]];
    const [retA, retB] = [rets[rets.length - 2], rets[rets.length - 1]];
    expect(delA).toBeLessThan(retA);
    expect(delB).toBeLessThan(retB);
    // recA's row is gone before recB is retracted, so recB's "still carries"
    // check no longer sees recA.
    expect(delA).toBeLessThan(retB);
  });

  it('captures the calendar event URI before deleting the row, so the retraction survives a concurrent show delete (issue #1068)', async () => {
    const calendarUri = 'at://did:plc:host/community.lexicon.calendar.event/sp1';
    m.findUnique.mockResolvedValueOnce(row());
    m.spaceFindUnique.mockResolvedValueOnce({ calendarEventUri: calendarUri });
    m.queryRaw.mockResolvedValueOnce([row()]);

    await deleteRecording('rec1');

    // The space row is read BEFORE the recording row is deleted...
    const spaceRead = m.spaceFindUnique.mock.invocationCallOrder[0];
    const del = m.queryRaw.mock.invocationCallOrder[0];
    const retract = m.retractRecordingLabels.mock.invocationCallOrder[0];
    expect(spaceRead).toBeLessThan(del);
    expect(del).toBeLessThan(retract);
    // ...and the captured URI reaches the retraction, which runs after the
    // row is gone and may find the space row deleted by a concurrent show
    // delete.
    expect(m.retractRecordingLabels).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'rec1',
        calendarEventUri: calendarUri,
      })
    );
  });

  it('retracts the topics the row held when it was removed, even if they were stored after the initial read (issue #1087)', async () => {
    // The read at the top of deleteRecording predates the classification...
    m.findUnique.mockResolvedValueOnce(row());
    // ...which stores its topics before the delete runs. The DELETE ...
    // RETURNING hands back the row as it was at delete time, topics included.
    m.queryRaw.mockResolvedValueOnce([row({ topics: '["music","gaming"]' })]);

    await deleteRecording('rec1');

    expect(m.retractRecordingLabels).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'rec1',
        topics: ['music', 'gaming'],
      })
    );
  });

  it('still retracts from the top-of-function read when a concurrent cascade removed the row first (issue #1087)', async () => {
    // A concurrent show delete can cascade this row away before our DELETE runs,
    // so RETURNING comes back empty. The delete is still a successful no-op and
    // the retraction runs on the row captured at the top of the function.
    m.findUnique.mockResolvedValueOnce(row());
    m.queryRaw.mockResolvedValueOnce([]);

    const deleted = await deleteRecording('rec1');

    expect(deleted?.id).toBe('rec1');
    expect(m.retractRecordingLabels).toHaveBeenCalledTimes(1);
    expect(m.retractRecordingLabels).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'rec1' })
    );
  });
});

describe('listRecordingObjectsForSpace', () => {
  it('returns the S3 location of every recording for the space', async () => {
    m.findMany.mockResolvedValueOnce([
      row({ id: 'rec1', s3Key: 'recordings/a.mp4' }),
      row({ id: 'rec2', s3Key: 'recordings/b.mp4' }),
    ]);
    const refs = await listRecordingObjectsForSpace('sp1');
    expect(m.findMany).toHaveBeenCalledWith({ where: { spaceId: 'sp1' } });
    expect(refs).toEqual([
      { s3Key: 'recordings/a.mp4', s3Bucket: 'rabble-dev-recordings' },
      { s3Key: 'recordings/b.mp4', s3Bucket: 'rabble-dev-recordings' },
    ]);
    expect(m.deleteObject).not.toHaveBeenCalled();
  });

  it('returns an empty list for a space with no recordings', async () => {
    m.findMany.mockResolvedValueOnce([]);
    expect(await listRecordingObjectsForSpace('sp1')).toEqual([]);
  });
});

describe('deleteRecordingObjects', () => {
  it('best-effort deletes every given object and its transcripts', async () => {
    await deleteRecordingObjects([
      { s3Key: 'recordings/a.mp4', s3Bucket: 'b1' },
      { s3Key: 'recordings/b.mp4', s3Bucket: 'b2' },
    ]);
    // Each recording's audio and its derivative transcripts are both removed.
    expect(m.deleteObject).toHaveBeenCalledWith('recordings/a.mp4', 'b1');
    expect(m.deleteObject).toHaveBeenCalledWith(
      'recordings/a.mp4.transcript.json',
      'b1'
    );
    expect(m.deleteObject).toHaveBeenCalledWith(
      'recordings/a.mp4.transcript.vtt',
      'b1'
    );
    expect(m.deleteObject).toHaveBeenCalledWith('recordings/b.mp4', 'b2');
    expect(m.deleteObject).toHaveBeenCalledWith(
      'recordings/b.mp4.transcript.json',
      'b2'
    );
    expect(m.deleteObject).toHaveBeenCalledWith(
      'recordings/b.mp4.transcript.vtt',
      'b2'
    );
  });

  it('keeps going when one object is already gone', async () => {
    m.deleteObject.mockResolvedValueOnce(false);
    await deleteRecordingObjects([
      { s3Key: 'recordings/a.mp4', s3Bucket: 'b1' },
      { s3Key: 'recordings/b.mp4', s3Bucket: 'b2' },
    ]);
    // Two recordings -> six objects (audio + JSON transcript + VTT each).
    expect(m.deleteObject).toHaveBeenCalledTimes(6);
  });
});

describe('setRecordingTopics', () => {
  it('stores the classified slugs as a JSON array on the row', async () => {
    m.findUnique.mockResolvedValueOnce(row());
    m.update.mockResolvedValueOnce(row({ topics: '["music","gaming"]' }));
    const updated = await setRecordingTopics('rec1', ['music', 'gaming']);
    expect(m.update).toHaveBeenCalledWith({
      where: { id: 'rec1' },
      data: { topics: '["music","gaming"]' },
    });
    expect(updated?.topics).toEqual(['music', 'gaming']);
  });

  it('stores an empty array for a classified-but-empty result', async () => {
    m.findUnique.mockResolvedValueOnce(row());
    m.update.mockResolvedValueOnce(row({ topics: '[]' }));
    const updated = await setRecordingTopics('rec1', []);
    expect(m.update).toHaveBeenCalledWith({
      where: { id: 'rec1' },
      data: { topics: '[]' },
    });
    expect(updated?.topics).toEqual([]);
  });

  it('returns null when the recording does not exist', async () => {
    m.findUnique.mockResolvedValueOnce(null);
    await expect(setRecordingTopics('missing', ['music'])).resolves.toBeNull();
    expect(m.update).not.toHaveBeenCalled();
  });
});

describe('topics row mapping', () => {
  it('parses the stored JSON array of slugs', async () => {
    m.findUnique.mockResolvedValueOnce(
      row({ topics: '["science-technology","music"]' })
    );
    const rec = await getRecordingById('rec1');
    expect(rec?.topics).toEqual(['science-technology', 'music']);
  });

  it('treats a null or malformed topics column as empty', async () => {
    m.findUnique.mockResolvedValueOnce(row({ topics: null }));
    expect((await getRecordingById('rec1'))?.topics).toEqual([]);

    m.findUnique.mockResolvedValueOnce(row({ topics: 'not-json' }));
    expect((await getRecordingById('rec1'))?.topics).toEqual([]);
  });
});

describe('speaker timeline (issue #1030)', () => {
  it('appends an event stamped with the server clock', async () => {
    const at = new Date('2026-01-01T12:00:00.000Z');
    const t = await recordSpeakerTimelineEvent('rec1', ['did:plc:a', 'did:plc:b'], at);

    expect(t).toBe(at.getTime());
    expect(m.speakerCreate).toHaveBeenCalledWith({
      data: {
        recordingId: 'rec1',
        timeMs: BigInt(at.getTime()),
        speakers: '["did:plc:a","did:plc:b"]',
      },
    });
  });

  it('reads the timeline back oldest-first and parses the speaker list', async () => {
    m.speakerFindMany.mockResolvedValueOnce([
      { timeMs: BigInt(2000), speakers: '["did:plc:b"]' },
      { timeMs: BigInt(1000), speakers: '["did:plc:a"]' },
    ]);

    const timeline = await getSpeakerTimeline('rec1');

    // The query asks the DB to order by timeMs; the mapping is identity.
    expect(m.speakerFindMany).toHaveBeenCalledWith({
      where: { recordingId: 'rec1' },
      orderBy: { timeMs: 'asc' },
    });
    expect(timeline).toEqual([
      { timeMs: 2000, speakers: ['did:plc:b'] },
      { timeMs: 1000, speakers: ['did:plc:a'] },
    ]);
  });

  it('tolerates a malformed speakers column', async () => {
    m.speakerFindMany.mockResolvedValueOnce([
      { timeMs: BigInt(1000), speakers: 'not-json' },
      { timeMs: BigInt(2000), speakers: '["did:plc:a", "oops", 42]' },
    ]);

    const timeline = await getSpeakerTimeline('rec1');
    expect(timeline[0].speakers).toEqual([]);
    // Non-string entries are dropped; the rest are kept as-is.
    expect(timeline[1].speakers).toEqual(['did:plc:a', 'oops']);
  });
});
