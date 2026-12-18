// tests/lib/spaces.test.ts
//
// Exercises the spaces service functions against a mocked Prisma client.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const {
  mockUserFindUnique,
  mockSpaceCreate,
  mockSpaceFindFirst,
  mockSpaceFindMany,
  mockSpaceFindUnique,
  mockSpaceUpdate,
  mockSpaceUpdateMany,
  mockRecordingFindMany,
} = vi.hoisted(() => ({
  mockUserFindUnique: vi.fn(),
  mockSpaceCreate: vi.fn(),
  mockSpaceFindFirst: vi.fn(),
  mockSpaceFindMany: vi.fn(),
  mockSpaceFindUnique: vi.fn(),
  mockSpaceUpdate: vi.fn(),
  mockSpaceUpdateMany: vi.fn(),
  mockRecordingFindMany: vi.fn(async (): Promise<{ spaceId: string; topics: string }[]> => []),
}));

const { mockEndShowSession } = vi.hoisted(() => ({
  mockEndShowSession: vi.fn(async () => undefined),
}));

const { mockTipsEnabled } = vi.hoisted(() => ({
  mockTipsEnabled: vi.fn(() => false),
}));

vi.mock('@/lib/payments', () => ({
  tipsEnabled: mockTipsEnabled,
}));

vi.mock('@/lib/metrics', () => ({
  startShowSession: vi.fn(async () => undefined),
  endShowSession: mockEndShowSession,
  recordJoin: vi.fn(async () => undefined),
  recordLeave: vi.fn(async () => undefined),
  recordStageChange: vi.fn(async () => undefined),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    user: {
      findUnique: mockUserFindUnique,
    },
    space: {
      create: mockSpaceCreate,
      findFirst: mockSpaceFindFirst,
      findMany: mockSpaceFindMany,
      findUnique: mockSpaceFindUnique,
      update: mockSpaceUpdate,
      updateMany: mockSpaceUpdateMany,
    },
    recording: {
      findMany: mockRecordingFindMany,
    },
  },
}));

const {
  mockGetRoomParticipantSummary,
  mockRoomNameForSpace,
} = vi.hoisted(() => ({
  mockGetRoomParticipantSummary: vi.fn(),
  mockRoomNameForSpace: vi.fn(),
}));

vi.mock('@/lib/livekit', () => ({
  getRoomParticipantSummary: mockGetRoomParticipantSummary,
  roomNameForSpace: mockRoomNameForSpace,
}));

import {
  buildSpaceSlug,
  claimHost,
  ClaimHostError,
  clearLiveIfNoOpenSession,
  createSpace,
  defaultShowTitle,
  findDefaultHostedSpace,
  getHostedSpaces,
  isDefaultShowTitle,
  reopenSpace,
  resolvePodcastCustomization,
  setSpaceLive,
  updateSpace,
  expireStaleSpaces,
  getSpaces,
  getSpaceById,
  getSpaceBySlug,
  getSpacesForHost,
  getSpacesForUser,
  generateSlugSuffix,
  isSpaceVisible,
  searchSpaces,
  setCalendarEvent,
  showSavesToPds,
  toPublicHost,
  toPublicSpace,
  PDS_UPLOADS_ENABLED,
  SPACE_STATUS,
  ACTIVE_SPACE_TTL_MS,
  EMPTY_SPACE_TTL_MS,
  SYSTEM_HOST_SPACE_TTL_MS,
  UNREADABLE_SPACE_TTL_MS,
  type SpaceModel,
} from '@/lib/spaces';
import { SYSTEM_HOST_DID } from '@/lib/system-host';

const HOST_DID = 'did:plc:host123';

function makeHost(overrides: Record<string, unknown> = {}) {
  return {
    id: 'u1',
    did: HOST_DID,
    handle: 'alice.bsky.social',
    displayName: 'Alice',
    avatarUrl: null,
    createdAt: new Date('2025-01-01T00:00:00Z'),
    updatedAt: new Date('2025-01-01T00:00:00Z'),
    ...overrides,
  };
}

function makeSpaceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sp1',
    slug: 'my-room-abc12345',
    title: 'My room',
    description: null,
    hostId: HOST_DID,
    isLive: false,
    listenerCount: 0,
    speakerCount: 0,
    reactionCount: 0,
    createdAt: new Date('2025-01-02T00:00:00Z'),
    updatedAt: new Date('2025-01-02T00:00:00Z'),
    host: makeHost(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetRoomParticipantSummary.mockResolvedValue({ speakers: 0, listeners: 0 });
  mockRoomNameForSpace.mockImplementation((id: string) => `space-${id}`);
});

describe('buildSpaceSlug', () => {
  it('slugifies a title and appends a suffix', () => {
    const slug = buildSpaceSlug('Hello, World!', 'xyz12345');
    expect(slug).toBe('hello-world-xyz12345');
  });

  it('handles unicode characters', () => {
    const slug = buildSpaceSlug('Café discussions', 'abc12345');
    expect(slug).toBe('cafe-discussions-abc12345');
  });

  it('falls back to just a suffix when title has no slug chars', () => {
    const slug = buildSpaceSlug('!!!', 'abc12345');
    expect(slug).toBe('abc12345');
  });

  it('generates a suffix of the requested length', () => {
    const suffix = generateSlugSuffix(4);
    expect(suffix).toMatch(/^[0-9a-z]{4}$/);
  });
});

