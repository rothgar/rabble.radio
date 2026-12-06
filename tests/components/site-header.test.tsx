// tests/components/site-header.test.tsx
//
// Guards the 44px touch target on the brand link in the global header.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const pushMock = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
}));

// issue #352: the header echoes the signal-arc vocabulary — `connecting`
// wins (the one allowed repeat), otherwise a one-shot `echo`.
const activeRoom = vi.hoisted(() => ({
  connecting: false,
  echo: null as { motion: 'out' | 'off'; key: number } | null,
}));
vi.mock('@/components/ActiveRoomProvider', () => ({
  useHeaderLogoMotion: () => ({
    motion: activeRoom.connecting ? 'in-repeat' : activeRoom.echo?.motion,
    playKey: activeRoom.echo?.key,
  }),
  // StartShowButton (rendered for a signed-in host) uses this via useStartShow.
  useActiveRoomOptional: () => null,
}));

import { SiteHeader } from '@/components/SiteHeader';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ status: 401, json: async () => null });
  vi.stubGlobal('fetch', fetchMock);
  activeRoom.connecting = false;
  activeRoom.echo = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('<SiteHeader />', () => {
  it('keeps the brand link at a 44px touch target', () => {
    render(<SiteHeader />);
    const className = screen.getByTestId('site-brand').className;
    expect(className).toContain('min-h-touch');
    expect(className).toContain('min-w-touch');
  });

  // Below 640px `Wordmark compact` visually hides the "rabble radio" text
  // and the monogram is `aria-hidden`, so the link's accessible name has to
  // come from that text node, not from an `aria-label`: it must stay
  // `sr-only` (present for assistive tech, clipped visually), never
  // `hidden` (removed from the accessibility tree too).
  it('names the brand link on phones, where the wordmark text is visually hidden', () => {
    render(<SiteHeader />);
    const brand = screen.getByTestId('site-brand');
    const text = within(brand).getByText('rabble radio');
    expect(text.className).toContain('sr-only');
    expect(text.className).not.toContain('hidden');
  });

  it('plays no motion on the logo on page load or while idle', () => {
    const { container } = render(<SiteHeader />);
    expect(container.querySelector('[data-anim]')).toBeNull();
  });

  it("repeats signal-in on the logo while a room is connecting — the one allowed repeat", () => {
    activeRoom.connecting = true;
    const { container } = render(<SiteHeader />);
    expect(container.querySelector('[data-anim="in-repeat"]')).not.toBeNull();
  });

  it('plays a one-shot echo on the logo, overridden by connecting if both are set', () => {
    activeRoom.echo = { motion: 'out', key: 1 };
    const { container, rerender } = render(<SiteHeader />);
    expect(container.querySelector('[data-anim="out"]')).not.toBeNull();

    activeRoom.connecting = true;
    rerender(<SiteHeader />);
    expect(container.querySelector('[data-anim="in-repeat"]')).not.toBeNull();
    expect(container.querySelector('[data-anim="out"]')).toBeNull();
  });
});

it('never offers "Sign in" to a visitor whose session is still being looked up', () => {
  fetchMock.mockImplementation(() => new Promise(() => {}));
  render(<SiteHeader />);
  expect(screen.queryByTestId('site-signin')).toBeNull();
});

it('keeps a server-seeded signed-in visitor signed in through a 404 from /api/me (#359)', async () => {
  // The session cookie's DID has no matching User row (a reassigned host
  // identity, say): /api/me 404s, but the page itself already knows the
  // visitor is signed in from the same cookie (SiteHeaderServer.tsx).
  fetchMock.mockResolvedValue({ status: 404, ok: false, json: async () => ({ error: 'user_not_found' }) });

  render(
    <SiteHeader
      initialMe={{ did: 'did:h', handle: 'host.test', displayName: null, avatarUrl: null }}
    />
  );

  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  expect(screen.getByTestId('user-menu')).toBeTruthy();
  expect(screen.queryByTestId('site-signin')).toBeNull();
});

