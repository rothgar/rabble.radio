// tests/app/me-page.test.tsx
//
// The signed-in account page: redirects anonymous visitors to login, and
// renders hosted stations (with recordings) and joined shows.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const m = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getUserByDid: vi.fn(),
  getHostedSpaces: vi.fn(),
  getJoinedShows: vi.fn(),
  getRecordingsForHost: vi.fn(),
  getOrCreateFollowingFeedToken: vi.fn(),
  getEpisodeDownloadTotals: vi.fn(),
  showLimitsFor: vi.fn(),
  getSpaceById: vi.fn(),
  canAccessSpace: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));

vi.mock('next/navigation', () => ({ redirect: m.redirect }));
vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/users', () => ({ getUserByDid: m.getUserByDid }));
vi.mock('@/lib/show-limits', () => ({ showLimitsFor: m.showLimitsFor }));
vi.mock('@/lib/spaces', () => ({
  getHostedSpaces: m.getHostedSpaces,
  getSpaceById: m.getSpaceById,
  defaultPublicOrigin: () => 'https://rabble.rodeo',
  toPublicSpace: (s: Record<string, unknown>) => ({
    ...s,
    tags: s.tags ?? [],
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    scheduledAt: null,
    expiresAt: null,
    lastLiveAt: null,
    shareableUrl: `https://rabble.rodeo/show/${s.id}`,
  }),
}));
vi.mock('@/lib/space-access', () => ({ canAccessSpace: m.canAccessSpace }));
vi.mock('@/lib/space-topics', () => ({
  getTopicLabelsBySpace: vi.fn(async () => new Map<string, string[]>()),
}));
vi.mock('@/lib/metrics', () => ({ getJoinedShows: m.getJoinedShows }));
vi.mock('@/lib/recording', () => ({
  getRecordingsForHost: m.getRecordingsForHost,
  toPublicRecording: (r: Record<string, unknown>) => ({
    ...r,
    startedAt: '2026-11-01T10:00:00.000Z',
    endedAt: null,
    expiresAt: '2026-12-01T10:00:00.000Z',
    publishedAt: null,
  }),
}));
vi.mock('@/lib/episode-downloads', () => ({
  getEpisodeDownloadTotals: m.getEpisodeDownloadTotals,
}));
vi.mock('@/lib/feed-token', () => ({
  getOrCreateFollowingFeedToken: m.getOrCreateFollowingFeedToken,
}));
vi.mock('@/components/SiteHeaderServer', () => ({
  SiteHeader: () => <header data-testid="site-header" />,
}));
vi.mock('@/components/StartShowButton', () => ({
  StartShowButton: () => <button data-testid="start-show-button">Start a show</button>,
}));

function hostedSpace(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sp1',
    slug: 'sp1',
    title: 'Friday jams',
    description: null,
    isLive: false,
    status: 'expired',
    listenerCount: 0,
    speakerCount: 0,
    reactionCount: 3,
    likeCount: 2,
    sessionCount: 4,
    totalListeners: 40,
    hostedSeconds: 5400,
    tags: ['Music'],
    host: { did: 'did:plc:me', handle: 'me.bsky.social', displayName: 'Me', avatarUrl: null },
    ...overrides,
  };
}

// The Me page's share buttons talk to the Web Share API and the clipboard;
// stand both in so tests can assert on the URLs they carry.
const shareMock = vi.fn().mockResolvedValue(undefined);
const writeTextMock = vi.fn().mockResolvedValue(undefined);

beforeEach(() => {
  vi.clearAllMocks();
  shareMock.mockClear();
  writeTextMock.mockClear();
  // The Me page offers Web Share API share buttons; give them a clipboard and
  // a share sheet to talk to so no test hits the real (absent) browser APIs.
  // (happy-dom exposes clipboard as a getter, so define it rather than assign.)
  Object.defineProperty(navigator, 'share', { value: shareMock, configurable: true, writable: true });
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: writeTextMock },
    configurable: true,
    writable: true,
  });
  m.getCurrentUser.mockResolvedValue({ did: 'did:plc:me', handle: 'me.bsky.social' });
  m.getUserByDid.mockResolvedValue({
    did: 'did:plc:me',
    handle: 'me.bsky.social',
    displayName: 'Me',
    avatarUrl: null,
  });
  m.getHostedSpaces.mockResolvedValue([]);
  m.getJoinedShows.mockResolvedValue([]);
  m.getRecordingsForHost.mockResolvedValue([]);
  m.getEpisodeDownloadTotals.mockResolvedValue(new Map());
  // The page re-checks the access gate for each joined show (issue #758);
  // by default the lookup succeeds and the gate passes.
  m.getSpaceById.mockImplementation(async (id: string) => ({
    id,
    hostId: 'did:plc:h',
    audience: 'public',
  }));
  m.canAccessSpace.mockResolvedValue(true);
  m.getOrCreateFollowingFeedToken.mockResolvedValue('feedtoken123');
  m.showLimitsFor.mockResolvedValue({
    plan: 'free',
    source: 'free',
    maxListeners: 100,
    maxStageSize: 3,
    maxShowMinutes: 75,
    canRecord: false,
    hasPodcastFeed: false,
  });
});