describe('createSpace', () => {
  it('creates a space with a derived slug and trimmed description', async () => {
    mockUserFindUnique.mockResolvedValueOnce(makeHost());
    mockSpaceCreate.mockImplementationOnce(async ({ data }) =>
      makeSpaceRow({
        slug: data.slug,
        title: data.title,
        description: data.description,
      })
    );

    const space = await createSpace(
      {
        title: '  My new space  ',
        description: '  talking about things  ',
        hostId: HOST_DID,
      },
      { slugFactory: () => 'fixed-slug' }
    );

    expect(mockUserFindUnique).toHaveBeenCalledWith({
      where: { did: HOST_DID },
      select: { did: true },
    });
    expect(mockSpaceCreate).toHaveBeenCalledOnce();
    const args = mockSpaceCreate.mock.calls[0][0];
    expect(args.data).toMatchObject({
      slug: 'fixed-slug',
      title: 'My new space',
      description: 'talking about things',
      hostId: HOST_DID,
    });
    expect(space.title).toBe('My new space');
    expect(space.host.handle).toBe('alice.bsky.social');
  });

  it('stores null description when blank', async () => {
    mockUserFindUnique.mockResolvedValueOnce(makeHost());
    mockSpaceCreate.mockImplementationOnce(async ({ data }) =>
      makeSpaceRow({ slug: data.slug, description: data.description })
    );

    await createSpace(
      { title: 't', description: '   ', hostId: HOST_DID },
      { slugFactory: () => 'fixed-slug' }
    );
    const args = mockSpaceCreate.mock.calls[0][0];
    expect(args.data.description).toBeNull();
  });

  it('throws when title is empty', async () => {
    await expect(
      createSpace({ title: '   ', hostId: HOST_DID })
    ).rejects.toThrow(/title/i);
    expect(mockSpaceCreate).not.toHaveBeenCalled();
  });

  it('throws when host does not exist', async () => {
    mockUserFindUnique.mockResolvedValueOnce(null);
    await expect(
      createSpace({ title: 'hi', hostId: 'did:plc:missing' })
    ).rejects.toThrow(/host/i);
    expect(mockSpaceCreate).not.toHaveBeenCalled();
  });

  it('defaults isDefaultTitled to false, and passes it through when set', async () => {
    mockUserFindUnique.mockResolvedValue(makeHost());
    mockSpaceCreate.mockImplementation(async ({ data }) => makeSpaceRow({ title: data.title }));

    await createSpace(
      { title: 'Custom title', hostId: HOST_DID },
      { slugFactory: () => 'fixed-slug' }
    );
    expect(mockSpaceCreate.mock.calls[0][0].data.isDefaultTitled).toBe(false);

    await createSpace(
      { title: 'The Alice show', hostId: HOST_DID, isDefaultTitled: true },
      { slugFactory: () => 'fixed-slug' }
    );
    expect(mockSpaceCreate.mock.calls[1][0].data.isDefaultTitled).toBe(true);
  });

  it('gives a hostless placeholder (issue #265) the 2-hour TTL, not the 10-minute one', async () => {
    mockUserFindUnique.mockResolvedValueOnce(makeHost({ did: SYSTEM_HOST_DID }));
    mockSpaceCreate.mockImplementationOnce(async ({ data }) =>
      makeSpaceRow({ hostId: data.hostId, expiresAt: data.expiresAt })
    );
    const now = new Date('2025-01-02T00:00:00Z');

    await createSpace(
      { title: 'The big game', hostId: SYSTEM_HOST_DID },
      { slugFactory: () => 'fixed-slug', now: () => now }
    );

    const args = mockSpaceCreate.mock.calls[0][0];
    expect(args.data.expiresAt.getTime()).toBe(now.getTime() + SYSTEM_HOST_SPACE_TTL_MS);
  });
});

describe('getSpaces', () => {
  it('returns spaces ordered by createdAt desc with hosts', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([
      makeSpaceRow({ id: 'sp2' }),
      makeSpaceRow({ id: 'sp1' }),
    ]);
    const spaces = await getSpaces();
    expect(mockSpaceFindMany).toHaveBeenCalledWith({
      orderBy: { createdAt: 'desc' },
      include: { host: true, tags: { select: { tag: true } } },
    });
    expect(spaces).toHaveLength(2);
    expect(spaces[0].id).toBe('sp2');
  });
});

describe('getSpaceById / getSpaceBySlug', () => {
  it('getSpaceById returns space or null', async () => {
    mockSpaceFindUnique.mockResolvedValueOnce(makeSpaceRow());
    const a = await getSpaceById('sp1');
    expect(mockSpaceFindUnique).toHaveBeenCalledWith({
      where: { id: 'sp1' },
      include: { host: true, tags: { select: { tag: true } } },
    });
    expect(a?.id).toBe('sp1');

    mockSpaceFindUnique.mockResolvedValueOnce(null);
    const b = await getSpaceById('nope');
    expect(b).toBeNull();
  });

  it('getSpaceBySlug returns space or null', async () => {
    mockSpaceFindUnique.mockResolvedValueOnce(makeSpaceRow());
    const a = await getSpaceBySlug('my-room-abc12345');
    expect(mockSpaceFindUnique).toHaveBeenCalledWith({
      where: { slug: 'my-room-abc12345' },
      include: { host: true, tags: { select: { tag: true } } },
    });
    expect(a?.slug).toBe('my-room-abc12345');

    mockSpaceFindUnique.mockResolvedValueOnce(null);
    const b = await getSpaceBySlug('nope');
    expect(b).toBeNull();
  });
});

describe('getSpacesForUser', () => {
  it('excludes expired spaces from the host branch of the default list', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([]);
    await getSpacesForUser(HOST_DID, new Date('2025-01-02T00:00:00Z'));
    const where = mockSpaceFindMany.mock.calls[0][0].where;
    expect(where.OR[0]).toEqual({
      hostId: HOST_DID,
      status: { not: SPACE_STATUS.EXPIRED },
    });
  });

  it('requires a public audience for the non-hosted branch (issue #331)', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([]);
    await getSpacesForUser(HOST_DID, new Date('2025-01-02T00:00:00Z'));
    const where = mockSpaceFindMany.mock.calls[0][0].where;
    expect(where.OR[1].AND).toContainEqual({ audience: 'public' });
  });

  it('requires a public audience for the anonymous-viewer query (issue #331)', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([]);
    await getSpacesForUser(null, new Date('2025-01-02T00:00:00Z'));
    const where = mockSpaceFindMany.mock.calls[0][0].where;
    expect(where.AND).toContainEqual({ audience: 'public' });
  });
});

describe('getSpacesForHost (issue #680)', () => {
  it('shows the host every one of their own spaces, visibility aside', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([]);
    await getSpacesForHost(HOST_DID, HOST_DID, new Date('2025-01-02T00:00:00Z'));
    const where = mockSpaceFindMany.mock.calls[0][0].where;
    expect(where).toEqual({ hostId: HOST_DID });
  });

  it('restricts another viewer to what visibleSpacesWhere allows (issue #331)', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([]);
    await getSpacesForHost(HOST_DID, 'did:plc:someoneElse', new Date('2025-01-02T00:00:00Z'));
    const where = mockSpaceFindMany.mock.calls[0][0].where;
    expect(where.hostId).toBe(HOST_DID);
    expect(where.AND).toContainEqual({ audience: 'public' });
  });

  it('restricts an anonymous viewer the same way', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([]);
    await getSpacesForHost(HOST_DID, null, new Date('2025-01-02T00:00:00Z'));
    const where = mockSpaceFindMany.mock.calls[0][0].where;
    expect(where.hostId).toBe(HOST_DID);
    expect(where.AND).toContainEqual({ audience: 'public' });
  });
});

describe('isSpaceVisible (issue #331)', () => {
  function visibilityFixture(overrides: Record<string, unknown> = {}): SpaceModel {
    return {
      hostId: HOST_DID,
      status: SPACE_STATUS.LIVE,
      scheduledAt: null,
      expiresAt: null,
      audience: 'public',
      ...overrides,
    } as unknown as SpaceModel;
  }

  it('is visible to anyone while public and live', () => {
    const base = visibilityFixture();
    expect(isSpaceVisible(base, 'did:plc:someone-else')).toBe(true);
    expect(isSpaceVisible(base, null)).toBe(true);
  });

  it('is hidden from everyone but the host once restricted', () => {
    const restricted = visibilityFixture({ audience: 'invited' });
    expect(isSpaceVisible(restricted, 'did:plc:someone-else')).toBe(false);
    expect(isSpaceVisible(restricted, null)).toBe(false);
    expect(isSpaceVisible(restricted, HOST_DID)).toBe(true);
  });
});

