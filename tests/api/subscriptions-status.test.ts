// tests/api/subscriptions-status.test.ts — GET /api/subscriptions/status
//
// The Plus/Pro iOS Plans screen's only source for plan limits and the
// viewer's current plan (issue #483); mirrors src/app/plans/page.tsx's own
// plan-resolution but as JSON for a client with no server-rendered page.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  planFor: vi.fn(),
  activeSubscriptionFor: vi.fn(),
  appStoreProductsConfigured: vi.fn(),
  appStoreProductIdForPlan: vi.fn(),
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/plans', async () => {
  const actual = await vi.importActual<typeof import('@/lib/plans')>('@/lib/plans');
  return {
    ...actual,
    planFor: m.planFor,
    activeSubscriptionFor: m.activeSubscriptionFor,
  };
});
vi.mock('@/lib/app-store', () => ({
  appStoreProductsConfigured: m.appStoreProductsConfigured,
  appStoreProductIdForPlan: m.appStoreProductIdForPlan,
}));

import { GET } from '@/app/api/subscriptions/status/route';
import type { SubscriptionStatusResponse } from '@/types';

beforeEach(() => {
  vi.clearAllMocks();
  m.appStoreProductsConfigured.mockReturnValue(false);
  m.appStoreProductIdForPlan.mockImplementation((plan: string) =>
    plan === 'plus' ? 'radio.rabble.plus.monthly' : plan === 'pro' ? 'radio.rabble.pro.monthly' : null
  );
});

describe('GET /api/subscriptions/status', () => {
  it('signed out: current is null, plans and appStoreEnabled still present', async () => {
    m.getCurrentUser.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(200);
    const body = (await res.json()) as SubscriptionStatusResponse;
    expect(body.current).toBeNull();
    expect(body.plans.free.displayName).toBe('Pirate');
    expect(body.plans.plus.displayName).toBe('DJ');
    expect(body.plans.pro.displayName).toBe('Producer');
    expect(body.plans.free.appStoreProductId).toBeNull();
    expect(body.plans.plus.appStoreProductId).toBe('radio.rabble.plus.monthly');
    expect(body.plans.pro.appStoreProductId).toBe('radio.rabble.pro.monthly');
    expect(body.appStoreEnabled).toBe(false);
  });

  it('signed in, Free: provider is null', async () => {
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:alice' });
    m.planFor.mockResolvedValue({ plan: 'free', source: 'free' });
    m.activeSubscriptionFor.mockResolvedValue(null);
    const res = await GET();
    const body = (await res.json()) as SubscriptionStatusResponse;
    expect(body.current).toEqual({ plan: 'free', source: 'free', provider: null });
  });

  it('signed in, gifted plan: provider is null even though source is not free', async () => {
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:alice' });
    m.planFor.mockResolvedValue({ plan: 'pro', source: 'gift' });
    m.activeSubscriptionFor.mockResolvedValue(null);
    const res = await GET();
    const body = (await res.json()) as SubscriptionStatusResponse;
    expect(body.current).toEqual({ plan: 'pro', source: 'gift', provider: null });
  });

  it('signed in, subscribed through Stripe: carries the provider so the app points at the right place to manage it', async () => {
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:alice' });
    m.planFor.mockResolvedValue({ plan: 'plus', source: 'subscription' });
    m.activeSubscriptionFor.mockResolvedValue({ plan: 'plus', provider: 'stripe' });
    const res = await GET();
    const body = (await res.json()) as SubscriptionStatusResponse;
    expect(body.current).toEqual({ plan: 'plus', source: 'subscription', provider: 'stripe' });
  });

  it('signed in, subscribed through the App Store: carries that provider', async () => {
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:alice' });
    m.planFor.mockResolvedValue({ plan: 'pro', source: 'subscription' });
    m.activeSubscriptionFor.mockResolvedValue({ plan: 'pro', provider: 'app_store' });
    const res = await GET();
    const body = (await res.json()) as SubscriptionStatusResponse;
    expect(body.current).toEqual({ plan: 'pro', source: 'subscription', provider: 'app_store' });
  });

  it('appStoreEnabled reflects appStoreProductsConfigured', async () => {
    m.getCurrentUser.mockResolvedValue(null);
    m.appStoreProductsConfigured.mockReturnValue(true);
    const res = await GET();
    const body = (await res.json()) as SubscriptionStatusResponse;
    expect(body.appStoreEnabled).toBe(true);
  });
});
