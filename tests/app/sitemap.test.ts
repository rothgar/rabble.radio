// tests/app/sitemap.test.ts
//
// /sitemap.xml lists the static public pages, every show visible to an
// anonymous viewer, one entry per station with a show, one entry per host
// with a public show (issue #680), and every podcast feed that currently
// has a published episode (issue #502).

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockGetSpacesForUser, mockGetPodcastHosts, mockGetSpacesWithOwnPodcastFeeds } = vi.hoisted(
  () => ({
    mockGetSpacesForUser: vi.fn(),
    mockGetPodcastHosts: vi.fn(),
    mockGetSpacesWithOwnPodcastFeeds: vi.fn(),
  })
);

vi.mock('@/lib/spaces', () => ({
  getSpacesForUser: mockGetSpacesForUser,
  canonicalizeOrigin: (origin?: string | null) => origin ?? 'https://rabble.rodeo',
  defaultPublicOrigin: () => 'https://rabble.rodeo',
}));

vi.mock('@/lib/recording', () => ({
  getPodcastHosts: mockGetPodcastHosts,
  getSpacesWithOwnPodcastFeeds: mockGetSpacesWithOwnPodcastFeeds,
}));

import sitemap from '@/app/sitemap';

function space(
  overrides: Partial<{ id: string; tags: string[]; updatedAt: Date; host: { handle: string } }> = {}
) {
  return {
    id: 'sp1',
    tags: ['Music'],
    updatedAt: new Date('2026-11-01T00:00:00.000Z'),
    host: { handle: 'alice.bsky.social' },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('sitemap', () => {
  it('lists the static pages', async () => {
    mockGetSpacesForUser.mockResolvedValue([]);
    mockGetPodcastHosts.mockResolvedValue([]);
    mockGetSpacesWithOwnPodcastFeeds.mockResolvedValue([]);
    const entries = await sitemap();
    const urls = entries.map((e) => e.url);
    expect(urls).toEqual(
      expect.arrayContaining([
        'https://rabble.rodeo/',
        'https://rabble.rodeo/stations',
        'https://rabble.rodeo/hosts',
        'https://rabble.rodeo/downloads',
        'https://rabble.rodeo/about',
        'https://rabble.rodeo/privacy',
        'https://rabble.rodeo/terms',
        'https://rabble.rodeo/plans',
      ])
    );
  });

  it('lists every visible show and its primary tag as a station, once each', async () => {
    mockGetSpacesForUser.mockResolvedValue([
      space({ id: 'sp1', tags: ['Music'] }),
      space({ id: 'sp2', tags: ['Music', 'Comedy'] }),
    ]);
    mockGetPodcastHosts.mockResolvedValue([]);
    mockGetSpacesWithOwnPodcastFeeds.mockResolvedValue([]);
    const entries = await sitemap();
    const urls = entries.map((e) => e.url);
    expect(urls).toContain('https://rabble.rodeo/show/sp1');
    expect(urls).toContain('https://rabble.rodeo/show/sp2');
    expect(urls.filter((u) => u === 'https://rabble.rodeo/station/Music')).toHaveLength(1);
    expect(mockGetSpacesForUser).toHaveBeenCalledWith(null);
  });

  it('lists each host with a public show once (issue #680)', async () => {
    mockGetSpacesForUser.mockResolvedValue([
      space({ id: 'sp1', host: { handle: 'alice.bsky.social' } }),
      space({ id: 'sp2', host: { handle: 'alice.bsky.social' } }),
      space({ id: 'sp3', host: { handle: 'bob.bsky.social' } }),
    ]);
    mockGetPodcastHosts.mockResolvedValue([]);
    mockGetSpacesWithOwnPodcastFeeds.mockResolvedValue([]);
    const entries = await sitemap();
    const urls = entries.map((e) => e.url);
    expect(urls.filter((u) => u === 'https://rabble.rodeo/hosts/alice.bsky.social')).toHaveLength(1);
    expect(urls).toContain('https://rabble.rodeo/hosts/bob.bsky.social');
  });

  it('lists podcast feeds, both host-wide and per-show', async () => {
    mockGetSpacesForUser.mockResolvedValue([]);
    mockGetPodcastHosts.mockResolvedValue([{ handle: 'alice.bsky.social' }]);
    mockGetSpacesWithOwnPodcastFeeds.mockResolvedValue([
      { id: 'sp1', handle: 'alice.bsky.social' },
    ]);
    const entries = await sitemap();
    const urls = entries.map((e) => e.url);
    expect(urls).toContain('https://rabble.rodeo/podcast/alice.bsky.social/feed.xml');
    expect(urls).toContain('https://rabble.rodeo/podcast/alice.bsky.social/show/sp1/feed.xml');
  });
});