describe('searchSpaces', () => {
  it('returns [] for a blank query without querying the database', async () => {
    const rows = await searchSpaces('   ', null);
    expect(rows).toEqual([]);
    expect(mockSpaceFindMany).not.toHaveBeenCalled();
  });

  it('matches a show title, case-insensitively', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([
      makeSpaceRow({ id: 'sp1', title: 'Ship It Friday' }),
      makeSpaceRow({ id: 'sp2', title: 'Book club' }),
    ]);
    const rows = await searchSpaces('friday', null);
    expect(rows.map((r) => r.id)).toEqual(['sp1']);
  });

  it('matches the description, host handle, host display name and tags', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([
      makeSpaceRow({ id: 'by-description', description: 'a chat about jazz' }),
      makeSpaceRow({ id: 'by-handle', host: makeHost({ handle: 'jazzhands.bsky.social' }) }),
      makeSpaceRow({ id: 'by-display-name', host: makeHost({ displayName: 'Jazz Radio' }) }),
      makeSpaceRow({ id: 'by-tag', tags: [{ tag: 'Jazz' }] }),
      makeSpaceRow({ id: 'no-match', title: 'Unrelated' }),
    ]);
    const rows = await searchSpaces('jazz', null);
    expect(rows.map((r) => r.id).sort()).toEqual(
      ['by-description', 'by-display-name', 'by-handle', 'by-tag'].sort()
    );
  });

  it('treats % and _ in the query as ordinary characters, not SQL wildcards', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([
      makeSpaceRow({ id: 'has-percent', title: '100% live' }),
      makeSpaceRow({ id: 'no-percent', title: 'Totally live' }),
    ]);
    const rows = await searchSpaces('100%', null);
    expect(rows.map((r) => r.id)).toEqual(['has-percent']);
  });

  it('passes the viewer through to getSpacesForUser so hidden shows stay hidden', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([]);
    await searchSpaces('anything', HOST_DID, { now: new Date('2025-01-02T00:00:00Z') });
    const where = mockSpaceFindMany.mock.calls[0][0].where;
    expect(where.OR[0]).toEqual({
      hostId: HOST_DID,
      status: { not: SPACE_STATUS.EXPIRED },
    });
  });

  it('excludes an off-air show from a blocked host, same as the home page\'s Popular section', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([
      makeSpaceRow({ id: 'off-air-blocked', title: 'Friday jazz', isLive: false, hostId: 'did:plc:blocked' }),
      makeSpaceRow({ id: 'off-air-unblocked', title: 'Friday jazz too', isLive: false, hostId: HOST_DID }),
    ]);
    const rows = await searchSpaces('friday', null, { blockedDids: new Set(['did:plc:blocked']) });
    expect(rows.map((r) => r.id)).toEqual(['off-air-unblocked']);
  });

  it('still surfaces a blocked host\'s show while it is live', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([
      makeSpaceRow({ id: 'live-blocked', title: 'Friday jazz', isLive: true, hostId: 'did:plc:blocked' }),
    ]);
    const rows = await searchSpaces('friday', null, { blockedDids: new Set(['did:plc:blocked']) });
    expect(rows.map((r) => r.id)).toEqual(['live-blocked']);
  });

  it('matches a show through an auto-classified topic label it has no manual tag for', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([
      makeSpaceRow({ id: 'topic-only', title: 'Late night rambling', tags: [] }),
      makeSpaceRow({ id: 'unrelated', title: 'Other show', tags: [] }),
    ]);
    mockRecordingFindMany.mockResolvedValueOnce([
      { spaceId: 'topic-only', topics: JSON.stringify(['gaming']) },
    ]);
    const rows = await searchSpaces('gaming', null);
    expect(rows.map((r) => r.id)).toEqual(['topic-only']);
  });

  it('does not match a topic label the host removed from the show', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([
      makeSpaceRow({
        id: 'excluded',
        title: 'Late night rambling',
        tags: [],
        excludedTopics: JSON.stringify(['gaming']),
      }),
    ]);
    mockRecordingFindMany.mockResolvedValueOnce([
      { spaceId: 'excluded', topics: JSON.stringify(['gaming']) },
    ]);
    const rows = await searchSpaces('gaming', null);
    expect(rows).toEqual([]);
  });
});

