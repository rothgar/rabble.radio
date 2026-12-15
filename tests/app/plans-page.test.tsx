// tests/app/plans-page.test.tsx
//
// /plans (issue #482): compares Pirate (free), DJ (plus) and Producer
// (pro), highlights the signed-in viewer's current plan, and only offers
// Subscribe once Stripe subscriptions are configured.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

const m = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  limitsFor: vi.fn(),
  subscriptionsEnabled: vi.fn(),
  stripeCustomerIdFor: vi.fn(),
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/plans', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/plans')>()),
  limitsFor: m.limitsFor,
}));
vi.mock('@/lib/subscriptions', () => ({
  subscriptionsEnabled: m.subscriptionsEnabled,
  stripeCustomerIdFor: m.stripeCustomerIdFor,
}));
vi.mock('@/components/SiteHeaderServer', () => ({
  SiteHeader: () => <header data-testid="site-header" />,
}));
vi.mock('@/components/SubscribeButton', () => ({
  SubscribeButton: ({ plan, label }: { plan: string; label: string }) => (
    <button data-testid={`subscribe-${plan}`}>{label}</button>
  ),
}));
vi.mock('@/components/ManageSubscriptionButton', () => ({
  ManageSubscriptionButton: ({ label }: { label: string }) => (
    <button data-testid="manage-subscription-button">{label}</button>
  ),
}));

const FREE_LIMITS = {
  plan: 'free' as const,
  source: 'free' as const,
  maxListeners: 100,
  maxStageSize: 3,
  maxShowMinutes: 75,
  canRecord: false,
  hasPodcastFeed: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  m.getCurrentUser.mockResolvedValue(null);
  m.subscriptionsEnabled.mockReturnValue(true);
  m.stripeCustomerIdFor.mockResolvedValue(null);
});

describe('/plans', () => {
  it('renders Pirate, DJ and Producer for a signed-out visitor with no Subscribe buttons', async () => {
    const { default: PlansPage } = await import('@/app/plans/page');
    render(await PlansPage());
    expect(screen.getByTestId('plan-card-free')).toHaveTextContent('Pirate');
    expect(screen.getByTestId('plan-card-plus')).toHaveTextContent('DJ');
    expect(screen.getByTestId('plan-card-pro')).toHaveTextContent('Producer');
    expect(screen.queryByTestId('subscribe-plus')).not.toBeInTheDocument();
    expect(screen.getAllByText('Sign in to subscribe').length).toBe(2);
  });

  it('hides every Subscribe button and sign-in link while Stripe is not configured', async () => {
    m.subscriptionsEnabled.mockReturnValue(false);
    const { default: PlansPage } = await import('@/app/plans/page');
    render(await PlansPage());
    expect(screen.queryByTestId('subscribe-plus')).not.toBeInTheDocument();
    expect(screen.queryByTestId('subscribe-pro')).not.toBeInTheDocument();
    expect(screen.queryByText('Sign in to subscribe')).not.toBeInTheDocument();
  });

  it('highlights the signed-in viewer\'s current plan and offers the other two', async () => {
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:alice', handle: 'alice.test' });
    m.limitsFor.mockResolvedValue(FREE_LIMITS);
    const { default: PlansPage } = await import('@/app/plans/page');
    render(await PlansPage());
    expect(screen.getByTestId('plan-card-free')).toHaveTextContent('Your plan');
    expect(screen.getByTestId('subscribe-plus')).toBeInTheDocument();
    expect(screen.getByTestId('subscribe-pro')).toBeInTheDocument();
  });

  it('does not offer to subscribe to the plan the viewer is already on', async () => {
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:alice', handle: 'alice.test' });
    m.limitsFor.mockResolvedValue({ ...FREE_LIMITS, plan: 'plus', source: 'subscription' });
    const { default: PlansPage } = await import('@/app/plans/page');
    render(await PlansPage());
    expect(screen.getByTestId('plan-card-plus')).toHaveTextContent('Your plan');
    expect(screen.queryByTestId('subscribe-plus')).not.toBeInTheDocument();
    expect(screen.getByTestId('subscribe-pro')).toBeInTheDocument();
  });

  it('offers "Manage subscription" once the viewer has ever subscribed', async () => {
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:alice', handle: 'alice.test' });
    m.limitsFor.mockResolvedValue({ ...FREE_LIMITS, plan: 'plus', source: 'subscription' });
    m.stripeCustomerIdFor.mockResolvedValue('cus_1');
    const { default: PlansPage } = await import('@/app/plans/page');
    render(await PlansPage());
    expect(screen.getByTestId('manage-subscription-button')).toBeInTheDocument();
  });

  it('does not offer "Manage subscription" for a viewer who has never subscribed', async () => {
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:alice', handle: 'alice.test' });
    m.limitsFor.mockResolvedValue(FREE_LIMITS);
    const { default: PlansPage } = await import('@/app/plans/page');
    render(await PlansPage());
    expect(screen.queryByTestId('manage-subscription-button')).not.toBeInTheDocument();
  });

  it('offers to support on Ko-fi without a plan, below the plan cards', async () => {
    const { default: PlansPage } = await import('@/app/plans/page');
    render(await PlansPage());
    const link = screen.getByTestId('plans-kofi-link');
    expect(link.getAttribute('href')).toBe('https://ko-fi.com/jgarr');
    expect(screen.getByTestId('plans-support')).toHaveTextContent(
      'Prefer not to subscribe? You can still support Rabble directly.'
    );
  });

  it('links to the cancellation and refund terms', async () => {
    const { default: PlansPage } = await import('@/app/plans/page');
    render(await PlansPage());
    expect(screen.getByTestId('plans-terms-link').getAttribute('href')).toBe('/terms#cancelling');
    expect(screen.getByTestId('plans-terms-note')).toHaveTextContent(/cancelled any time/);
  });
});