it('shows no Admin item for a signed-in visitor who is not an admin', async () => {
  fetchMock.mockImplementation((url: string) => {
    if (url === '/api/me') {
      return Promise.resolve({
        ok: true, status: 200,
        json: async () => ({ did: 'did:h', handle: 'host.test', displayName: null, avatarUrl: null, isAdmin: false }),
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  });

  render(<SiteHeader />);
  await waitFor(() => expect(screen.getByTestId('user-menu-trigger')).toBeTruthy());
  fireEvent.click(screen.getByTestId('user-menu-trigger'));

  expect(screen.queryByTestId('user-menu-admin')).toBeNull();
});

it('shows an Admin item linking to /admin for a signed-in admin', async () => {
  fetchMock.mockImplementation((url: string) => {
    if (url === '/api/me') {
      return Promise.resolve({
        ok: true, status: 200,
        json: async () => ({ did: 'did:a', handle: 'admin.test', displayName: null, avatarUrl: null, isAdmin: true }),
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  });

  render(<SiteHeader />);
  await waitFor(() => expect(screen.getByTestId('user-menu-trigger')).toBeTruthy());
  fireEvent.click(screen.getByTestId('user-menu-trigger'));

  const admin = screen.getByTestId('user-menu-admin');
  expect(admin.getAttribute('href')).toBe('/admin');
});

it('shows an Admin item linking to /admin for a signed-in moderator (issue #459)', async () => {
  fetchMock.mockImplementation((url: string) => {
    if (url === '/api/me') {
      return Promise.resolve({
        ok: true, status: 200,
        json: async () => ({
          did: 'did:m',
          handle: 'mod.test',
          displayName: null,
          avatarUrl: null,
          isAdmin: false,
          isModerator: true,
        }),
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  });

  render(<SiteHeader />);
  await waitFor(() => expect(screen.getByTestId('user-menu-trigger')).toBeTruthy());
  fireEvent.click(screen.getByTestId('user-menu-trigger'));

  const admin = screen.getByTestId('user-menu-admin');
  expect(admin.getAttribute('href')).toBe('/admin');
});

it('offers no recent-shows picker beside "Start a show" for a signed-in host', async () => {
  fetchMock.mockImplementation((url: string) => {
    if (url === '/api/me') {
      return Promise.resolve({
        ok: true, status: 200,
        json: async () => ({ did: 'did:h', handle: 'host.test', displayName: null, avatarUrl: null }),
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  });

  render(<SiteHeader />);
  await waitFor(() => expect(screen.getByTestId('start-show-button')).toBeTruthy());

  expect(screen.queryByTestId('start-show-menu-trigger')).toBeNull();
  expect(screen.queryByText('Your recent shows')).toBeNull();
});

// The account menu's trigger is the only tappable avatar in the header. The
// plan ring's well is padding on a wrapper, and padding on a wrapper is not
// hit area (issue #585), so the button itself has to carry both dimensions
// — REVIEW.md records an earlier test here that asserted only the height.
it('keeps the account-menu trigger at a full touch target, ring or no ring', async () => {
  fetchMock.mockImplementation((url: string) => {
    if (url === '/api/me') {
      return Promise.resolve({
        ok: true, status: 200,
        json: async () => ({
          did: 'did:h', handle: 'host.test', displayName: null, avatarUrl: null, planBadge: 'producer',
        }),
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  });

  render(<SiteHeader />);
  await waitFor(() => expect(screen.getByTestId('user-menu-trigger')).toBeTruthy());

  const trigger = screen.getByTestId('user-menu-trigger');
  expect(trigger.tagName).toBe('BUTTON');
  expect(trigger.className).toContain('min-h-touch');
  expect(trigger.className).toContain('min-w-touch');
  // The ring is inside the button, so the well cannot shrink what is tappable.
  expect(trigger.querySelector('[data-testid="plan-ring"]')).not.toBeNull();
});