describe('expireStaleSpaces', () => {
  const NOW = new Date('2025-01-02T00:00:00Z');

  it('expires an empty active space empty for longer than the TTL', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([]); // no stale hostless placeholders (issue #265)
    mockSpaceUpdateMany.mockResolvedValueOnce({ count: 0 });
    const emptySince = new Date(NOW.getTime() - EMPTY_SPACE_TTL_MS - 1000);
    mockSpaceFindMany.mockResolvedValueOnce([
      { id: 'sp1', emptySince },
    ]);
    mockGetRoomParticipantSummary.mockResolvedValue({ speakers: 0, listeners: 0 });

    const count = await expireStaleSpaces(NOW);

    expect(count).toBe(1);
    expect(mockEndShowSession).toHaveBeenCalledWith({ spaceId: 'sp1' });
    expect(mockSpaceUpdate).toHaveBeenCalledWith({
      where: { id: 'sp1' },
      data: { isLive: false, status: SPACE_STATUS.EXPIRED },
    });
  });

  it('starts the empty countdown the first time a room is observed empty', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([]); // no stale hostless placeholders (issue #265)
    mockSpaceUpdateMany.mockResolvedValueOnce({ count: 0 });
    mockSpaceFindMany.mockResolvedValueOnce([
      { id: 'sp1', emptySince: null },
    ]);
    mockGetRoomParticipantSummary.mockResolvedValue({ speakers: 0, listeners: 0 });

    const count = await expireStaleSpaces(NOW);

    expect(count).toBe(0);
    expect(mockSpaceUpdate).toHaveBeenCalledWith({
      where: { id: 'sp1' },
      data: { emptySince: NOW },
    });
  });

  it('resets the countdown and records metrics when the room is occupied', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([]); // no stale hostless placeholders (issue #265)
    mockSpaceUpdateMany.mockResolvedValueOnce({ count: 0 });
    const emptySince = new Date(NOW.getTime() - EMPTY_SPACE_TTL_MS - 1000);
    mockSpaceFindMany.mockResolvedValueOnce([
      { id: 'sp1', emptySince },
    ]);
    mockGetRoomParticipantSummary.mockResolvedValue({ speakers: 2, listeners: 5 });

    const count = await expireStaleSpaces(NOW);

    expect(count).toBe(0);
    expect(mockSpaceUpdate).toHaveBeenCalledWith({
      where: { id: 'sp1' },
      data: {
        speakerCount: 2,
        listenerCount: 5,
        emptySince: null,
      },
    });
  });

  it('records occupancy metrics for an empty-but-not-yet-expired room', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([]); // no stale hostless placeholders (issue #265)
    mockSpaceUpdateMany.mockResolvedValueOnce({ count: 0 });
    mockSpaceFindMany.mockResolvedValueOnce([
      { id: 'sp1', emptySince: null },
    ]);
    mockGetRoomParticipantSummary.mockResolvedValue({ speakers: 1, listeners: 3 });

    await expireStaleSpaces(NOW);

    expect(mockSpaceUpdate).toHaveBeenCalledWith({
      where: { id: 'sp1' },
      data: { speakerCount: 1, listenerCount: 3, emptySince: null },
    });
  });

  it('fails safe and does not expire when LiveKit is unreachable', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([]); // no stale hostless placeholders (issue #265)
    mockSpaceUpdateMany.mockResolvedValueOnce({ count: 0 });
    const emptySince = new Date(NOW.getTime() - EMPTY_SPACE_TTL_MS - 1000);
    mockSpaceFindMany.mockResolvedValueOnce([
      { id: 'sp1', emptySince, updatedAt: new Date(NOW.getTime() - 60 * 60 * 1000) },
    ]);
    mockGetRoomParticipantSummary.mockResolvedValue(null);

    const count = await expireStaleSpaces(NOW);

    expect(count).toBe(0);
    expect(mockSpaceUpdate).not.toHaveBeenCalled();
  });

  it('expires a live show LiveKit has been unreadable for longer than UNREADABLE_SPACE_TTL_MS', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([]); // no stale hostless placeholders (issue #265)
    mockSpaceUpdateMany.mockResolvedValueOnce({ count: 0 });
    mockSpaceFindMany.mockResolvedValueOnce([
      {
        id: 'sp-stuck',
        emptySince: null,
        updatedAt: new Date(NOW.getTime() - UNREADABLE_SPACE_TTL_MS - 1000),
      },
    ]);
    mockGetRoomParticipantSummary.mockResolvedValue(null);

    const count = await expireStaleSpaces(NOW);

    expect(count).toBe(1);
    expect(mockEndShowSession).toHaveBeenCalledWith({ spaceId: 'sp-stuck' });
    expect(mockSpaceUpdate).toHaveBeenCalledWith({
      where: { id: 'sp-stuck' },
      data: { isLive: false, status: SPACE_STATUS.EXPIRED },
    });
  });

  it('ends a hostless placeholder (issue #265) past its 2-hour cap, live or not', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([
      { id: 'sp-active', status: SPACE_STATUS.ACTIVE },
      { id: 'sp-live', status: SPACE_STATUS.LIVE },
    ]);
    mockSpaceUpdateMany.mockResolvedValueOnce({ count: 1 }); // sp-active
    mockSpaceUpdateMany.mockResolvedValueOnce({ count: 1 }); // sp-live
    mockSpaceUpdateMany.mockResolvedValueOnce({ count: 0 }); // part-1 fallback
    mockSpaceFindMany.mockResolvedValueOnce([]); // excluded from the occupancy sweep

    const count = await expireStaleSpaces(NOW);

    expect(count).toBe(2);
    expect(mockEndShowSession).toHaveBeenCalledTimes(1);
    expect(mockEndShowSession).toHaveBeenCalledWith({ spaceId: 'sp-live' });
    expect(mockSpaceUpdateMany).toHaveBeenNthCalledWith(1, {
      where: { id: 'sp-active', hostId: SYSTEM_HOST_DID },
      data: { isLive: false, status: SPACE_STATUS.EXPIRED },
    });
    expect(mockSpaceUpdateMany).toHaveBeenNthCalledWith(2, {
      where: { id: 'sp-live', hostId: SYSTEM_HOST_DID },
      data: { isLive: false, status: SPACE_STATUS.EXPIRED },
    });
    expect(mockSpaceFindMany).toHaveBeenNthCalledWith(1, {
      where: {
        hostId: SYSTEM_HOST_DID,
        status: { in: [SPACE_STATUS.ACTIVE, SPACE_STATUS.LIVE] },
        expiresAt: { lt: NOW },
      },
      select: { id: true, status: true },
    });
    // The regular occupancy sweep never sees a system-hosted row.
    expect(mockSpaceFindMany).toHaveBeenNthCalledWith(2, {
      where: { status: { in: [SPACE_STATUS.ACTIVE, SPACE_STATUS.LIVE] }, hostId: { not: SYSTEM_HOST_DID } },
      select: { id: true, emptySince: true, updatedAt: true },
    });
  });

  it('skips a row claimed between the read and the sweep\'s own update (issue #265)', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([{ id: 'sp-claimed-midsweep', status: SPACE_STATUS.ACTIVE }]);
    // hostId no longer matches SYSTEM_HOST_DID by the time this runs: a claim won the race.
    mockSpaceUpdateMany.mockResolvedValueOnce({ count: 0 });
    mockSpaceUpdateMany.mockResolvedValueOnce({ count: 0 }); // part-1 fallback
    mockSpaceFindMany.mockResolvedValueOnce([]);

    const count = await expireStaleSpaces(NOW);

    expect(count).toBe(0);
    expect(mockEndShowSession).not.toHaveBeenCalled();
  });

  it('leaves a hostless placeholder alone before its cap, even empty and unread', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([]); // not past expiresAt yet
    mockSpaceUpdateMany.mockResolvedValueOnce({ count: 0 });
    mockSpaceFindMany.mockResolvedValueOnce([]);

    const count = await expireStaleSpaces(NOW);

    expect(count).toBe(0);
    expect(mockSpaceUpdate).not.toHaveBeenCalled();
  });

  // D1 answers an occasional write with a transient `D1_ERROR: internal
  // error` (prod, 2026-12-01: the hard-TTL updateMany below, on the first
  // cron tick after a deploy). That write is a conditional UPDATE, safe to
  // repeat, so one platform blip must not abort the whole sweep and skip the
  // occupancy pass for every room until the next tick.
  it('retries a transient D1 error on the hard-TTL write and still runs the occupancy pass', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([]); // no stale hostless placeholders
    mockSpaceUpdateMany.mockRejectedValueOnce(
      Object.assign(new Error('D1_ERROR: internal error; reference = 07h7betn8fccl36qlp0mv0m7'), {
        name: 'DriverAdapterError',
      })
    );
    mockSpaceUpdateMany.mockResolvedValueOnce({ count: 2 }); // the retry
    const emptySince = new Date(NOW.getTime() - EMPTY_SPACE_TTL_MS - 1000);
    mockSpaceFindMany.mockResolvedValueOnce([{ id: 'sp1', emptySince }]);
    mockGetRoomParticipantSummary.mockResolvedValue({ speakers: 0, listeners: 0 });

    try {
      await expect(expireStaleSpaces(NOW)).resolves.toBe(3);
      expect(mockSpaceUpdateMany).toHaveBeenCalledTimes(2);
    } finally {
      // Don't leave unconsumed Once values queued for the tests after this one.
      mockSpaceFindMany.mockReset();
      mockSpaceUpdateMany.mockReset();
    }
  });

  // The retry above only covers D1's own transient "internal error". A
  // different failure (a real constraint violation, a network error with no
  // D1 shape) must still abort the sweep rather than being retried and
  // swallowed — isTransientD1Error isn't exported, so this is the only way
  // to pin down its negative case.
  it('does not retry, and still rejects, on a non-transient error from the hard-TTL write', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([]); // no stale hostless placeholders
    mockSpaceUpdateMany.mockRejectedValueOnce(new Error('some other failure'));

    try {
      await expect(expireStaleSpaces(NOW)).rejects.toThrow('some other failure');
      expect(mockSpaceUpdateMany).toHaveBeenCalledTimes(1);
    } finally {
      mockSpaceFindMany.mockReset();
      mockSpaceUpdateMany.mockReset();
    }
  });
});

