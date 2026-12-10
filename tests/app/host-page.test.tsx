// tests/app/host-page.test.tsx
//
// Renders the /hosts/[handle] server component (issue #680) with mocked
// data access: DID-vs-handle resolution, the redirect on a stale handle,
// the not-found and empty states, and the live/upcoming/past/episodes
// sections.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { PublicSpace } from '@/types';

const m = vi.hoisted(() => ({
  resolveHostByIdentifier: vi.fn(),
  isResolutionTimeout: vi.fn(),
  getSpacesForHost: vi.fn(),
  decoratePublicSpaces: vi.fn(),
  getHostShowPodcasts: vi.fn(),
  getCurrentUser: vi.fn(),
  getFollowedHostDids: vi.fn(),
  getBlockedDids: vi.fn(),
  tipsEnabled: vi.fn(),
  planBadgeFor: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
  permanentRedirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));

vi.mock('@/lib/hosts', () => ({
  resolveHostByIdentifier: m.resolveHostByIdentifier,
  isResolutionTimeout: m.isResolutionTimeout,
}));
vi.mock('@/lib/spaces', () => ({
  getSpacesForHost: m.getSpacesForHost,
  toPublicSpace: (s: unknown) => s,
  canonicalizeOrigin: (origin?: string | null) => origin ?? 'https://rabble.rodeo',
  defaultPublicOrigin: () => 'https://rabble.rodeo',
}));
vi.mock('@/lib/space-extras', () => ({ decoratePublicSpaces: m.decoratePublicSpaces }));
vi.mock('@/lib/recording', () => ({ getHostShowPodcasts: m.getHostShowPodcasts }));
vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/host-follows', () => ({ getFollowedHostDids: m.getFollowedHostDids }));
vi.mock('@/lib/blocks', () => ({ getBlockedDids: m.getBlockedDids }));
vi.mock('@/lib/payments', () => ({ tipsEnabled: m.tipsEnabled }));
vi.mock('@/lib/plans', () => ({ planBadgeFor: m.planBadgeFor }));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  notFound: m.notFound,
  permanentRedirect: m.permanentRedirect,
}));
vi.mock('@/components/SiteHeaderServer', () => ({ SiteHeader: () => <header data-testid="site-header" /> }));

function host(overrides: Record<string, unknown> = {}) {
  return {
    did: 'did:plc:alice',
    handle: 'alice.bsky.social',
    displayName: 'Alice',
    avatarUrl: null,
    firstTipAt: null,
    ...overrides,
  };
}

