// tests/components/site-header.test.tsx
//
// Guards the 44px touch target on the brand link in the global header.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const pushMock = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
}));

import { SiteHeader } from '@/components/SiteHeader';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ status: 401, json: async () => null });
  vi.stubGlobal('fetch', fetchMock);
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