describe('setSpaceLive', () => {
  const NOW = new Date('2025-01-02T00:00:00Z');

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives a hostless placeholder (issue #265) a 2-hour cap while live, not no deadline', async () => {
    mockSpaceFindUnique.mockResolvedValueOnce({ hostId: SYSTEM_HOST_DID });
    mockSpaceUpdate.mockResolvedValueOnce(makeSpaceRow({ isLive: true, status: SPACE_STATUS.LIVE }));

    await setSpaceLive('sp1', true);

    expect(mockSpaceUpdate).toHaveBeenCalledWith({
      where: { id: 'sp1' },
      data: {
        isLive: true,
        status: SPACE_STATUS.LIVE,
        expiresAt: new Date(NOW.getTime() + SYSTEM_HOST_SPACE_TTL_MS),
        emptySince: null,
        liveGeneration: { increment: 1 },
      },
      include: { host: true, tags: { select: { tag: true } } },
    });
  });

  it('gives a hostless placeholder a 2-hour cap when it goes back off air, not the normal 24-hour one', async () => {
    mockSpaceFindUnique.mockResolvedValueOnce({ hostId: SYSTEM_HOST_DID });
    mockSpaceUpdate.mockResolvedValueOnce(makeSpaceRow({ isLive: false, status: SPACE_STATUS.ACTIVE }));

    await setSpaceLive('sp1', false);

    expect(mockSpaceUpdate).toHaveBeenCalledWith({
      where: { id: 'sp1' },
      data: {
        isLive: false,
        status: SPACE_STATUS.ACTIVE,
        expiresAt: new Date(NOW.getTime() + SYSTEM_HOST_SPACE_TTL_MS),
        emptySince: NOW,
        liveGeneration: { increment: 1 },
      },
      include: { host: true, tags: { select: { tag: true } } },
    });
  });

  it('leaves no deadline while a normally-hosted show is live', async () => {
    mockSpaceFindUnique.mockResolvedValueOnce({ hostId: HOST_DID });
    mockSpaceUpdate.mockResolvedValueOnce(makeSpaceRow({ isLive: true, status: SPACE_STATUS.LIVE }));

    await setSpaceLive('sp1', true);

    const args = mockSpaceUpdate.mock.calls[0][0];
    expect(args.data.expiresAt).toBeNull();
  });
});

describe('clearLiveIfNoOpenSession', () => {
  const NOW = new Date('2025-01-02T00:00:00Z');

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('clears a live, session-less Space with a single conditional UPDATE', async () => {
    // A normally-hosted space, so the normal (not system-host) TTL applies.
    mockSpaceFindUnique.mockResolvedValueOnce({ hostId: HOST_DID });
    mockSpaceUpdateMany.mockResolvedValueOnce({ count: 1 });

    const cleared = await clearLiveIfNoOpenSession('sp1');

    // The WHERE clause is the whole point of the fix (#776): it must match
    // only a row that is still live AND has no open session, so it can never
    // touch a Space a host's End is already closing (isLive already false) or
    // one that still has an open session. That is what lets it bump
    // liveGeneration only when it actually flips the row.
    expect(mockSpaceUpdateMany).toHaveBeenCalledWith({
      where: {
        id: 'sp1',
        isLive: true,
        sessions: { none: { endedAt: null } },
      },
      data: {
        isLive: false,
        status: SPACE_STATUS.ACTIVE,
        expiresAt: new Date(NOW.getTime() + ACTIVE_SPACE_TTL_MS),
        emptySince: NOW,
        liveGeneration: { increment: 1 },
      },
    });
    // It reports success only when a row was actually cleared.
    expect(cleared).toBe(true);
  });

  it('is a no-op (returns false, bumps nothing) when the conditional matches no row', async () => {
    // isLive already false, or an open session still exists: the WHERE clause
    // above matches nothing, so count is 0 and nothing — including
    // liveGeneration — is touched. That is the whole point of #776: a rider's
    // clear must not bump the generation and cancel a host's in-flight End.
    mockSpaceFindUnique.mockResolvedValueOnce({ hostId: HOST_DID });
    mockSpaceUpdateMany.mockResolvedValueOnce({ count: 0 });

    const cleared = await clearLiveIfNoOpenSession('sp1');

    expect(cleared).toBe(false);
    // Still the guarded conditional write, never an unconditional one.
    expect(mockSpaceUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          isLive: true,
          sessions: { none: { endedAt: null } },
        }),
      })
    );
  });

  it('uses the system-host TTL for a hostless placeholder', async () => {
    mockSpaceFindUnique.mockResolvedValueOnce({ hostId: SYSTEM_HOST_DID });
    mockSpaceUpdateMany.mockResolvedValueOnce({ count: 1 });

    await clearLiveIfNoOpenSession('sp1');

    const args = mockSpaceUpdateMany.mock.calls[0][0];
    expect(args.data.expiresAt).toEqual(new Date(NOW.getTime() + SYSTEM_HOST_SPACE_TTL_MS));
  });
});

