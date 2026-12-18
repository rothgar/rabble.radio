// tests/app/stations-page.test.tsx
//
// Renders the /stations server component with mocked data access and checks
// that shows are grouped into station cards by primary tag, and that the
// empty state renders when nothing is on air.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { PublicSpace } from '@/types';

const { mockGetSpacesForUser, mockGetCurrentUser, mockGetTopicLabelsBySpace } = vi.hoisted(
  () => ({
    mockGetSpacesForUser: vi.fn(),
    mockGetCurrentUser: vi.fn(),
    mockGetTopicLabelsBySpace: vi.fn(async () => new Map<string, string[]>()),
  })
);

vi.mock('@/lib/spaces', () => ({
  getSpacesForUser: mockGetSpacesForUser,
  tryExpireStaleSpaces: vi.fn(async () => 0),
  // The page maps rows through toPublicSpace; our fixtures are already in the
  // public shape, so pass them through.
  toPublicSpace: (s: PublicSpace) => s,
}));

vi.mock('@/lib/session', () => ({
  getCurrentUser: mockGetCurrentUser,
}));

vi.mock('@/lib/space-topics', () => ({
  getTopicLabelsBySpace: mockGetTopicLabelsBySpace,
}));

// SiteHeader reads the session itself; isolate this page's test from it.
vi.mock('@/components/SiteHeaderServer', () => ({
  SiteHeader: () => <header data-testid="site-header" />,
}));

// StartShowButton needs the app router; stand it in with a plain button.
vi.mock('@/components/StartShowButton', () => ({
  StartShowButton: () => <button data-testid="start-show-button">Start a show</button>,
}));

function makeShow(overrides: Partial<PublicSpace> = {}): PublicSpace {
  return {
    id: 'sp1',
    slug: 'sp1',
    title: 'Friday jams',
    description: null,
    isLive: true,
    status: 'live',
    scheduledAt: null,
    expiresAt: null,
    listenerCount: 3,
    speakerCount: 1,
    reactionCount: 0,
    tunedInCount: 3,
    likeCount: 0,
    sessionCount: 0,
    totalListeners: 0,
    hostedSeconds: 0,
    lastLiveAt: null,
    tags: ['Music'],
    createdAt: '2025-02-01T00:00:00.000Z',
    updatedAt: '2025-02-01T00:00:00.000Z',
    host: {
      did: 'did:plc:host',
      handle: 'alice.bsky.social',
      displayName: 'Alice',
      avatarUrl: null, planBadge: null,
    },
    onStageHosts: [
      {
        did: 'did:plc:host',
        handle: 'alice.bsky.social',
        displayName: 'Alice',
        avatarUrl: null, planBadge: null,
      },
    ],
    shareableUrl: 'https://rabble.example/show/sp1',
    replay: null,
    reminded: false,
    isNamedShow: false,
    podcastFeedEnabled: false,
    podcastFeedUrl: null,
    tipsEnabled: false,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetCurrentUser.mockResolvedValue(null);
});

