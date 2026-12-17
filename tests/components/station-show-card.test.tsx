// tests/components/station-show-card.test.tsx
//
// StationShowCard's metric row used to show the live occupancy ("listening",
// "on stage") and a running reaction count. Issue #458 replaces all three
// with hosts/audience/shares, each cumulative for the life of the show
// rather than a live snapshot.

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { PublicSpace } from '@/types';
import { StationShowCard } from '@/components/StationShowCard';

afterEach(cleanup);

function show(overrides: Partial<PublicSpace> = {}): PublicSpace {
  return {
    id: 'sp1', slug: 'sp1', title: 'Friday jams', description: null, isLive: true, status: 'live',
    scheduledAt: null, expiresAt: null, listenerCount: 3, speakerCount: 1, reactionCount: 2,
    tunedInCount: 3, likeCount: 0, sessionCount: 0, totalListeners: 40, hostedSeconds: 0, lastLiveAt: null,
    tags: [], createdAt: '', updatedAt: '', shareableUrl: '',
    host: { did: 'did:h', handle: 'alice.bsky.social', displayName: 'Alice', avatarUrl: null, planBadge: null },
    onStageHosts: [{ did: 'did:h', handle: 'alice.bsky.social', displayName: 'Alice', avatarUrl: null, planBadge: null }],
    replay: null, reminded: false, isNamedShow: false, podcastFeedEnabled: false, podcastFeedUrl: null, tipsEnabled: false,
    hostsCount: 2, audienceCount: 9, shareCount: 4,
    ...overrides,
  };
}

function renderCard() {
  render(<ul><StationShowCard show={show()} activeTag="Music" /></ul>);
  return screen.getByTestId('station-show-metrics');
}

describe('StationShowCard host link (issue #680)', () => {
  it('links the host avatar to their own host page, not the show', () => {
    renderCard();
    expect(screen.getByTestId('station-show-host-link').getAttribute('href')).toBe(
      '/hosts/alice.bsky.social'
    );
  });
});

describe('StationShowCard metrics', () => {
  it('shows the cumulative audience, not the live listener count', () => {
    renderCard();
    const count = screen.getByTestId('station-show-audience-count');
    expect(count.textContent).toBe('9');
    expect(count).toHaveAttribute('aria-label', '9 audience');
  });

  it('shows the cumulative hosts and shares, not on-stage count or reactions', () => {
    const metrics = renderCard();
    // Icon + bare number only; the full wording is the accessible name.
    expect(metrics.querySelector('[aria-label="2 hosts"]')).toBeTruthy();
    expect(metrics.querySelector('[aria-label="4 shares"]')).toBeTruthy();
    expect(metrics.textContent).not.toContain('reactions');
    expect(metrics.textContent).not.toContain('listening');
  });

  it('singularizes "host" and "share" for a count of exactly one', () => {
    render(<ul><StationShowCard show={show({ hostsCount: 1, shareCount: 1 })} activeTag="Music" /></ul>);
    const metrics = screen.getByTestId('station-show-metrics');
    expect(metrics.querySelector('[aria-label="1 host"]')).toBeTruthy();
    expect(metrics.querySelector('[aria-label="1 share"]')).toBeTruthy();
    expect(metrics.querySelector('[aria-label="1 hosts"]')).toBeNull();
    expect(metrics.querySelector('[aria-label="1 shares"]')).toBeNull();
  });

  it('defaults every metric to zero when the show has never had a session', () => {
    render(
      <ul>
        <StationShowCard
          show={show({ hostsCount: undefined, audienceCount: undefined, shareCount: undefined })}
          activeTag="Music"
        />
      </ul>
    );
    const audience = screen.getByTestId('station-show-audience-count');
    expect(audience.textContent).toBe('0');
    expect(audience).toHaveAttribute('aria-label', '0 audience');
    const metrics = screen.getByTestId('station-show-metrics');
    expect(metrics.querySelector('[aria-label="0 hosts"]')).toBeTruthy();
    expect(metrics.querySelector('[aria-label="0 shares"]')).toBeTruthy();
  });
});