describe('/me', () => {
  it('sends anonymous visitors to login', async () => {
    m.getCurrentUser.mockResolvedValueOnce(null);
    const { default: MePage } = await import('@/app/me/page');
    await expect(MePage()).rejects.toThrow('REDIRECT:/login?next=%2Fme');
  });

  it('renders the empty states and the podcast feed URL', async () => {
    const { default: MePage } = await import('@/app/me/page');
    render(await MePage());
    expect(screen.getByTestId('me-hosted-empty')).toBeInTheDocument();
    expect(screen.getByTestId('me-joined-empty')).toBeInTheDocument();
    expect(screen.getByTestId('me-podcast-feed-url')).toHaveTextContent(
      'https://rabble.rodeo/podcast/me.bsky.social/feed.xml'
    );
    // The following-feed URL is no longer printed as text; its copy and share
    // buttons carry it instead (issue #993).
    expect(screen.getByTestId('me-following-feed-copy')).toBeInTheDocument();
    expect(screen.getByTestId('me-following-feed-share')).toBeInTheDocument();
    expect(screen.queryByText(/feedtoken123/)).not.toBeInTheDocument();
    expect(screen.getAllByTestId('start-show-button').length).toBeGreaterThan(0);
  });

  it('shares the profile and the following feed without printing the URLs', async () => {
    const { default: MePage } = await import('@/app/me/page');
    render(await MePage());

    fireEvent.click(screen.getByTestId('me-profile-share'));
    await waitFor(() =>
      expect(shareMock).toHaveBeenCalledWith(
        expect.objectContaining({ url: 'https://rabble.rodeo/hosts/me.bsky.social' })
      )
    );

    fireEvent.click(screen.getByTestId('me-following-feed-share'));
    await waitFor(() =>
      expect(shareMock).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://rabble.rodeo/podcast/following/feedtoken123/feed.xml',
        })
      )
    );

    fireEvent.click(screen.getByTestId('me-following-feed-copy'));
    await waitFor(() =>
      expect(writeTextMock).toHaveBeenCalledWith(
        'https://rabble.rodeo/podcast/following/feedtoken123/feed.xml'
      )
    );
  });

  it('shows the user\'s plan and limits (issue #478)', async () => {
    m.showLimitsFor.mockResolvedValueOnce({
      plan: 'plus',
      source: 'gift',
      maxListeners: 250,
      maxStageSize: 6,
      maxShowMinutes: 120,
      canRecord: true,
      hasPodcastFeed: false,
    });
    const { default: MePage } = await import('@/app/me/page');
    render(await MePage());
    const plan = screen.getByTestId('me-plan');
    expect(plan).toHaveTextContent('Your plan: DJ');
    expect(plan).toHaveTextContent('250 listeners');
    expect(plan).toHaveTextContent('6 on stage');
    expect(plan).toHaveTextContent('120 min shows');
    expect(plan).toHaveTextContent('recording');
  });

  it('tells a recording host their shows are transcribed for topic labels', async () => {
    m.showLimitsFor.mockResolvedValueOnce({
      plan: 'pro',
      source: 'stripe',
      maxListeners: 500,
      maxStageSize: 8,
      maxShowMinutes: 240,
      canRecord: true,
      hasPodcastFeed: true,
    });
    const { default: MePage } = await import('@/app/me/page');
    render(await MePage());
    expect(screen.getByTestId('me-transcription-notice')).toBeInTheDocument();
  });

  it('omits the transcription notice when the plan cannot record', async () => {
    const { default: MePage } = await import('@/app/me/page');
    render(await MePage());
    expect(screen.queryByTestId('me-transcription-notice')).not.toBeInTheDocument();
  });

  it('lists hosted stations with their recordings and joined shows', async () => {
    m.getHostedSpaces.mockResolvedValueOnce([hostedSpace()]);
    m.getRecordingsForHost.mockResolvedValueOnce([
      {
        id: 'rec1',
        spaceId: 'sp1',
        status: 'available',
        sizeBytes: 2048,
        published: true,
        contentType: 'video/mp4',
      },
    ]);
    m.getJoinedShows.mockResolvedValueOnce([
      {
        sessionId: 'sess1',
        role: 'listener',
        joinedAt: new Date('2026-11-01T10:00:00Z'),
        leftAt: null,
        stageSeconds: 0,
        session: { startedAt: new Date(), endedAt: null, durationSeconds: 0, uniqueListeners: 1 },
        space: {
          id: 'sp9',
          title: 'Other show',
          status: 'live',
          isLive: true,
          tags: [],
          host: { did: 'did:plc:other', handle: 'other.bsky.social', displayName: null, avatarUrl: null },
        },
      },
    ]);
    const { default: MePage } = await import('@/app/me/page');
    render(await MePage());

    const hosted = screen.getByTestId('hosted-show-sp1');
    expect(hosted).toHaveTextContent('Friday jams');
    expect(screen.getByTestId('hosted-show-stats')).toHaveTextContent('4 shows · 40 listeners · 2 likes · 1h 30m on air');
    // The card shows when its latest episode was recorded (issue #993).
    expect(screen.getByTestId('hosted-show-last-recorded')).toHaveTextContent('Last recorded Nov 1, 2026');
    expect(screen.getByTestId('recording-rec1')).toHaveAttribute('data-published', 'true');

    const joined = screen.getByTestId('joined-show-sess1');
    expect(joined).toHaveTextContent('Other show');
    expect(joined).toHaveTextContent('@other.bsky.social');
    expect(screen.getByTestId('joined-show-role')).toHaveTextContent('Listened');
  });

  it('shows the host per-episode and per-show download totals (issue #940)', async () => {
    m.getHostedSpaces.mockResolvedValueOnce([hostedSpace()]);
    m.getRecordingsForHost.mockResolvedValueOnce([
      {
        id: 'rec1',
        spaceId: 'sp1',
        status: 'available',
        sizeBytes: 2048,
        published: true,
        contentType: 'video/mp4',
      },
      {
        id: 'rec2',
        spaceId: 'sp1',
        status: 'available',
        sizeBytes: 2048,
        published: true,
        contentType: 'video/mp4',
      },
    ]);
    m.getEpisodeDownloadTotals.mockResolvedValueOnce(
      new Map([
        ['rec1', 12],
        ['rec2', 7],
      ])
    );
    const { default: MePage } = await import('@/app/me/page');
    render(await MePage());

    // Per-episode counts render on each recording row.
    expect(screen.getByTestId('recording-rec1')).toHaveTextContent('12 downloads');
    expect(screen.getByTestId('recording-rec2')).toHaveTextContent('7 downloads');
    // The per-show total (12 + 7) appears in the show's stats line.
    expect(screen.getByTestId('hosted-show-stats')).toHaveTextContent('19 downloads');
  });

  it('hides a joined show the viewer can no longer access (issue #758)', async () => {
    m.getJoinedShows.mockResolvedValueOnce([
      {
        sessionId: 'sess1',
        role: 'listener',
        joinedAt: new Date('2026-11-01T10:00:00Z'),
        leftAt: null,
        stageSeconds: 0,
        session: { startedAt: new Date(), endedAt: null, durationSeconds: 0, uniqueListeners: 1 },
        space: {
          id: 'sp9',
          title: 'Secret show',
          status: 'live',
          isLive: true,
          tags: [],
          host: { did: 'did:plc:other', handle: 'other.bsky.social', displayName: null, avatarUrl: null },
        },
      },
    ]);
    m.canAccessSpace.mockResolvedValue(false);
    const { default: MePage } = await import('@/app/me/page');
    render(await MePage());
    expect(screen.queryByTestId('joined-show-sess1')).not.toBeInTheDocument();
    expect(screen.queryByText('Secret show')).not.toBeInTheDocument();
  });

  it('excludes a restricted show\'s published recording from the podcast feed count (issue #685)', async () => {
    m.getHostedSpaces.mockResolvedValueOnce([hostedSpace({ audience: 'invited' })]);
    m.getRecordingsForHost.mockResolvedValueOnce([
      {
        id: 'rec1',
        spaceId: 'sp1',
        status: 'available',
        sizeBytes: 2048,
        published: true,
        contentType: 'video/mp4',
      },
    ]);
    const { default: MePage } = await import('@/app/me/page');
    render(await MePage());

    expect(screen.getByTestId('me-podcast-feed')).toHaveTextContent('Nothing published yet.');
  });
});