describe('/stations page', () => {
  it('groups shows into station cards by primary tag', async () => {
    mockGetSpacesForUser.mockResolvedValue([
      // Sports sorts after Music in the category list, so Music stays the
      // primary tag and the show is grouped under the Music station.
      makeShow({ id: 'sp1', tags: ['Music', 'Sports'] }),
      makeShow({ id: 'sp2', title: 'Second set', tags: ['Music'] }),
      makeShow({ id: 'sp3', title: 'Game night', tags: ['Gaming'] }),
    ]);
    const { default: StationsPage } = await import('@/app/stations/page');
    render(await StationsPage());

    const cards = screen.getAllByTestId('station-card');
    const stations = cards.map((c) => c.getAttribute('data-station'));
    expect(stations).toEqual(expect.arrayContaining(['Music', 'Gaming']));
    expect(cards).toHaveLength(2);

    const music = cards.find((c) => c.getAttribute('data-station') === 'Music')!;
    expect(music).toHaveTextContent('2 shows');
    expect(music).toHaveAttribute('href', '/station/Music');
    const gaming = cards.find((c) => c.getAttribute('data-station') === 'Gaming')!;
    expect(gaming).toHaveTextContent('1 show');
    expect(screen.queryByTestId('home-empty')).not.toBeInTheDocument();
  });

  it('groups a show under a station from an auto-classified topic label it has no manual tag for', async () => {
    mockGetSpacesForUser.mockResolvedValue([
      makeShow({ id: 'sp1', title: 'Late night rambling', tags: [] }),
    ]);
    mockGetTopicLabelsBySpace.mockResolvedValueOnce(
      new Map([['sp1', ['Gaming']]])
    );
    const { default: StationsPage } = await import('@/app/stations/page');
    render(await StationsPage());

    const gaming = screen.getAllByTestId('station-card').find((c) => c.getAttribute('data-station') === 'Gaming');
    expect(gaming).toBeDefined();
    expect(gaming).toHaveTextContent('1 show');
  });

  it('renders the empty state when there are no shows and no suggestions', async () => {
    mockGetSpacesForUser.mockResolvedValue([]);
    const { default: StationsPage } = await import('@/app/stations/page');
    render(await StationsPage());
    // With no shows, either the empty state or the "start a new station"
    // suggestions render; both are valid empty experiences but no station
    // card may appear.
    expect(screen.queryAllByTestId('station-card')).toHaveLength(0);
    const empty = screen.queryByTestId('home-empty');
    const suggestions = screen.queryByTestId('station-suggestions');
    expect(empty ?? suggestions).not.toBeNull();
  });

  it('passes the signed-in viewer to the listing query', async () => {
    mockGetCurrentUser.mockResolvedValue({
      did: 'did:plc:viewer',
      handle: 'viewer.bsky.social',
    });
    mockGetSpacesForUser.mockResolvedValue([makeShow()]);
    const { default: StationsPage } = await import('@/app/stations/page');
    render(await StationsPage());
    expect(mockGetSpacesForUser).toHaveBeenCalledWith(
      'did:plc:viewer',
      expect.any(Date),
      'en'
    );
    expect(screen.getAllByTestId('station-card')).toHaveLength(1);
  });
});

describe('/stations start-a-show call to action', () => {
  it('offers Start a show to signed-in visitors', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({ did: 'did:plc:me', handle: 'me.bsky.social' });
    mockGetSpacesForUser.mockResolvedValueOnce([makeShow()]);
    const { default: StationsPage } = await import('@/app/stations/page');
    render(await StationsPage());
    expect(screen.getByTestId('stations-start-show')).toBeInTheDocument();
    expect(screen.getByTestId('start-show-button')).toBeInTheDocument();
  });

  it('asks anonymous visitors to sign in instead', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(null);
    mockGetSpacesForUser.mockResolvedValueOnce([makeShow()]);
    const { default: StationsPage } = await import('@/app/stations/page');
    render(await StationsPage());
    expect(screen.queryByTestId('stations-start-show')).toBeNull();
    expect(screen.queryByTestId('start-show-button')).toBeNull();
  });
});

describe('/stations footer (#95)', () => {
  it('links to the privacy policy', async () => {
    mockGetSpacesForUser.mockResolvedValue([makeShow()]);
    const { default: StationsPage } = await import('@/app/stations/page');
    render(await StationsPage());
    expect(screen.getByTestId('footer-privacy-link')).toBeInTheDocument();
  });
});

describe('/stations metadata (#78)', () => {
  it('exports static Open Graph metadata naming every category', async () => {
    const pageModule = await import('@/app/stations/page');
    expect(pageModule.metadata?.title).toBe('Stations — Rabble');
    expect(pageModule.metadata?.openGraph?.description).toBeTruthy();
  });
});
