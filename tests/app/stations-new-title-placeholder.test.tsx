// tests/app/stations-new-title-placeholder.test.tsx
//
// The Start a show page should show, as the title field's placeholder, the
// title the show would actually get if the host leaves the title blank —
// the host's default show title (issue #674) — not a generic hint.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { render, screen } from '@testing-library/react';

const {
  mockGetCurrentUser,
  mockCheckHostEligibility,
  mockCanUsePaidFeatures,
  mockWeeklyShowUsage,
  mockRedirect,
} = vi.hoisted(() => ({
  mockGetCurrentUser: vi.fn(),
  mockCheckHostEligibility: vi.fn(),
  mockCanUsePaidFeatures: vi.fn(async () => false),
  mockWeeklyShowUsage: vi.fn(async () => ({ limit: null, used: 0, resetsAt: null })),
  mockRedirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
}));

vi.mock('next/navigation', () => ({
  redirect: mockRedirect,
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}));
vi.mock('@/lib/paid-features', () => ({ canUsePaidFeatures: mockCanUsePaidFeatures }));
vi.mock('@/lib/weekly-show-limit', () => ({ weeklyShowUsage: mockWeeklyShowUsage }));
vi.mock('@/lib/session', () => ({ getCurrentUser: mockGetCurrentUser }));
vi.mock('@/lib/users', () => ({ getUserByDid: vi.fn(async () => null) }));
vi.mock('@/lib/host-eligibility', () => ({
  checkHostEligibility: mockCheckHostEligibility,
  hostIneligibleMessage: (e: { followers: number; follows: number }) =>
    `Hosting needs 100 followers and 20 follows on Bluesky; you have ${e.followers} and ${e.follows}.`,
}));
vi.mock('@/lib/bluesky-typeahead', () => ({
  searchActorsTypeahead: vi.fn(async () => []),
}));
vi.mock('@/components/ActiveRoomProvider', () => ({
  useActiveRoomOptional: () => ({ signalEcho: vi.fn() }),
}));

import NewShowPage from '@/app/stations/new/page';

function stubMatchMedia(reduced: boolean): void {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockReturnValue({
      matches: reduced,
      media: '(prefers-reduced-motion: reduce)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  stubMatchMedia(false);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('/stations/new title placeholder', () => {
  it('shows the host default show title as the title placeholder', async () => {
    mockGetCurrentUser.mockResolvedValue({
      did: 'did:plc:alice',
      handle: 'alice.bsky.social',
      displayName: 'Alice Example',
    });
    mockCheckHostEligibility.mockResolvedValue({
      eligible: true,
      followers: 500,
      follows: 500,
    });

    render(await NewShowPage());

    expect(screen.getByTestId('title-input')).toHaveAttribute(
      'placeholder',
      'The Alice Example show'
    );
  });
});
