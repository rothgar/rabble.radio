// tests/api/host-page.test.ts — GET /api/hosts/[did]
//
// The native apps' host page (issue #695): host profile, follow state, this
// host's shows, published episodes and station tags.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getBlockedDids: vi.fn(),
  hasHostFollow: vi.fn(),
  planBadgeFor: vi.fn(),
  getPublishedEpisodesForHost: vi.fn(),
  getHostShowPodcasts: vi.fn(),
  getSpacesForHost: vi.fn(),
  decoratePublicSpaces: vi.fn(),
  findUnique: vi.fn(),
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/blocks', () => ({ getBlockedDids: m.getBlockedDids }));
vi.mock('@/lib/host-follows', () => ({ hasHostFollow: m.hasHostFollow }));
vi.mock('@/lib/plans', () => ({ planBadgeFor: m.planBadgeFor }));
vi.mock('@/lib/recording', () => ({
  getPublishedEpisodesForHost: m.getPublishedEpisodesForHost,
  getHostShowPodcasts: m.getHostShowPodcasts,
}));
vi.mock('@/lib/spaces', () => ({
  getSpacesForHost: m.getSpacesForHost,
  originFromRequest: (request: Request) => new URL(request.url).origin,
  toPublicSpace: (s: { id: string; title: string; tags?: string[] }) => ({
    id: s.id,
    title: s.title,
    tags: s.tags ?? [],
  }),
}));
vi.mock('@/lib/space-extras', () => ({ decoratePublicSpaces: m.decoratePublicSpaces }));
vi.mock('@/lib/db', () => ({ prisma: { user: { findUnique: m.findUnique } } }));

import { GET } from '@/app/api/hosts/[did]/route';

const req = () => new NextRequest('https://rabble.rodeo/api/hosts/did:plc:alice');
const params = (did = 'did:plc:alice') => ({ params: Promise.resolve({ did }) });

function hostRow(overrides: Record<string, unknown> = {}) {
  return {
    did: 'did:plc:alice',
    handle: 'alice.bsky.social',
    displayName: 'Alice',
    avatarUrl: null,
    firstTipAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.getCurrentUser.mockResolvedValue(null);
  m.getBlockedDids.mockResolvedValue(new Set());
  m.hasHostFollow.mockResolvedValue(false);
  m.planBadgeFor.mockResolvedValue(null);
  m.getSpacesForHost.mockResolvedValue([]);
  m.decoratePublicSpaces.mockImplementation(async (spaces: unknown[]) => spaces);
  m.getPublishedEpisodesForHost.mockResolvedValue([]);
  m.getHostShowPodcasts.mockResolvedValue([]);
  m.findUnique.mockResolvedValue(hostRow());
});

