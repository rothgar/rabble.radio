// tests/app/stations-new-page.test.tsx
//
// Renders the /stations/new server component with mocked session and host
// eligibility (issue #475): an eligible host sees the create form; a
// signed-in account below the thresholds sees the requirement instead; a
// signed-out visitor goes to login and back. The form learns whether the
// host's paid features (scheduling, who can join) are unlocked.

import { describe, it, expect, vi, beforeEach } from 'vitest';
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
  mockWeeklyShowUsage: vi.fn(
    async (): Promise<{ limit: number | null; used: number; resetsAt: string | null }> => ({
      limit: null,
      used: 0,
      resetsAt: null,
    })
  ),
  mockRedirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
}));

vi.mock('next/navigation', () => ({ redirect: mockRedirect }));
vi.mock('@/lib/paid-features', () => ({ canUsePaidFeatures: mockCanUsePaidFeatures }));
vi.mock('@/lib/weekly-show-limit', () => ({ weeklyShowUsage: mockWeeklyShowUsage }));

vi.mock('@/lib/session', () => ({ getCurrentUser: mockGetCurrentUser }));
vi.mock('@/lib/users', () => ({ getUserByDid: vi.fn(async () => null) }));
vi.mock('@/lib/host-eligibility', () => ({
  checkHostEligibility: mockCheckHostEligibility,
  hostIneligibleMessage: (e: { followers: number; follows: number }) =>
    `Hosting needs 100 followers and 20 follows on Bluesky; you have ${e.followers} and ${e.follows}.`,
}));

// CreateSpaceForm needs the app router and search params; stand it in with a
// plain marker so this test stays about the page's own gating.
vi.mock('@/components/CreateSpaceForm', () => ({
  CreateSpaceForm: ({
    paidFeatures,
    weeklyShowUsage,
  }: {
    paidFeatures?: boolean;
    weeklyShowUsage?: { limit: number | null; used: number; resetsAt: string | null };
  }) => (
    <div
      data-testid="create-space-form"
      data-paid={String(Boolean(paidFeatures))}
      data-weekly-limit={String(weeklyShowUsage?.limit)}
      data-weekly-used={String(weeklyShowUsage?.used)}
    />
  ),
}));

import NewShowPage from '@/app/stations/new/page';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('/stations/new', () => {
  it('sends a signed-out visitor to login and back', async () => {
    mockGetCurrentUser.mockResolvedValue(null);
    await expect(NewShowPage()).rejects.toThrow('NEXT_REDIRECT');
    expect(mockRedirect).toHaveBeenCalledWith('/login?next=%2Fstations%2Fnew');
    expect(mockCheckHostEligibility).not.toHaveBeenCalled();
  });

  it('tells the form whether paid features are unlocked', async () => {
    mockGetCurrentUser.mockResolvedValue({ did: 'did:plc:me', handle: 'me.bsky.social' });
    mockCheckHostEligibility.mockResolvedValue({ eligible: true, followers: 500, follows: 500 });
    mockCanUsePaidFeatures.mockResolvedValueOnce(true);
    render(await NewShowPage());
    expect(screen.getByTestId('create-space-form')).toHaveAttribute('data-paid', 'true');
  });

  it("tells the form the host's weekly show usage", async () => {
    mockGetCurrentUser.mockResolvedValue({ did: 'did:plc:me', handle: 'me.bsky.social' });
    mockCheckHostEligibility.mockResolvedValue({ eligible: true, followers: 500, follows: 500 });
    mockWeeklyShowUsage.mockResolvedValueOnce({ limit: 3, used: 2, resetsAt: '2026-12-05T00:00:00.000Z' });
    render(await NewShowPage());
    const form = screen.getByTestId('create-space-form');
    expect(form).toHaveAttribute('data-weekly-limit', '3');
    expect(form).toHaveAttribute('data-weekly-used', '2');
    expect(mockWeeklyShowUsage).toHaveBeenCalledWith('did:plc:me');
  });

  it('shows the form to an eligible host', async () => {
    mockGetCurrentUser.mockResolvedValue({ did: 'did:plc:me', handle: 'me.bsky.social' });
    mockCheckHostEligibility.mockResolvedValue({ eligible: true, followers: 500, follows: 500 });
    render(await NewShowPage());
    expect(screen.getByTestId('create-space-form')).toBeInTheDocument();
    expect(screen.queryByTestId('host-ineligible-notice')).not.toBeInTheDocument();
  });

  it('shows what is missing instead of the form to an ineligible account', async () => {
    mockGetCurrentUser.mockResolvedValue({ did: 'did:plc:me', handle: 'me.bsky.social' });
    mockCheckHostEligibility.mockResolvedValue({ eligible: false, followers: 42, follows: 18 });
    render(await NewShowPage());
    expect(screen.queryByTestId('create-space-form')).not.toBeInTheDocument();
    expect(screen.getByTestId('host-ineligible-notice')).toHaveTextContent(
      'Hosting needs 100 followers and 20 follows on Bluesky; you have 42 and 18.'
    );
  });
});
