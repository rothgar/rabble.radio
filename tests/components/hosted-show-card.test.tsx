// tests/components/hosted-show-card.test.tsx
//
// Account-page card for a hosted station and its publish toggles.

import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HostedShowCard, formatHosted } from '@/components/HostedShowCard';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
import type { PublicSpace } from '@/types';

function space(overrides: Partial<PublicSpace> = {}): PublicSpace {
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
    likeCount: 1,
    sessionCount: 1,
    totalListeners: 1,
    hostedSeconds: 90,
    lastLiveAt: null,
    tags: ['Music'],
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    host: { did: 'did:plc:me', handle: 'me.bsky.social', displayName: null, avatarUrl: null, planBadge: null },
    onStageHosts: [{ did: 'did:plc:me', handle: 'me.bsky.social', displayName: null, avatarUrl: null, planBadge: null }],
    shareableUrl: 'https://rabble.rodeo/show/sp1',
    replay: null,
    reminded: false,
    isNamedShow: false,
    podcastFeedEnabled: false,
    podcastFeedUrl: null,
    tipsEnabled: false,
    ...overrides,
  };
}

const available = {
  id: 'rec1',
  status: 'available' as const,
  startedAt: '2026-11-01T10:00:00.000Z',
  endedAt: '2026-11-01T11:00:00.000Z',
  sizeBytes: 2048,
  published: false,
  publishedAt: null,
};

describe('formatHosted', () => {
  it('formats seconds compactly', () => {
    expect(formatHosted(45)).toBe('45s');
    expect(formatHosted(90)).toBe('2m');
    expect(formatHosted(5400)).toBe('1h 30m');
    expect(formatHosted(7200)).toBe('2h');
  });
});

