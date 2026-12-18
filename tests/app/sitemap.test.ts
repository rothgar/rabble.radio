// tests/app/sitemap.test.ts
//
// /sitemap.xml lists the static public pages, every show visible to an
// anonymous viewer, one entry per station with a show, one entry per host
// with a public show (issue #680), and every podcast feed that currently
// has a published episode (issue #502).

import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockGetSpacesForUser,
  mockGetPodcastHosts,
  mockGetSpacesWithOwnPodcastFeeds,
  mockCookies,
  mockHeaders,
  mockGetTopicLabelsBySpace,
} = vi.hoisted(() => ({
  mockGetSpacesForUser: vi.fn(),
  mockGetPodcastHosts: vi.fn(),
  mockGetSpacesWithOwnPodcastFeeds: vi.fn(),
  mockCookies: vi.fn(),
  mockHeaders: vi.fn(),
  mockGetTopicLabelsBySpace: vi.fn(),
}));

vi.mock('@/lib/spaces', () => ({
  getSpacesForUser: mockGetSpacesForUser,
  canonicalizeOrigin: (origin?: string | null) => origin ?? 'https://rabble.rodeo',
  defaultPublicOrigin: () => 'https://rabble.rodeo',
}));

vi.mock('@/lib/space-topics', () => ({
  getTopicLabelsBySpace: mockGetTopicLabelsBySpace,
}));

vi.mock('@/lib/recording', () => ({
  getPodcastHosts: mockGetPodcastHosts,
  getSpacesWithOwnPodcastFeeds: mockGetSpacesWithOwnPodcastFeeds,
}));

// The sitemap reads the viewer's locale from the request (NEXT_LOCALE cookie,
// then Accept-Language); stub next/headers so a request scope isn't required.
vi.mock('next/headers', () => ({
  cookies: mockCookies,
  headers: mockHeaders,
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

// A request with no NEXT_LOCALE cookie and no Accept-Language header resolves
// to the default locale ('en').
function stubEmptyRequest() {
  mockCookies.mockResolvedValue({ get: () => null });
  mockHeaders.mockResolvedValue({ get: () => null });
}

beforeEach(() => {
  vi.clearAllMocks();
  stubEmptyRequest();
  mockGetTopicLabelsBySpace.mockResolvedValue(new Map());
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
    expect(mockGetSpacesForUser).toHaveBeenCalledWith(null, expect.any(Date));
  });

  it('lists a station a show reaches only via an auto-classified topic label', async () => {
    // A show with no manual tags but an auto-classified label still surfaces
    // that station in the sitemap (issue #1029).
    mockGetSpacesForUser.mockResolvedValue([space({ id: 'sp1', tags: [] })]);
    mockGetTopicLabelsBySpace.mockResolvedValue(new Map([['sp1', ['Gaming']]]));
    mockGetPodcastHosts.mockResolvedValue([]);
    mockGetSpacesWithOwnPodcastFeeds.mockResolvedValue([]);
    const urls = (await sitemap()).map((e) => e.url);
    expect(urls).toContain('https://rabble.rodeo/station/Gaming');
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

  it('does not scope by locale: a crawler has no locale, so every show is listed', async () => {
    // The sitemap is a crawler-facing document, not a per-viewer list. A
    // crawler carries no NEXT_LOCALE cookie (and usually an English/absent
    // Accept-Language), so scoping it to a locale would quietly drop every
    // non-default-language show from the index. It therefore never passes a
    // locale to the queries, whatever the request carries.
    mockCookies.mockResolvedValue({
      get: (name: string) => (name === 'NEXT_LOCALE' ? { name, value: 'ja' } : null),
    });
    mockGetSpacesForUser.mockResolvedValue([]);
    mockGetPodcastHosts.mockResolvedValue([]);
    mockGetSpacesWithOwnPodcastFeeds.mockResolvedValue([]);
    await sitemap();
    expect(mockGetSpacesForUser).toHaveBeenCalledWith(null, expect.any(Date));
    expect(mockGetPodcastHosts).toHaveBeenCalledWith();
    expect(mockGetSpacesWithOwnPodcastFeeds).toHaveBeenCalledWith();
  });
});