describe('claimHost', () => {
  it('reassigns a hostless placeholder (issue #265) to the claimer', async () => {
    mockSpaceFindUnique.mockResolvedValueOnce(
      makeSpaceRow({ hostId: SYSTEM_HOST_DID, status: SPACE_STATUS.ACTIVE })
    );
    mockSpaceUpdateMany.mockResolvedValueOnce({ count: 1 });
    mockSpaceFindUnique.mockResolvedValueOnce(makeSpaceRow({ hostId: 'did:plc:claimer' }));

    const result = await claimHost('sp1', 'did:plc:claimer', new Date('2025-01-02T00:00:00Z'));

    expect(result.hostId).toBe('did:plc:claimer');
    expect(mockSpaceUpdateMany).toHaveBeenCalledWith({
      where: {
        id: 'sp1',
        hostId: SYSTEM_HOST_DID,
        status: { in: [SPACE_STATUS.ACTIVE, SPACE_STATUS.LIVE] },
      },
      data: {
        hostId: 'did:plc:claimer',
        emptySince: new Date('2025-01-02T00:00:00Z'),
        expiresAt: new Date(new Date('2025-01-02T00:00:00Z').getTime() + EMPTY_SPACE_TTL_MS),
      },
    });
  });

  it('reassigns a live hostless placeholder too', async () => {
    mockSpaceFindUnique.mockResolvedValueOnce(
      makeSpaceRow({ hostId: SYSTEM_HOST_DID, status: SPACE_STATUS.LIVE })
    );
    mockSpaceUpdateMany.mockResolvedValueOnce({ count: 1 });
    mockSpaceFindUnique.mockResolvedValueOnce(makeSpaceRow({ hostId: 'did:plc:claimer' }));

    const result = await claimHost('sp1', 'did:plc:claimer');
    expect(result.hostId).toBe('did:plc:claimer');
  });

  it('throws not_found when the space does not exist', async () => {
    mockSpaceFindUnique.mockResolvedValueOnce(null); // getSpaceById
    mockSpaceFindUnique.mockResolvedValueOnce(null); // getSpaceBySlug fallback
    await expect(claimHost('missing', 'did:plc:claimer')).rejects.toMatchObject({
      code: 'not_found',
    });
    expect(mockSpaceUpdateMany).not.toHaveBeenCalled();
  });

  it('throws already_claimed when the space already has a real host', async () => {
    mockSpaceFindUnique.mockResolvedValueOnce(makeSpaceRow({ hostId: 'did:plc:someone-else' }));
    await expect(claimHost('sp1', 'did:plc:claimer')).rejects.toMatchObject({
      code: 'already_claimed',
    });
    expect(mockSpaceUpdateMany).not.toHaveBeenCalled();
  });

  it('throws not_claimable for a hostless show still scheduled for later (issue #265)', async () => {
    mockSpaceFindUnique.mockResolvedValueOnce(
      makeSpaceRow({ hostId: SYSTEM_HOST_DID, status: SPACE_STATUS.SCHEDULED })
    );
    await expect(claimHost('sp1', 'did:plc:claimer')).rejects.toMatchObject({
      code: 'not_claimable',
    });
    expect(mockSpaceUpdateMany).not.toHaveBeenCalled();
  });

  it('throws not_claimable for a hostless show already expired', async () => {
    mockSpaceFindUnique.mockResolvedValueOnce(
      makeSpaceRow({ hostId: SYSTEM_HOST_DID, status: SPACE_STATUS.EXPIRED })
    );
    await expect(claimHost('sp1', 'did:plc:claimer')).rejects.toMatchObject({
      code: 'not_claimable',
    });
    expect(mockSpaceUpdateMany).not.toHaveBeenCalled();
  });

  it('throws already_claimed when two claims race and this one loses', async () => {
    mockSpaceFindUnique.mockResolvedValueOnce(
      makeSpaceRow({ hostId: SYSTEM_HOST_DID, status: SPACE_STATUS.ACTIVE })
    );
    mockSpaceUpdateMany.mockResolvedValueOnce({ count: 0 });

    const err: unknown = await claimHost('sp1', 'did:plc:claimer').catch((e) => e);
    expect(err).toBeInstanceOf(ClaimHostError);
    expect(err).toMatchObject({ code: 'already_claimed' });
  });
});

describe('updateSpace', () => {
  it('trims the title, nulls an empty description and replaces the tag set', async () => {
    mockSpaceUpdate.mockResolvedValueOnce({
      id: 'sp1',
      title: 'Morning show',
      description: null,
      tags: [{ tag: 'Music' }],
      host: { did: 'did:plc:host' },
    });
    const updated = await updateSpace('sp1', {
      title: '  Morning show ',
      description: '   ',
      tags: ['Music', 'not-a-category'],
    });
    expect(updated.tags).toEqual(['Music']);
    const args = mockSpaceUpdate.mock.calls[0][0];
    expect(args.where).toEqual({ id: 'sp1' });
    expect(args.data.title).toBe('Morning show');
    expect(args.data.description).toBeNull();
    expect(args.data.tags).toEqual({ deleteMany: {}, create: [{ tag: 'Music' }] });
  });

  it('only touches the fields that were supplied', async () => {
    mockSpaceUpdate.mockResolvedValueOnce({ id: 'sp1', title: 'Kept', tags: [], host: {} });
    await updateSpace('sp1', { tags: ['Gaming'] });
    const args = mockSpaceUpdate.mock.calls[0][0];
    expect(args.data).toEqual({ tags: { deleteMany: {}, create: [{ tag: 'Gaming' }] } });
  });

  it('rejects an empty title', async () => {
    await expect(updateSpace('sp1', { title: '  ' })).rejects.toThrow(/Title is required/);
    expect(mockSpaceUpdate).not.toHaveBeenCalled();
  });

  it('turns the per-show podcast feed on or off', async () => {
    mockSpaceUpdate.mockResolvedValueOnce({ id: 'sp1', title: 'Kept', tags: [], host: {} });
    await updateSpace('sp1', { podcastFeedEnabled: true });
    const args = mockSpaceUpdate.mock.calls[0][0];
    expect(args.data).toEqual({ podcastFeedEnabled: true });
  });

  it('clears isDefaultTitled when the host edits the title themselves', async () => {
    mockSpaceUpdate.mockResolvedValueOnce({ id: 'sp1', title: 'My real show', tags: [], host: {} });
    await updateSpace('sp1', { title: 'My real show' });
    const args = mockSpaceUpdate.mock.calls[0][0];
    expect(args.data).toEqual({ title: 'My real show', isDefaultTitled: false });
  });

  it('puts music back on stage whenever the mood changes (issue #111)', async () => {
    mockSpaceUpdate.mockResolvedValueOnce({ id: 'sp1', title: 'Kept', tags: [], host: {} });
    await updateSpace('sp1', { musicMood: 'lounge' });
    expect(mockSpaceUpdate.mock.calls[0][0].data).toEqual({ musicMood: 'lounge', musicOnStage: true });
  });

  it('moves music off stage without losing the mood', async () => {
    mockSpaceUpdate.mockResolvedValueOnce({ id: 'sp1', title: 'Kept', tags: [], host: {} });
    await updateSpace('sp1', { musicOnStage: false });
    expect(mockSpaceUpdate.mock.calls[0][0].data).toEqual({ musicOnStage: false });
  });
});

describe('setCalendarEvent', () => {
  it('stores the published record uri/cid', async () => {
    mockSpaceUpdate.mockResolvedValueOnce({ id: 'sp1', title: 'Kept', tags: [], host: {} });
    await setCalendarEvent('sp1', { uri: 'at://did/collection/sp1', cid: 'bafy...' });
    const args = mockSpaceUpdate.mock.calls[0][0];
    expect(args.where).toEqual({ id: 'sp1' });
    expect(args.data).toEqual({
      calendarEventUri: 'at://did/collection/sp1',
      calendarEventCid: 'bafy...',
    });
  });

  it('clears both fields when passed null', async () => {
    mockSpaceUpdate.mockResolvedValueOnce({ id: 'sp1', title: 'Kept', tags: [], host: {} });
    await setCalendarEvent('sp1', null);
    const args = mockSpaceUpdate.mock.calls[0][0];
    expect(args.data).toEqual({ calendarEventUri: null, calendarEventCid: null });
  });
});