describe('<HostedShowCard />', () => {
  it('shows the off-air status, stats and the open link', () => {
    render(<HostedShowCard space={space()} recordings={[]} isOwner />);
    expect(screen.getByTestId('hosted-show-status')).toHaveTextContent('Off air');
    expect(screen.getByTestId('hosted-show-stats')).toHaveTextContent('1 show · 1 listener · 1 like · 2m on air');
    expect(screen.getByTestId('hosted-show-open')).toHaveAttribute('href', '/show/sp1');
    expect(screen.getByText('No recordings yet.')).toBeInTheDocument();
  });

  it('shows the shareable landing-page URL and copies it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(<HostedShowCard space={space()} recordings={[]} isOwner />);
    expect(screen.getByTestId('hosted-show-share-url')).toHaveAttribute('href', 'https://rabble.rodeo/show/sp1');
    expect(screen.getByTestId('hosted-show-share-url')).toHaveTextContent('https://rabble.rodeo/show/sp1');
    fireEvent.click(screen.getByTestId('hosted-show-copy'));
    expect(writeText).toHaveBeenCalledWith('https://rabble.rodeo/show/sp1');
    await waitFor(() => expect(screen.getByTestId('hosted-show-copy')).toHaveTextContent('Copied'));
  });

  it('offers to start a show for off-air shows and only the room link while live', () => {
    const { unmount } = render(<HostedShowCard space={space({ status: 'expired' })} recordings={[]} />);
    expect(screen.getByTestId('start-show-button')).toHaveTextContent('Start a show');
    expect(screen.getByTestId('hosted-show-open')).toHaveTextContent('Show page');
    unmount();
    render(<HostedShowCard space={space({ status: 'live', isLive: true })} recordings={[]} />);
    expect(screen.queryByTestId('start-show-button')).toBeNull();
    expect(screen.getByTestId('hosted-show-open')).toHaveTextContent('Back to the room');
  });

  it('publishes a recording through the API and updates in place', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ recording: { ...available, published: true, publishedAt: '2026-11-02T00:00:00.000Z' } }),
    }) as unknown as typeof fetch;

    render(<HostedShowCard space={space({ status: 'expired' })} recordings={[available]} isOwner />);
    const toggle = screen.getByTestId('recording-publish-toggle');
    expect(toggle).toHaveTextContent('Publish episode');
    fireEvent.click(toggle);

    await waitFor(() =>
      expect(screen.getByTestId('recording-rec1')).toHaveAttribute('data-published', 'true')
    );
    expect(screen.getByTestId('recording-publish-toggle')).toHaveTextContent('Unpublish');
    const [url, init] = (global.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe('/api/recordings/rec1/publish');
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({ published: true });
    expect(screen.getByTestId('recording-download')).toHaveAttribute('href', '/api/recordings/rec1/audio');
  });

  it('disables publishing while a recording is still processing', () => {
    render(
      <HostedShowCard
        space={space()}
        recordings={[{ ...available, status: 'starting', sizeBytes: null }]}
        isOwner
      />
    );
    expect(screen.getByTestId('recording-publish-toggle')).toBeDisabled();
    expect(screen.queryByTestId('recording-download')).toBeNull();
  });

  it('turns the per-show podcast feed on through the API and shows its URL', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        space: {
          podcastFeedEnabled: true,
          podcastFeedUrl: 'https://rabble.rodeo/podcast/me.bsky.social/show/sp1/feed.xml',
        },
      }),
    }) as unknown as typeof fetch;

    render(<HostedShowCard space={space()} recordings={[]} isOwner />);
    expect(screen.queryByTestId('hosted-show-podcast-feed-url')).toBeNull();
    const toggle = screen.getByTestId('hosted-show-podcast-feed-toggle');
    expect(toggle).toHaveTextContent('Turn on');
    fireEvent.click(toggle);

    await waitFor(() =>
      expect(screen.getByTestId('hosted-show-podcast-feed')).toHaveAttribute('data-enabled', 'true')
    );
    expect(screen.getByTestId('hosted-show-podcast-feed-toggle')).toHaveTextContent('Turn off');
    expect(screen.getByTestId('hosted-show-podcast-feed-url')).toHaveTextContent(
      'https://rabble.rodeo/podcast/me.bsky.social/show/sp1/feed.xml'
    );
    const [url, init] = (global.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe('/api/spaces/sp1');
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({ podcastFeedEnabled: true });
  });

  it('shows the feed URL immediately when the show already has the feed enabled', () => {
    render(
      <HostedShowCard
        space={space({
          podcastFeedEnabled: true,
          podcastFeedUrl: 'https://rabble.rodeo/podcast/me.bsky.social/show/sp1/feed.xml',
        })}
        recordings={[]}
        isOwner
      />
    );
    expect(screen.getByTestId('hosted-show-podcast-feed-toggle')).toHaveTextContent('Turn off');
    expect(screen.getByTestId('hosted-show-podcast-feed-url')).toHaveTextContent(
      'https://rabble.rodeo/podcast/me.bsky.social/show/sp1/feed.xml'
    );
  });

  it('shows an upgrade hint instead of "No recordings yet" for a Free host (issue #481)', () => {
    render(<HostedShowCard space={space()} recordings={[]} canRecord={false} />);
    expect(screen.queryByText('No recordings yet.')).toBeNull();
    expect(screen.getByTestId('no-recording-upgrade-note')).toHaveTextContent(
      "Shows on the Pirate plan aren't recorded. Upgrade to DJ or Producer to get replays."
    );
  });

  it('disables publishing for a host below Pro, with an upgrade hint (issue #481)', () => {
    render(<HostedShowCard space={space()} recordings={[available]} hasPodcastFeed={false} isOwner />);
    const toggle = screen.getByTestId('recording-publish-toggle');
    expect(toggle).toBeDisabled();
    expect(screen.getByTestId('recording-publish-locked-note')).toHaveTextContent(
      'Publishing episodes to your podcast feed is part of the Producer plan.'
    );
    expect(screen.getByTestId('paid-tag')).toBeInTheDocument();
  });

  it('still lets a host below Pro unpublish an already-published episode (issue #481)', () => {
    render(
      <HostedShowCard
        space={space()}
        recordings={[{ ...available, published: true }]}
        hasPodcastFeed={false}
        isOwner
      />
    );
    const toggle = screen.getByTestId('recording-publish-toggle');
    expect(toggle).not.toBeDisabled();
    expect(toggle).toHaveTextContent('Unpublish');
    expect(screen.queryByTestId('recording-publish-locked-note')).toBeNull();
  });

  it('locks the publish toggle for a restricted show, with no upgrade tag (issue #685)', () => {
    render(<HostedShowCard space={space({ audience: 'invited' })} recordings={[available]} isOwner />);
    const toggle = screen.getByTestId('recording-publish-toggle');
    expect(toggle).toBeDisabled();
    expect(screen.getByTestId('recording-publish-locked-note')).toHaveTextContent(
      "This show restricts who can join, so its recordings can't be published to a podcast feed."
    );
    expect(screen.queryByTestId('paid-tag')).toBeNull();
  });

  it('still lets a host unpublish a restricted show\'s already-published episode (issue #685)', () => {
    render(
      <HostedShowCard
        space={space({ audience: 'invited' })}
        recordings={[{ ...available, published: true }]}
        isOwner
      />
    );
    const toggle = screen.getByTestId('recording-publish-toggle');
    expect(toggle).not.toBeDisabled();
    expect(toggle).toHaveTextContent('Unpublish');
    expect(screen.queryByTestId('recording-publish-locked-note')).toBeNull();
  });

  it('says a restricted show\'s published episode is in no feed instead of claiming it is (issue #685)', () => {
    render(
      <HostedShowCard
        space={space({ audience: 'followers' })}
        recordings={[{ ...available, published: true, publishedAt: '2026-11-02T00:00:00.000Z' }]}
      />
    );
    expect(screen.getByTestId('recording-rec1')).toHaveTextContent(
      'Not in any feed — this show restricts who can join'
    );
    expect(screen.getByTestId('recording-rec1')).not.toHaveTextContent('Published to your podcast feed');
  });

  it('locks the per-show podcast feed toggle and hides its URL for a restricted show (issue #685)', () => {
    render(
      <HostedShowCard
        space={space({
          audience: 'following',
          podcastFeedEnabled: true,
          podcastFeedUrl: 'https://rabble.rodeo/podcast/me.bsky.social/show/sp1/feed.xml',
        })}
        recordings={[]}
        isOwner
      />
    );
    expect(screen.getByTestId('hosted-show-podcast-feed')).toHaveTextContent(
      'This show restricts who can join, so its feed has no episodes in it.'
    );
    expect(screen.queryByTestId('hosted-show-podcast-feed-url')).toBeNull();
  });

  it('still lets a host turn off an already-enabled feed for a restricted show (issue #685)', () => {
    render(
      <HostedShowCard
        space={space({ audience: 'invited', podcastFeedEnabled: true, podcastFeedUrl: 'https://x/feed.xml' })}
        recordings={[]}
        isOwner
      />
    );
    expect(screen.getByTestId('hosted-show-podcast-feed-toggle')).not.toBeDisabled();
    expect(screen.getByTestId('hosted-show-podcast-feed-toggle')).toHaveTextContent('Turn off');
  });

  it('blocks turning on the podcast feed for a restricted show with no feed yet (issue #685)', () => {
    render(<HostedShowCard space={space({ audience: 'invited' })} recordings={[]} isOwner />);
    expect(screen.getByTestId('hosted-show-podcast-feed-toggle')).toBeDisabled();
  });

  it('deletes a recording through the API after confirming, and removes its row', async () => {
    const confirm = vi.fn().mockReturnValue(true);
    vi.stubGlobal('confirm', confirm);
    global.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) }) as unknown as typeof fetch;

    render(<HostedShowCard space={space()} recordings={[available]} isOwner />);
    fireEvent.click(screen.getByTestId('recording-delete'));

    expect(confirm).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId('recording-rec1')).toBeNull());
    const [url, init] = (global.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe('/api/recordings/rec1');
    expect((init as RequestInit).method).toBe('DELETE');
    vi.unstubAllGlobals();
  });

  it('does not delete a recording when the confirm dialog is cancelled', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(false));
    global.fetch = vi.fn();

    render(<HostedShowCard space={space()} recordings={[available]} isOwner />);
    fireEvent.click(screen.getByTestId('recording-delete'));

    expect(screen.getByTestId('recording-rec1')).toBeInTheDocument();
    expect(global.fetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('surfaces an error when deleting a recording fails', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true));
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ error: 'delete_failed', message: 'Failed to delete recording.' }),
    }) as unknown as typeof fetch;

    render(<HostedShowCard space={space()} recordings={[available]} isOwner />);
    fireEvent.click(screen.getByTestId('recording-delete'));

    await waitFor(() =>
      expect(screen.getByTestId('recording-error')).toHaveTextContent('Failed to delete recording.')
    );
    expect(screen.getByTestId('recording-rec1')).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('deletes the show through the API after confirming', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true));
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => undefined);
    global.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) }) as unknown as typeof fetch;

    render(<HostedShowCard space={space()} recordings={[]} isOwner />);
    fireEvent.click(screen.getByTestId('hosted-show-delete'));

    await waitFor(() => expect(reload).toHaveBeenCalled());
    const [url, init] = (global.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe('/api/spaces/sp1');
    expect((init as RequestInit).method).toBe('DELETE');
    reload.mockRestore();
    vi.unstubAllGlobals();
  });

  it('does not delete the show when the confirm dialog is cancelled', () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(false));
    global.fetch = vi.fn();

    render(<HostedShowCard space={space()} recordings={[]} isOwner />);
    fireEvent.click(screen.getByTestId('hosted-show-delete'));

    expect(global.fetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('surfaces an error when deleting the show fails', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true));
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ error: 'internal_error', message: 'Failed to delete space.' }),
    }) as unknown as typeof fetch;

    render(<HostedShowCard space={space()} recordings={[]} isOwner />);
    fireEvent.click(screen.getByTestId('hosted-show-delete'));

    await waitFor(() =>
      expect(screen.getByTestId('hosted-show-delete-error')).toHaveTextContent('Failed to delete space.')
    );
    vi.unstubAllGlobals();
  });

  it('surfaces an error and leaves the feed off when the toggle request fails', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ error: 'update_failed', message: 'Failed to update show.' }),
    }) as unknown as typeof fetch;

    render(<HostedShowCard space={space()} recordings={[]} isOwner />);
    fireEvent.click(screen.getByTestId('hosted-show-podcast-feed-toggle'));

    await waitFor(() =>
      expect(screen.getByTestId('hosted-show-podcast-feed-error')).toHaveTextContent('Failed to update show.')
    );
    expect(screen.getByTestId('hosted-show-podcast-feed')).toHaveAttribute('data-enabled', 'false');
  });

  it('shows per-episode and per-show download totals to the host (issue #940)', () => {
    render(
      <HostedShowCard
        space={space()}
        recordings={[
          { ...available, published: true, publishedAt: '2026-11-02T00:00:00.000Z', downloadCount: 12 },
          { ...available, id: 'rec2', published: true, publishedAt: '2026-11-02T00:00:00.000Z', downloadCount: 7 },
        ]}
        downloadTotal={19}
        isOwner
      />
    );
    // Per-episode counts render on each published episode's row.
    expect(screen.getByTestId('recording-rec1')).toHaveTextContent('12 downloads');
    expect(screen.getByTestId('recording-rec2')).toHaveTextContent('7 downloads');
    // The per-show total lands in the stats line.
    expect(screen.getByTestId('hosted-show-stats')).toHaveTextContent('19 downloads');
  });

  it('shows no download count for an unpublished episode (issue #940)', () => {
    render(
      <HostedShowCard
        space={space()}
        recordings={[{ ...available, downloadCount: 5 }]}
        downloadTotal={5}
        isOwner
      />
    );
    // An unpublished episode has no feed to be downloaded from, so no count.
    expect(screen.getByTestId('recording-rec1')).not.toHaveTextContent('downloads');
  });

  it('hides owner-only controls from a co-host (issue #682)', () => {
    render(
      <HostedShowCard
        space={space({ podcastFeedEnabled: true, podcastFeedUrl: 'https://rabble.rodeo/feed.xml' })}
        recordings={[available]}
        coHosts={[{ did: 'did:plc:co', handle: 'co.bsky.social', status: 'accepted' }]}
      />
    );
    // A co-host (isOwner defaults to false) sees the leave button but none of
    // the owner-only controls: delete show, podcast feed toggle, and the
    // per-recording publish/delete actions.
    expect(screen.getByTestId('cohost-leave')).toBeInTheDocument();
    expect(screen.queryByTestId('hosted-show-delete')).toBeNull();
    expect(screen.queryByTestId('hosted-show-podcast-feed-toggle')).toBeNull();
    expect(screen.queryByTestId('recording-publish-toggle')).toBeNull();
    expect(screen.queryByTestId('recording-delete')).toBeNull();
  });

  describe('auto-classified topic labels (issue #1029)', () => {
  it('renders the labels and lets the owner remove one through the API', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200 }) as unknown as typeof fetch;
    render(
      <HostedShowCard
        space={space()}
        recordings={[]}
        isOwner
        topicLabels={['Gaming', 'Music']}
      />
    );

    const topics = screen.getByTestId('hosted-show-topics');
    expect(topics).toHaveTextContent('Gaming');
    expect(topics).toHaveTextContent('Music');

    fireEvent.click(screen.getByTestId('hosted-show-topic-remove-gaming'));
    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/spaces/sp1/topics/gaming',
        expect.objectContaining({ method: 'DELETE' })
      )
    );
    // The removed label drops out of the chip list.
    await waitFor(() => {
      expect(screen.getByTestId('hosted-show-topics')).toHaveTextContent('Music');
      expect(screen.queryByTestId('hosted-show-topic-remove-gaming')).toBeNull();
    });
  });

  it('shows an error and keeps the label when the removal fails', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 500 }) as unknown as typeof fetch;
    render(<HostedShowCard space={space()} recordings={[]} isOwner topicLabels={['Gaming']} />);
    fireEvent.click(screen.getByTestId('hosted-show-topic-remove-gaming'));
    await waitFor(() =>
      expect(screen.getByTestId('hosted-show-topic-error')).toBeInTheDocument()
    );
    // The label is still there because the request failed.
    expect(screen.getByTestId('hosted-show-topic-remove-gaming')).toBeInTheDocument();
  });

  it('does not offer removal to a non-owner', () => {
    render(<HostedShowCard space={space()} recordings={[]} topicLabels={['Gaming']} />);
    expect(screen.getByTestId('hosted-show-topics')).toHaveTextContent('Gaming');
    expect(screen.queryByTestId('hosted-show-topic-remove-gaming')).toBeNull();
  });
});
});
