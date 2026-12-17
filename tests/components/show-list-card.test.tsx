// tests/components/show-list-card.test.tsx

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { PublicSpace } from '@/types';
import { actionFor, ShowListCard } from '@/components/ShowListCard';

afterEach(cleanup);

function show(overrides: Partial<PublicSpace>): PublicSpace {
  return {
    id: 'sp1', slug: 'sp1', title: 'Morning', description: null, isLive: false, status: 'active',
    scheduledAt: null, expiresAt: null, listenerCount: 3, speakerCount: 1, reactionCount: 0,
    tunedInCount: 3, likeCount: 0, sessionCount: 0, totalListeners: 0, hostedSeconds: 0, lastLiveAt: null,
    tags: [], createdAt: '', updatedAt: '', shareableUrl: '',
    host: { did: 'did:h', handle: 'host.test', displayName: 'Host', avatarUrl: null, planBadge: null },
    onStageHosts: [{ did: 'did:h', handle: 'host.test', displayName: 'Host', avatarUrl: null, planBadge: null }],
    replay: null, reminded: false, isNamedShow: false, podcastFeedEnabled: false, podcastFeedUrl: null, tipsEnabled: false,
    ...overrides,
  };
}

describe('actionFor', () => {
  it('picks Listen, Replay, Join or Notify me', () => {
    expect(actionFor(show({ isLive: true, status: 'live' }))).toMatchObject({ label: 'Listen', href: '/show/sp1?listen=1' });
    expect(actionFor(show({ replay: { recordingId: 'r', audioUrl: '/a', contentType: 'audio/mp4', startedAt: '', endedAt: null, durationSeconds: null, sizeBytes: null } }))).toMatchObject({ label: 'Replay' });
    expect(actionFor(show({ status: 'scheduled' }))).toMatchObject({ label: 'Notify me' });
    expect(actionFor(show({ status: 'scheduled', reminded: true }))).toMatchObject({ label: 'Notifying you' });
    // Default status is 'active' (off air): Join, not Notify me (issue #380).
    expect(actionFor(show({}))).toMatchObject({ label: 'Join', kind: 'join' });
    expect(actionFor(show({ status: 'ended' }))).toMatchObject({ label: 'Notify me' });
  });
});

describe('ShowListCard', () => {
  it('renders the live row with cumulative counts and a Listen link', () => {
    render(
      <ShowListCard
        space={show({ isLive: true, status: 'live', audienceCount: 9, hostsCount: 2 })}
        rank={1}
      />
    );
    expect(screen.getByTestId('show-list-card-sp1').dataset.kind).toBe('listen');
    expect(screen.getByTestId('show-list-action').textContent).toBe('Listen');
    // Counts render as icon + bare number; the wording is the accessible name.
    expect(screen.getByRole('img', { name: '9 audience' })).toBeTruthy();
    expect(screen.getByRole('img', { name: '2 hosts' })).toBeTruthy();
  });

  it('uses the live background and shows topics and shares when on air', () => {
    render(
      <ShowListCard
        space={show({ isLive: true, status: 'live', tags: ['music', 'news'], shareCount: 5 })}
      />
    );
    const card = screen.getByTestId('show-list-card-sp1');
    expect(card.className).toContain('--color-live-muted');
    const meta = screen.getByTestId('show-list-live-meta');
    expect(meta.querySelector('[aria-label="5 shares"]')).toBeTruthy();
    expect(screen.getByTestId('tag-chip-music')).toBeTruthy();
    expect(screen.getByTestId('tag-chip-news')).toBeTruthy();
  });

  it('omits the live meta row when off air', () => {
    render(<ShowListCard space={show({ tags: ['music'] })} />);
    expect(screen.queryByTestId('show-list-live-meta')).toBeNull();
  });

  it('shows cumulative counts off air too, and omits them entirely when the show has never run', () => {
    const { rerender } = render(<ShowListCard space={show({ audienceCount: 12, hostsCount: 1 })} />);
    expect(screen.getByRole('img', { name: '12 audience' })).toBeTruthy();
    expect(screen.getByRole('img', { name: '1 host' })).toBeTruthy();
    rerender(<ShowListCard space={show({ audienceCount: 0, hostsCount: 0 })} />);
    expect(screen.queryByRole('img', { name: /audience/ })).toBeNull();
    expect(screen.queryByRole('img', { name: /host/ })).toBeNull();
  });

  it('shows the supporter badge beside a tipped host, not an untipped one', () => {
    const { rerender } = render(
      <ShowListCard
        space={show({ host: { did: 'did:h', handle: 'host.test', displayName: 'Host', avatarUrl: null, planBadge: null, isSupporter: true } })}
      />
    );
    expect(screen.getByTestId('supporter-badge')).toBeTruthy();
    rerender(<ShowListCard space={show({})} />);
    expect(screen.queryByTestId('supporter-badge')).toBeNull();
  });

  it('shows who you follow in the room and that you follow the host', () => {
    render(
      <ShowListCard
        space={show({
          isLive: true,
          status: 'live',
          hostFollowed: true,
          followedInRoom: [
            { did: 'did:a', handle: 'a.test', displayName: 'Ada', avatarUrl: null, planBadge: null },
            { did: 'did:b', handle: 'b.test', displayName: null, avatarUrl: null, planBadge: null },
          ],
        })}
      />
    );
    expect(screen.getByTestId('show-list-following')).toBeTruthy();
    expect(screen.getByTestId('show-list-in-room').textContent).toContain('Ada and 1 more you follow are in the room');
  });
});

