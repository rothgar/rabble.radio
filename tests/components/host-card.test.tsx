// tests/components/host-card.test.tsx

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HostCard } from '@/components/HostCard';
import type { TopHost } from '@/lib/hosts';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function topHost(overrides: Partial<TopHost> = {}): TopHost {
  return {
    host: { did: 'did:h', handle: 'host.test', displayName: 'Host', avatarUrl: null, planBadge: null, isSupporter: false },
    popularity: 5,
    upcoming: [],
    ...overrides,
  };
}

describe('HostCard', () => {
  it('shows a follow button for signed-out visitors that links to login', () => {
    render(<HostCard host={topHost()} rank={1} isAuthenticated={false} following={false} tipsEnabled />);
    const link = screen.getByTestId('follow-host-signin') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/login?next=%2Fhosts');
  });

  it('shows the current follow state for signed-in viewers', () => {
    render(<HostCard host={topHost()} rank={1} isAuthenticated following tipsEnabled />);
    expect(screen.getByTestId('follow-host-button').textContent).toMatch(/following host/i);
  });

  it('shows the supporter badge and a Tip button once the host has a verified tip', () => {
    render(
      <HostCard
        host={topHost({ host: { did: 'did:h', handle: 'host.test', displayName: 'Host', avatarUrl: null, planBadge: null, isSupporter: true } })}
        rank={1}
        isAuthenticated={false}
        following={false}
        tipsEnabled
      />
    );
    expect(screen.getByTestId('supporter-badge')).toBeTruthy();
    expect(screen.getByTestId('tip-host-button')).toBeTruthy();
  });

  it('hides the Tip button while Stripe is not configured', () => {
    render(<HostCard host={topHost()} rank={1} isAuthenticated={false} following={false} tipsEnabled={false} />);
    expect(screen.queryByTestId('tip-host-button')).toBeNull();
  });

  it('links the name and profile button to the host\'s own page, not out to Bluesky (#680)', () => {
    render(<HostCard host={topHost()} rank={1} isAuthenticated={false} following={false} tipsEnabled />);
    expect(screen.getByTestId('host-name-link').getAttribute('href')).toBe('/hosts/host.test');
    expect(screen.getByTestId('host-profile-link').getAttribute('href')).toBe('/hosts/host.test');
  });

  it('is not clickable to follow for a signed-out visitor', () => {
    render(<HostCard host={topHost()} rank={1} isAuthenticated={false} following={false} tipsEnabled />);
    expect(screen.queryByTestId('host-avatar-follow')).toBeNull();
  });

  it('follows and unfollows through the avatar, kept in sync with the button below it', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ following: true }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ following: false }) });
    render(<HostCard host={topHost()} rank={1} isAuthenticated following={false} tipsEnabled />);

    const avatar = screen.getByTestId('host-avatar-follow');
    expect(avatar.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(avatar);

    await waitFor(() => expect(avatar.getAttribute('aria-pressed')).toBe('true'));
    expect(screen.getByTestId('follow-host-button').textContent).toMatch(/following host/i);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/hosts/did%3Ah/follow',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ on: true }) })
    );

    fireEvent.click(avatar);
    await waitFor(() => expect(avatar.getAttribute('aria-pressed')).toBe('false'));
    expect(screen.getByTestId('follow-host-button').textContent).toMatch(/follow host/i);
  });

  it('syncs the avatar when the follow is toggled through the button instead', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ following: true }) });
    render(<HostCard host={topHost()} rank={1} isAuthenticated following={false} tipsEnabled />);

    fireEvent.click(screen.getByTestId('follow-host-button'));

    await waitFor(() =>
      expect(screen.getByTestId('host-avatar-follow').getAttribute('aria-pressed')).toBe('true')
    );
  });
});