function show(overrides: Partial<PublicSpace> = {}): PublicSpace {
  return {
    id: 'sp1',
    slug: 'sp1',
    title: 'Friday jams',
    description: null,
    isLive: false,
    status: 'active',
    scheduledAt: null,
    expiresAt: null,
    listenerCount: 0,
    speakerCount: 0,
    reactionCount: 0,
    tunedInCount: 0,
    likeCount: 0,
    sessionCount: 0,
    totalListeners: 0,
    hostedSeconds: 0,
    lastLiveAt: null,
    tags: [],
    createdAt: '2025-02-01T00:00:00.000Z',
    updatedAt: '2025-02-01T00:00:00.000Z',
    host: { did: 'did:plc:alice', handle: 'alice.bsky.social', displayName: 'Alice', avatarUrl: null, planBadge: null },
    onStageHosts: [],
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

async function renderHost(handle: string) {
  const { default: HostPage } = await import('@/app/hosts/[handle]/page');
  return render(await HostPage({ params: Promise.resolve({ handle }) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  m.getCurrentUser.mockResolvedValue(null);
  m.getFollowedHostDids.mockResolvedValue(new Set());
  m.getBlockedDids.mockResolvedValue(new Set());
  m.tipsEnabled.mockReturnValue(false);
  m.planBadgeFor.mockResolvedValue(null);
  m.getSpacesForHost.mockResolvedValue([]);
  m.decoratePublicSpaces.mockImplementation(async (spaces: PublicSpace[]) => spaces);
  m.getHostShowPodcasts.mockResolvedValue([]);
});

describe('/hosts/[handle] page', () => {
  it('404s when nobody has ever signed into Rabble as this DID/handle', async () => {
    m.resolveHostByIdentifier.mockResolvedValue(null);
    await expect(renderHost('nobody.bsky.social')).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('404s on a malformed percent-sequence', async () => {
    await expect(renderHost('100%')).rejects.toThrow('NEXT_NOT_FOUND');
    expect(m.resolveHostByIdentifier).not.toHaveBeenCalled();
  });

  it('shows a retry-able error state (not a 404) when the resolution times out (issue #732)', async () => {
    m.resolveHostByIdentifier.mockResolvedValue({ __resolutionTimeout: true });
    m.isResolutionTimeout.mockReturnValueOnce(true);
    await renderHost('alice.bsky.social');
    expect(screen.getByTestId('host-page-unavailable')).toBeInTheDocument();
  });

  it('permanently redirects to the current handle when the URL carries a stale one', async () => {
    m.resolveHostByIdentifier.mockResolvedValue({ user: host(), redirectHandle: 'alice.new' });
    await expect(renderHost('alice.old')).rejects.toThrow('NEXT_REDIRECT:/hosts/alice.new');
  });

  it('renders the "no shows yet" state for a host with nothing public', async () => {
    m.resolveHostByIdentifier.mockResolvedValue({ user: host(), redirectHandle: null });
    await renderHost('alice.bsky.social');
    expect(screen.getByTestId('host-page-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('host-live-section')).toBeNull();
  });

  it('shows the live, upcoming and past sections', async () => {
    m.resolveHostByIdentifier.mockResolvedValue({ user: host(), redirectHandle: null });
    m.getSpacesForHost.mockResolvedValue([show({ id: 'sp1' })]);
    m.decoratePublicSpaces.mockImplementation(async () => [
      show({ id: 'live1', isLive: true, status: 'live' }),
      show({ id: 'up1', status: 'scheduled', scheduledAt: '2099-01-01T00:00:00.000Z' }),
      show({ id: 'past1', status: 'ended', replay: {
        recordingId: 'rec1', audioUrl: '/api/recordings/rec1/audio', contentType: 'video/mp4',
        startedAt: '2025-01-01T00:00:00.000Z', endedAt: '2025-01-01T01:00:00.000Z', durationSeconds: 3600, sizeBytes: 100,
      } }),
    ]);
    await renderHost('alice.bsky.social');
    expect(screen.getByTestId('host-live-section')).toBeInTheDocument();
    expect(screen.getByTestId('host-upcoming-section')).toBeInTheDocument();
    expect(screen.getByTestId('host-past-section')).toBeInTheDocument();
    expect(screen.queryByTestId('host-page-empty')).toBeNull();
  });

  it('shows one card per show, linking to its podcast page or show page', async () => {
    m.resolveHostByIdentifier.mockResolvedValue({ user: host(), redirectHandle: null });
    m.getHostShowPodcasts.mockResolvedValue([
      {
        spaceId: 'sp1',
        title: 'Named show',
        description: 'A show with its own feed',
        artUrl: 'https://rabble.rodeo/podcast/alice.bsky.social/show/sp1/artwork',
        pageUrl: 'https://rabble.rodeo/podcast/alice.bsky.social/show/sp1',
        episodeCount: 3,
        latestAt: '2025-01-01T00:00:00.000Z',
      },
      {
        spaceId: 'sp2',
        title: 'Feedless show',
        description: 'A show with no feed of its own',
        artUrl: 'https://rabble.rodeo/podcast/alice.bsky.social/show/sp2/artwork',
        pageUrl: null,
        episodeCount: 1,
        latestAt: '2025-02-01T00:00:00.000Z',
      },
    ]);
    await renderHost('alice.bsky.social');
    expect(screen.getByTestId('host-podcasts-section')).toBeInTheDocument();
    // A show with its own feed links to its podcast page…
    expect(screen.getByTestId('host-podcast-card-sp1')).toHaveAttribute(
      'href',
      'https://rabble.rodeo/podcast/alice.bsky.social/show/sp1'
    );
    // …while a show without one falls back to its show page.
    expect(screen.getByTestId('host-podcast-card-sp2')).toHaveAttribute(
      'href',
      '/show/sp2'
    );
    expect(screen.getByTestId('host-podcast-feed-link')).toHaveAttribute(
      'href',
      'https://rabble.rodeo/podcast/alice.bsky.social/feed.xml'
    );
  });

  it('shows the stations the host has shows in, as tag chips', async () => {
    m.resolveHostByIdentifier.mockResolvedValue({ user: host(), redirectHandle: null });
    m.decoratePublicSpaces.mockImplementation(async () => [show({ id: 'sp1', tags: ['Music'], status: 'ended' })]);
    await renderHost('alice.bsky.social');
    expect(screen.getByTestId('host-stations-section')).toBeInTheDocument();
    expect(screen.getByTestId('tag-chip-Music')).toBeInTheDocument();
  });

  it('treats a blocked host the same way /hosts does: nothing public shows up', async () => {
    m.resolveHostByIdentifier.mockResolvedValue({ user: host(), redirectHandle: null });
    m.getBlockedDids.mockResolvedValue(new Set(['did:plc:alice']));
    await renderHost('alice.bsky.social');
    expect(screen.getByTestId('host-page-empty')).toBeInTheDocument();
    expect(m.getSpacesForHost).not.toHaveBeenCalled();
    expect(m.getHostShowPodcasts).not.toHaveBeenCalled();
  });

  it('links to the privacy policy from the footer', async () => {
    m.resolveHostByIdentifier.mockResolvedValue({ user: host(), redirectHandle: null });
    await renderHost('alice.bsky.social');
    expect(screen.getByTestId('footer-privacy-link')).toBeInTheDocument();
  });
});