describe('ShowListCard action button press/hover feedback (DESIGN.md Motion & Micro-interaction)', () => {
  it('gives the Listen action hover/press transition classes', () => {
    render(<ShowListCard space={show({ isLive: true, status: 'live' })} />);
    const className = screen.getByTestId('show-list-action').className;
    expect(className).toContain('pressable');
  });

  it('gives the Replay action hover/press transition classes', () => {
    render(
      <ShowListCard
        space={show({ replay: { recordingId: 'r', audioUrl: '/a', contentType: 'audio/mp4', startedAt: '', endedAt: null, durationSeconds: null, sizeBytes: null } })}
      />
    );
    const className = screen.getByTestId('show-list-action').className;
    expect(className).toContain('pressable');
  });

  it('gives the Notify me action hover/press transition classes', () => {
    render(<ShowListCard space={show({})} />);
    const className = screen.getByTestId('show-list-action').className;
    expect(className).toContain('pressable');
  });
});

// Issue #585: the ring follows the host onto every card.
describe('plan ring', () => {
  it('rings the host avatar for a paid plan', () => {
    render(
      <ShowListCard
        space={show({
          host: { did: 'did:h', handle: 'host.test', displayName: 'Host', avatarUrl: null, planBadge: 'producer' },
        })}
      />
    );
    const rings = screen.getAllByTestId('plan-ring');
    expect(rings[0].firstElementChild).toHaveAttribute('data-plan-badge', 'producer');
  });

  it('leaves a Pirate host unringed but keeps the well, so rows stay level', () => {
    render(<ShowListCard space={show({})} />);
    const ring = screen.getAllByTestId('plan-ring')[0];
    expect(ring.firstElementChild).not.toHaveAttribute('data-plan-badge');
    // The well is reserved for a Pirate too: the host avatar draws the 1.5px
    // quiet hairline, so inset 1.5 plus the deepest band's 4px.
    expect(ring.style.padding).toBe('5.5px');
  });

  it('leaves the 18px in-room facepile unringed', () => {
    render(
      <ShowListCard
        space={show({
          isLive: true,
          status: 'live',
          followedInRoom: [
            { did: 'did:f', handle: 'friend.test', displayName: 'Friend', avatarUrl: null, planBadge: 'producer' },
          ],
        })}
      />
    );
    // Only the host's 40px avatar carries a well; the facepile has none.
    expect(screen.getAllByTestId('plan-ring')).toHaveLength(1);
  });
});
