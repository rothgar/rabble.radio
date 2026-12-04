// tests/app/stations-new-page.test.tsx
//
// Renders the /stations/new server component with mocked session and host
// eligibility (issue #475): signed out or an eligible host sees the create
// form; a signed-in account below the thresholds sees the requirement
// instead.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

const { mockGetCurrentUser, mockCheckHostEligibility } = vi.hoisted(() => ({
  mockGetCurrentUser: vi.fn(),
  mockCheckHostEligibility: vi.fn(),
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: mockGetCurrentUser }));
vi.mock('@/lib/host-eligibility', () => ({
  checkHostEligibility: mockCheckHostEligibility,
  hostIneligibleMessage: (e: { followers: number; follows: number }) =>
    `Hosting needs 100 followers and 20 follows on Bluesky; you have ${e.followers} and ${e.follows}.`,
}));

// CreateSpaceForm needs the app router and search params; stand it in with a
// plain marker so this test stays about the page's own gating.
vi.mock('@/components/CreateSpaceForm', () => ({
  CreateSpaceForm: () => <div data-testid="create-space-form" />,
}));

import NewShowPage from '@/app/stations/new/page';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('/stations/new', () => {
  it('shows the form to a signed-out visitor', async () => {
    mockGetCurrentUser.mockResolvedValue(null);
    render(await NewShowPage());
    expect(screen.getByTestId('create-space-form')).toBeInTheDocument();
    expect(mockCheckHostEligibility).not.toHaveBeenCalled();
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