describe('resolvePodcastCustomization (issue #857)', () => {
  it('derives every value when the host has set no override', () => {
    const result = resolvePodcastCustomization(
      makeSpaceRow({ title: 'Friday jams', description: null, podcastFeedEnabled: true, tags: [] }) as never,
      'https://rabble.example'
    );
    expect(result.title).toBe('Friday jams — Alice on Rabble Radio');
    expect(result.description).toBe('Friday jams, hosted by Alice on Rabble Radio.');
    expect(result.artUrl).toBe(
      'https://rabble.example/podcast/alice.bsky.social/show/sp1/artwork'
    );
    expect(result.pageUrl).toBe('https://rabble.example/podcast/alice.bsky.social/show/sp1');
  });

  it('falls back the description to the show\'s own description before deriving one', () => {
    const result = resolvePodcastCustomization(
      makeSpaceRow({ description: 'A weekly chat about synths', tags: [] }) as never,
      'https://rabble.example'
    );
    expect(result.description).toBe('A weekly chat about synths');
  });

  it('prefers the host\'s title and description overrides over any fallback', () => {
    const result = resolvePodcastCustomization(
      makeSpaceRow({
        title: 'Friday jams',
        description: 'A weekly chat about synths',
        podcastTitle: 'The Synth Hour',
        podcastDescription: 'Synths, every Friday.',
        tags: [],
      }) as never,
      'https://rabble.example'
    );
    expect(result.title).toBe('The Synth Hour');
    expect(result.description).toBe('Synths, every Friday.');
  });

  it('points artUrl at the uploaded art when the host has one', () => {
    const result = resolvePodcastCustomization(
      makeSpaceRow({ podcastArtKey: 'artwork/sp1/abc123.png', tags: [] }) as never,
      'https://rabble.example'
    );
    expect(result.artUrl).toBe('https://rabble.example/artwork/sp1/abc123.png');
  });

  it('is null exactly when the feed is off', () => {
    const off = resolvePodcastCustomization(
      makeSpaceRow({ podcastFeedEnabled: false, tags: [] }) as never,
      'https://rabble.example'
    );
    expect(off.pageUrl).toBeNull();

    const on = resolvePodcastCustomization(
      makeSpaceRow({ podcastFeedEnabled: true, tags: [] }) as never,
      'https://rabble.example'
    );
    expect(on.pageUrl).not.toBeNull();
  });
});

describe('toPublicSpace', () => {
  it('omits the per-show feed URL when the feed is disabled', () => {
    const space = toPublicSpace(
      makeSpaceRow({ podcastFeedEnabled: false, tags: [] }) as never,
      'https://rabble.example'
    );
    expect(space.podcastFeedEnabled).toBe(false);
    expect(space.podcastFeedUrl).toBeNull();
  });

  it('builds a stable feed URL scoped to the show when enabled', () => {
    const space = toPublicSpace(
      makeSpaceRow({ podcastFeedEnabled: true, tags: [] }) as never,
      'https://rabble.example'
    );
    expect(space.podcastFeedEnabled).toBe(true);
    expect(space.podcastFeedUrl).toBe(
      'https://rabble.example/podcast/alice.bsky.social/show/sp1/feed.xml'
    );
  });

  it('flags a show with a name of its own as named', () => {
    const space = toPublicSpace(makeSpaceRow({ title: 'My room', tags: [] }) as never, 'https://rabble.example');
    expect(space.isNamedShow).toBe(true);
  });

  it('does not flag a host\'s default-titled show as named', () => {
    const space = toPublicSpace(
      makeSpaceRow({ title: 'The Alice show', tags: [] }) as never,
      'https://rabble.example'
    );
    expect(space.isNamedShow).toBe(false);
  });

  it('defaults musicOnStage to true for rows that predate the column', () => {
    const space = toPublicSpace(makeSpaceRow({ tags: [] }) as never, 'https://rabble.example');
    expect(space.musicOnStage).toBe(true);
  });

  it('flags the host as a supporter once they have a verified tip, not before', () => {
    const untipped = toPublicSpace(makeSpaceRow({ tags: [] }) as never, 'https://rabble.example');
    expect(untipped.host.isSupporter).toBe(false);

    const tipped = toPublicSpace(
      makeSpaceRow({ tags: [], host: makeHost({ firstTipAt: new Date('2026-11-01T00:00:00Z') }) }) as never,
      'https://rabble.example'
    );
    expect(tipped.host.isSupporter).toBe(true);
  });

  it('flags the reserved system host (issue #265), not a real one', () => {
    const normal = toPublicSpace(makeSpaceRow({ tags: [] }) as never, 'https://rabble.example');
    expect(normal.host.isSystem).toBe(false);

    const hostless = toPublicSpace(
      makeSpaceRow({ tags: [], hostId: SYSTEM_HOST_DID, host: makeHost({ did: SYSTEM_HOST_DID }) }) as never,
      'https://rabble.example'
    );
    expect(hostless.host.isSystem).toBe(true);
  });

  it('exposes the resolved podcast customization fields (issue #857)', () => {
    const generated = toPublicSpace(
      makeSpaceRow({ title: 'Friday jams', tags: [] }) as never,
      'https://rabble.example'
    );
    expect(generated.podcastTitle).toBe('Friday jams — Alice on Rabble Radio');
    expect(generated.podcastArtUrl).toBe(
      'https://rabble.example/podcast/alice.bsky.social/show/sp1/artwork'
    );
    expect(generated.podcastHasCustomArt).toBe(false);

    const uploaded = toPublicSpace(
      makeSpaceRow({ podcastArtKey: 'artwork/sp1/abc123.png', tags: [] }) as never,
      'https://rabble.example'
    );
    expect(uploaded.podcastArtUrl).toBe('https://rabble.example/artwork/sp1/abc123.png');
    expect(uploaded.podcastHasCustomArt).toBe(true);
  });

  it('carries tipsEnabled from src/lib/payments (issue #416)', () => {
    mockTipsEnabled.mockReturnValueOnce(false);
    const off = toPublicSpace(makeSpaceRow({ tags: [] }) as never, 'https://rabble.example');
    expect(off.tipsEnabled).toBe(false);

    mockTipsEnabled.mockReturnValueOnce(true);
    const on = toPublicSpace(makeSpaceRow({ tags: [] }) as never, 'https://rabble.example');
    expect(on.tipsEnabled).toBe(true);
  });
});

describe('toPublicHost', () => {
  it('flags the reserved system host (issue #265)', () => {
    expect(toPublicHost(makeHost({ did: SYSTEM_HOST_DID }), null).isSystem).toBe(true);
    expect(toPublicHost(makeHost(), null).isSystem).toBe(false);
  });

  it("gives the system host the R logo as an absolute avatar URL", () => {
    const host = toPublicHost(makeHost({ did: SYSTEM_HOST_DID }), null, 'https://rabble.example');
    expect(host.avatarUrl).toBe('https://rabble.example/icon.svg');
  });

  it('falls back to the canonical origin when none is passed, so the URL stays absolute', () => {
    const host = toPublicHost(makeHost({ did: SYSTEM_HOST_DID }), null);
    expect(host.avatarUrl).toMatch(/^https?:\/\/.+\/icon\.svg$/);
  });

  it("leaves a real host's own avatar untouched", () => {
    const host = toPublicHost(makeHost({ avatarUrl: 'https://cdn.bsky.app/img/avatar/plain/did/abc@jpeg' }), null);
    expect(host.avatarUrl).toBe('https://cdn.bsky.app/img/avatar/plain/did/abc@jpeg');
  });
});

