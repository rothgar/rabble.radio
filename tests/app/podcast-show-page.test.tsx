// tests/app/podcast-show-page.test.tsx
//
// The per-show podcast page (issue #885): the HTML sibling of the show's
// feed. Renders the hero, the subscribe card with its podcatcher links, and
// the episode list; 404s with the feed when the show is missing, its feed
// is off, or the show is restricted.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

const m = vi.hoisted(() => ({
  getSpaceById: vi.fn(),
  getPublishedEpisodesForSpace: vi.fn(),
  getCurrentUser: vi.fn(),
  planBadgeFor: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

vi.mock('@/lib/spaces', () => ({
  getSpaceById: m.getSpaceById,
  defaultPublicOrigin: () => 'https://rabble.rodeo',
  resolvePodcastCustomization: () => ({
    title: 'Friday jams — Alice on Rabble Radio',
    description: 'Friday jams, hosted by Alice on Rabble Radio.',
    artUrl: 'https://rabble.rodeo/podcast/alice.bsky.social/show/sp1/artwork',
    pageUrl: 'https://rabble.rodeo/podcast/alice.bsky.social/show/sp1',
  }),
}));
vi.mock('@/lib/recording', () => ({
  getPublishedEpisodesForSpace: m.getPublishedEpisodesForSpace,
}));
vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/plans', () => ({ planBadgeFor: m.planBadgeFor }));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  notFound: m.notFound,
}));
vi.mock('@/components/SiteHeaderServer', () => ({
  SiteHeader: () => <header data-testid="site-header" />,
}));
vi.mock('@/components/Footer', () => ({ Footer: () => <footer data-testid="footer" /> }));

import PodcastShowPage from '@/app/podcast/[handle]/show/[id]/page';

const FEED_URL =
  'https://rabble.rodeo/podcast/alice.bsky.social/show/sp1/feed.xml';

function spaceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sp1',
    title: 'Friday jams',
    description: null,
    audience: 'public',
    podcastFeedEnabled: true,
    host: {
      did: 'did:plc:host',
      handle: 'alice.bsky.social',
      displayName: 'Alice',
      avatarUrl: null,
    },
    ...overrides,
  };
}

function episode(overrides: Record<string, unknown> = {}) {
  return {
    recording: {
      id: 'rec1',
      startedAt: new Date('2026-11-01T10:00:00Z'),
      sizeBytes: 4096,
      ...overrides,
    },
    space: { id: 'sp1', title: 'Friday jams', description: null, tags: [] },
  };
}

async function renderPage() {
  const el = await PodcastShowPage({
    params: Promise.resolve({ handle: 'alice.bsky.social', id: 'sp1' }),
  });
  return render(el);
}

beforeEach(() => {
  vi.clearAllMocks();
  m.getSpaceById.mockResolvedValue(spaceRow());
  m.getCurrentUser.mockResolvedValue(null);
  m.planBadgeFor.mockResolvedValue(null);
  m.getPublishedEpisodesForSpace.mockResolvedValue([episode()]);
});

describe('GET /podcast/[handle]/show/[id] (the page)', () => {
  it('renders the hero, the subscribe card, and the episodes', async () => {
    await renderPage();

    // Hero: resolved title, cover art, host link, episode count line.
    expect(screen.getByRole('heading', { name: 'Friday jams — Alice on Rabble Radio' })).toBeTruthy();
    const cover = screen.getByTestId('podcast-show-cover');
    expect(cover).toHaveAttribute(
      'src',
      'https://rabble.rodeo/podcast/alice.bsky.social/show/sp1/artwork'
    );
    const hostLink = screen.getByTestId('podcast-show-host-link');
    expect(hostLink).toHaveAttribute('href', '/hosts/alice.bsky.social');
    expect(screen.getByTestId('podcast-show-episode-count')).toHaveTextContent(/1 episode/);

    // Subscribe card: the feed URL copy row and one link per podcatcher.
    const feedUrl = screen.getByTestId('podcast-feed-url');
    expect(feedUrl).toHaveAttribute('href', FEED_URL);
    expect(screen.getByTestId('podcast-subscribe-pocket-casts')).toHaveAttribute(
      'href',
      `https://pca.st/feed/${encodeURIComponent(FEED_URL)}`
    );
    expect(screen.getByTestId('podcast-subscribe-antennapod')).toHaveAttribute(
      'href',
      `https://antennapod.org/deeplink/subscribe?url=${encodeURIComponent(FEED_URL)}`
    );
    expect(screen.getByTestId('podcast-subscribe-podcast-addict')).toHaveAttribute(
      'href',
      `https://podcastaddict.com/feed/${encodeURIComponent(FEED_URL)}`
    );
    expect(screen.getByTestId('podcast-subscribe-apple-podcasts')).toHaveAttribute(
      'href',
      'podcast://rabble.rodeo/podcast/alice.bsky.social/show/sp1/feed.xml'
    );
    expect(screen.getByTestId('podcast-subscribe-downcast')).toHaveAttribute(
      'href',
      'downcast://rabble.rodeo/podcast/alice.bsky.social/show/sp1/feed.xml'
    );
    expect(screen.getByTestId('podcast-subscribe-overcast')).toHaveAttribute(
      'href',
      `overcast://x-callback-url/add?url=${encodeURIComponent(FEED_URL)}`
    );
    expect(screen.getByTestId('podcast-subscribe-castro')).toHaveAttribute(
      'href',
      'castros://subscribe/rabble.rodeo/podcast/alice.bsky.social/show/sp1/feed.xml'
    );

    // Episodes: newest first, each with a native audio player.
    const audio = screen.getByTestId('podcast-episode-audio');
    expect(audio).toHaveAttribute('src', '/api/recordings/rec1/audio');
    expect(audio).toHaveAttribute('preload', 'none');
  });

  it('shows the empty state when the feed is on but has no episodes', async () => {
    m.getPublishedEpisodesForSpace.mockResolvedValue([]);
    await renderPage();
    expect(screen.getByTestId('podcast-episodes-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('podcast-episode-audio')).not.toBeInTheDocument();
    // No episode-count line without an episode to date.
    expect(screen.queryByTestId('podcast-show-episode-count')).not.toBeInTheDocument();
  });

  it('404s when the show has not turned its feed on', async () => {
    m.getSpaceById.mockResolvedValue(spaceRow({ podcastFeedEnabled: false }));
    await expect(renderPage()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(m.getPublishedEpisodesForSpace).not.toHaveBeenCalled();
  });

  it('404s a restricted show even with its feed on (issue #679)', async () => {
    m.getSpaceById.mockResolvedValue(spaceRow({ audience: 'followers' }));
    await expect(renderPage()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(m.getPublishedEpisodesForSpace).not.toHaveBeenCalled();
  });

  it('404s for an unknown show', async () => {
    m.getSpaceById.mockResolvedValue(null);
    await expect(renderPage()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(m.getPublishedEpisodesForSpace).not.toHaveBeenCalled();
  });

  it('404s on a malformed percent-sequence in the show id', async () => {
    m.getSpaceById.mockResolvedValue(spaceRow());
    await expect(
      PodcastShowPage({ params: Promise.resolve({ handle: 'alice.bsky.social', id: '100%' }) })
    ).rejects.toThrow('NEXT_NOT_FOUND');
    expect(m.getSpaceById).not.toHaveBeenCalled();
  });
});
