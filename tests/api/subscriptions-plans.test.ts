// tests/api/subscriptions-plans.test.ts — GET /api/subscriptions/plans

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  limitsFor: vi.fn(),
  activeSubscriptionFor: vi.fn(),
  stripeCustomerIdFor: vi.fn(),
  getOrCreatePlayAccountId: vi.fn(),
  playSubscriptionsEnabled: vi.fn(),
  productIdForPlan: vi.fn(),
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/plans', async () => {
  const actual = await vi.importActual<typeof import('@/lib/plans')>('@/lib/plans');
  return { ...actual, limitsFor: m.limitsFor, activeSubscriptionFor: m.activeSubscriptionFor };
});
vi.mock('@/lib/subscriptions', () => ({
  stripeCustomerIdFor: m.stripeCustomerIdFor,
  getOrCreatePlayAccountId: m.getOrCreatePlayAccountId,
}));
vi.mock('@/lib/google-play', () => ({
  playSubscriptionsEnabled: m.playSubscriptionsEnabled,
  productIdForPlan: m.productIdForPlan,
}));

import { GET } from '@/app/api/subscriptions/plans/route';

beforeEach(() => {
  vi.clearAllMocks();
  m.playSubscriptionsEnabled.mockReturnValue(true);
  m.productIdForPlan.mockImplementation((plan: string) => (plan === 'plus' ? 'play-plus' : plan === 'pro' ? 'play-pro' : null));
});

describe('GET /api/subscriptions/plans', () => {
  it('signed out: current is null, play.accountId is null, the table still lists all three plans', async () => {
    m.getCurrentUser.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.current).toBeNull();
    expect(body.plans.map((p: { plan: string }) => p.plan)).toEqual(['free', 'plus', 'pro']);
    expect(body.plans[1]).toEqual(expect.objectContaining({ plan: 'plus', displayName: 'DJ', priceCents: 300 }));
    expect(body.play).toEqual({ enabled: true, accountId: null, productIds: { plus: 'play-plus', pro: 'play-pro' } });
  });

  it("signed in on a free plan: current reflects it, stripeCustomerId null, play account id minted", async () => {
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:alice', handle: 'alice.test', displayName: 'Alice' });
    m.limitsFor.mockResolvedValue({ plan: 'free', source: 'free' });
    m.activeSubscriptionFor.mockResolvedValue(null);
    m.stripeCustomerIdFor.mockResolvedValue(null);
    m.getOrCreatePlayAccountId.mockResolvedValue('account-1');
    const res = await GET();
    const body = await res.json();
    expect(body.current).toEqual({ plan: 'free', source: 'free', provider: null });
    expect(body.play.accountId).toBe('account-1');
  });

  it('a Play subscriber sees their plan with its provider, not a second purchase', async () => {
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:alice', handle: 'alice.test', displayName: 'Alice' });
    m.limitsFor.mockResolvedValue({ plan: 'plus', source: 'subscription' });
    m.activeSubscriptionFor.mockResolvedValue({ plan: 'plus', provider: 'play' });
    m.stripeCustomerIdFor.mockResolvedValue(null);
    m.getOrCreatePlayAccountId.mockResolvedValue('account-1');
    const res = await GET();
    const body = await res.json();
    expect(body.current).toEqual({ plan: 'plus', source: 'subscription', provider: 'play' });
  });

  it('a Stripe subscriber on the web sees "stripe" as their provider', async () => {
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:alice', handle: 'alice.test', displayName: 'Alice' });
    m.limitsFor.mockResolvedValue({ plan: 'pro', source: 'subscription' });
    m.activeSubscriptionFor.mockResolvedValue({ plan: 'pro', provider: 'stripe' });
    m.stripeCustomerIdFor.mockResolvedValue('cus_1');
    m.getOrCreatePlayAccountId.mockResolvedValue('account-1');
    const res = await GET();
    const body = await res.json();
    expect(body.current).toEqual({ plan: 'pro', source: 'subscription', provider: 'stripe' });
    expect(body.stripeCustomerId).toBe('cus_1');
  });

  it('a gifted plan has no provider', async () => {
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:alice', handle: 'alice.test', displayName: 'Alice' });
    m.limitsFor.mockResolvedValue({ plan: 'pro', source: 'gift' });
    m.activeSubscriptionFor.mockResolvedValue(null);
    m.stripeCustomerIdFor.mockResolvedValue(null);
    m.getOrCreatePlayAccountId.mockResolvedValue('account-1');
    const res = await GET();
    const body = await res.json();
    expect(body.current).toEqual({ plan: 'pro', source: 'gift', provider: null });
  });

  it('hides Play product ids and the account id is still returned while disabled', async () => {
    m.playSubscriptionsEnabled.mockReturnValue(false);
    m.productIdForPlan.mockReturnValue(null);
    m.getCurrentUser.mockResolvedValue(null);
    const res = await GET();
    const body = await res.json();
    expect(body.play).toEqual({ enabled: false, accountId: null, productIds: { plus: null, pro: null } });
  });
});