describe('GET /api/hosts/[did]', () => {
  it('404s when nobody has ever signed into Rabble as this DID', async () => {
    m.findUnique.mockResolvedValue(null);
    const res = await GET(req(), params());
    expect(res.status).toBe(404);
  });

  it('404s for the reserved system host', async () => {
    const res = await GET(req(), params('did:rabble:system'));
    expect(m.findUnique).not.toHaveBeenCalled();
    expect(res.status).toBe(404);
  });

  it('returns the host profile with no session', async () => {
    const res = await GET(req(), params());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { host: unknown; following: boolean; isSelf: boolean };
    expect(body.host).toEqual({
      did: 'did:plc:alice',
      handle: 'alice.bsky.social',
      displayName: 'Alice',
      avatarUrl: null,
      isSupporter: false,
      planBadge: null,
    });
    expect(body.following).toBe(false);
    expect(body.isSelf).toBe(false);
    expect(m.hasHostFollow).not.toHaveBeenCalled();
  });

  it('reports the viewer-is-signed-in follow state', async () => {
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:viewer' });
    m.hasHostFollow.mockResolvedValue(true);
    const res = await GET(req(), params());
    const body = (await res.json()) as { following: boolean };
    expect(m.hasHostFollow).toHaveBeenCalledWith('did:plc:alice', 'did:plc:viewer');
    expect(body.following).toBe(true);
  });

  it('never asks whether the viewer follows themself', async () => {
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:alice' });
    const res = await GET(req(), params());
    const body = (await res.json()) as { isSelf: boolean; following: boolean };
    expect(body.isSelf).toBe(true);
    expect(body.following).toBe(false);
    expect(m.hasHostFollow).not.toHaveBeenCalled();
  });

  it('returns this host\'s shows, episodes and station tags', async () => {
    m.getSpacesForHost.mockResolvedValue([{ id: 'sp1', title: 'Friday jams', tags: ['Music'] }]);
    m.getPublishedEpisodesForHost.mockResolvedValue([
      {
        recording: { id: 'rec1', startedAt: new Date('2025-01-01T00:00:00Z') },
        space: { id: 'sp1', title: 'Friday jams', description: null, tags: ['Music'] },
      },
    ]);
    const res = await GET(req(), params());
    const body = (await res.json()) as {
      shows: Array<{ id: string }>;
      episodes: Array<{ id: string; startedAt: string; spaceId: string; spaceTitle: string }>;
      stationTags: string[];
      feedUrl: string | null;
    };
    expect(body.shows).toEqual([{ id: 'sp1', title: 'Friday jams', tags: ['Music'] }]);
    expect(body.episodes).toEqual([
      { id: 'rec1', startedAt: '2025-01-01T00:00:00.000Z', spaceId: 'sp1', spaceTitle: 'Friday jams' },
    ]);
    expect(body.stationTags).toEqual(['Music']);
    expect(body.feedUrl).toBe('https://rabble.rodeo/podcast/alice.bsky.social/feed.xml');
  });

  it('returns the per-show podcast cards for the apps', async () => {
    m.getHostShowPodcasts.mockResolvedValue([
      {
        spaceId: 'sp1',
        title: 'Friday jams — Alice on Rabble Radio',
        description: 'A weekly jam session',
        artUrl: 'https://rabble.rodeo/podcast/alice.bsky.social/show/sp1/artwork',
        pageUrl: 'https://rabble.rodeo/podcast/alice.bsky.social/show/sp1',
        episodeCount: 2,
        latestAt: '2025-01-02T00:00:00.000Z',
      },
    ]);
    const res = await GET(req(), params());
    const body = (await res.json()) as { podcastShows: unknown[] };
    expect(body.podcastShows).toEqual([
      {
        spaceId: 'sp1',
        title: 'Friday jams — Alice on Rabble Radio',
        description: 'A weekly jam session',
        artUrl: 'https://rabble.rodeo/podcast/alice.bsky.social/show/sp1/artwork',
        pageUrl: 'https://rabble.rodeo/podcast/alice.bsky.social/show/sp1',
        episodeCount: 2,
        latestAt: '2025-01-02T00:00:00.000Z',
      },
    ]);
  });

  it('has no feed link with no published episodes', async () => {
    const res = await GET(req(), params());
    const body = (await res.json()) as { feedUrl: string | null };
    expect(body.feedUrl).toBeNull();
  });

  it('treats a blocked host the same way the web page does: nothing public shows up', async () => {
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:viewer' });
    m.getBlockedDids.mockResolvedValue(new Set(['did:plc:alice']));
    const res = await GET(req(), params());
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      shows: unknown[];
      episodes: unknown[];
      podcastShows: unknown[];
      stationTags: unknown[];
    };
    expect(body.shows).toEqual([]);
    expect(body.episodes).toEqual([]);
    expect(body.podcastShows).toEqual([]);
    expect(body.stationTags).toEqual([]);
    expect(m.getSpacesForHost).not.toHaveBeenCalled();
    expect(m.getPublishedEpisodesForHost).not.toHaveBeenCalled();
    expect(m.getHostShowPodcasts).not.toHaveBeenCalled();
  });

  it('shows a blocked viewer their own real content (self is never blocked)', async () => {
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:alice' });
    m.getBlockedDids.mockResolvedValue(new Set(['did:plc:alice']));
    m.getSpacesForHost.mockResolvedValue([{ id: 'sp1', title: 'Friday jams', tags: [] }]);
    const res = await GET(req(), params());
    const body = (await res.json()) as { shows: unknown[] };
    expect(body.shows).toEqual([{ id: 'sp1', title: 'Friday jams', tags: [] }]);
  });
});