describe('getHostedSpaces', () => {
  it('lists every status for the host, most recently live first', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([
      { id: 'a', tags: [{ tag: 'Music' }], host: {} },
      { id: 'b', tags: [], host: {} },
    ]);
    const rows = await getHostedSpaces('did:plc:host');
    expect(rows.map((r) => r.id)).toEqual(['a', 'b']);
    expect(rows[0].tags).toEqual(['Music']);
    expect(mockSpaceFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [
            { hostId: 'did:plc:host' },
            { coHosts: { some: { did: 'did:plc:host', status: 'accepted' } } },
          ],
        },
        orderBy: [{ lastLiveAt: 'desc' }, { createdAt: 'desc' }],
      })
    );
  });
});

describe('defaultShowTitle', () => {
  it('builds a title from the handle when there is no display name', () => {
    expect(defaultShowTitle('alice.bsky.social')).toBe('The @alice.bsky.social show');
    expect(defaultShowTitle('@bob')).toBe('The @bob show');
  });

  it('prefers the display name over the handle when one is set (issue #23)', () => {
    expect(defaultShowTitle('alice.bsky.social', 'Alice Example')).toBe(
      'The Alice Example show'
    );
  });

  it('falls back to the handle when the display name is blank', () => {
    expect(defaultShowTitle('alice.bsky.social', '  ')).toBe('The @alice.bsky.social show');
  });
});

describe('isDefaultShowTitle', () => {
  it('matches the current default title shape', () => {
    expect(isDefaultShowTitle('The Alice Example show', 'alice.bsky.social', 'Alice Example')).toBe(true);
  });

  it('matches the pre-#23 handle-only shape', () => {
    expect(isDefaultShowTitle("@alice.bsky.social's show", 'alice.bsky.social', 'Alice Example')).toBe(true);
  });

  it('does not match a title the host chose', () => {
    expect(isDefaultShowTitle('The Weekly Deep Dive', 'alice.bsky.social', 'Alice Example')).toBe(false);
  });
});

describe('findDefaultHostedSpace', () => {
  it("looks up the host's isDefaultTitled, unscheduled show", async () => {
    mockSpaceFindFirst.mockResolvedValueOnce(makeSpaceRow({ id: 'd1', tags: [{ tag: 'Music' }] }));
    const row = await findDefaultHostedSpace('did:plc:host');
    expect(row?.id).toBe('d1');
    expect(row?.tags).toEqual(['Music']);
    expect(mockSpaceFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          hostId: 'did:plc:host',
          isDefaultTitled: true,
          status: { not: 'scheduled' },
        },
        orderBy: [{ lastLiveAt: 'desc' }, { createdAt: 'desc' }],
      })
    );
  });

  it('returns null when the host has none', async () => {
    mockSpaceFindFirst.mockResolvedValueOnce(null);
    expect(await findDefaultHostedSpace('did:plc:host')).toBeNull();
  });

  it('still finds the default show after the host renames on Bluesky (issue #33)', async () => {
    // The row was created while the host was "alice.bsky.social" / no
    // display name, so its title is the old rendering — but the marker was
    // set at creation time and the lookup never recomputes or matches title.
    mockSpaceFindFirst.mockImplementationOnce(async ({ where }) =>
      where.isDefaultTitled === true
        ? makeSpaceRow({ id: 'd1', title: 'The @alice.bsky.social show' })
        : null
    );
    const row = await findDefaultHostedSpace('did:plc:host');
    expect(row?.id).toBe('d1');
  });
});

describe('reopenSpace', () => {
  it('puts an ended show back to active, off air, with a fresh empty countdown', async () => {
    const now = new Date('2026-11-07T12:00:00Z');
    mockSpaceFindUnique.mockResolvedValueOnce({ status: 'ended' });
    mockSpaceUpdate.mockResolvedValueOnce(makeSpaceRow({ id: 'sp1', status: 'active', tags: [] }));
    const row = await reopenSpace('sp1', now);
    expect(row.id).toBe('sp1');
    expect(mockSpaceUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'sp1' },
        data: {
          status: 'active',
          isLive: false,
          scheduledAt: null,
          emptySince: now,
          expiresAt: new Date(now.getTime() + 10 * 60 * 1000),
        },
      })
    );
  });

  it('leaves a show that is on air untouched', async () => {
    mockSpaceFindUnique
      .mockResolvedValueOnce({ status: 'live' })
      .mockResolvedValueOnce(makeSpaceRow({ id: 'sp1', status: 'live', isLive: true, tags: [] }));
    const row = await reopenSpace('sp1');
    expect(row.isLive).toBe(true);
    expect(mockSpaceUpdate).not.toHaveBeenCalled();
  });

  it('refreshes the title when a newTitle is given (issue #44)', async () => {
    const now = new Date('2026-11-07T12:00:00Z');
    mockSpaceFindUnique.mockResolvedValueOnce({ status: 'expired' });
    mockSpaceUpdate.mockResolvedValueOnce(
      makeSpaceRow({ id: 'sp1', status: 'active', title: 'The Alice Renamed show', tags: [] })
    );
    const row = await reopenSpace('sp1', now, 'The Alice Renamed show');
    expect(row.title).toBe('The Alice Renamed show');
    expect(mockSpaceUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'sp1' },
        data: {
          status: 'active',
          isLive: false,
          scheduledAt: null,
          emptySince: now,
          expiresAt: new Date(now.getTime() + 10 * 60 * 1000),
          title: 'The Alice Renamed show',
        },
      })
    );
  });
});

describe('showSavesToPds (issue #939)', () => {
  it('never saves while uploads are switched off, regardless of audience', () => {
    expect(showSavesToPds({ hostId: 'did:plc:host', audience: 'public' }, false)).toBe(false);
  });

  it('saves an unrestricted show when uploads are switched on, including by the site-wide default', () => {
    expect(showSavesToPds({ hostId: 'did:plc:host', audience: 'public' }, true)).toBe(true);
    // The default (no explicit flag) is the site-wide switch, now on.
    expect(showSavesToPds({ hostId: 'did:plc:host', audience: 'public' })).toBe(true);
    expect(PDS_UPLOADS_ENABLED).toBe(true);
  });

  it('never saves a restricted show, even when uploads are on', () => {
    expect(showSavesToPds({ hostId: 'did:plc:host', audience: 'followers' }, true)).toBe(false);
    expect(showSavesToPds({ hostId: 'did:plc:host', audience: 'followers,invited' }, true)).toBe(
      false
    );
  });

  it('never saves a show with no owner, even when uploads are on', () => {
    expect(showSavesToPds({ hostId: null, audience: 'public' }, true)).toBe(false);
    expect(showSavesToPds({ audience: 'public' }, true)).toBe(false);
  });
});
