// tests/lib/plans.test.ts

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockFindUnique, mockFindManySubscriptions } = vi.hoisted(() => ({
  mockFindUnique: vi.fn(),
  mockFindManySubscriptions: vi.fn(async (): Promise<{ plan: string; provider?: string }[]> => []),
}));

vi.mock('@/lib/db', () => ({
  prisma: { user: { findUnique: mockFindUnique }, subscription: { findMany: mockFindManySubscriptions } },
}));

import { PLAN_LIMITS, activeSubscriptionFor, planFor, resolvePlan, subscriptionPlanFor } from '@/lib/plans';

const NOW = new Date('2026-12-04T12:00:00Z');
const originalAdminDids = process.env.ADMIN_DIDS;

beforeEach(() => {
  vi.clearAllMocks();
  mockFindManySubscriptions.mockResolvedValue([]);
  delete process.env.ADMIN_DIDS;
});

afterEach(() => {
  if (originalAdminDids === undefined) delete process.env.ADMIN_DIDS;
  else process.env.ADMIN_DIDS = originalAdminDids;
});

describe('subscriptionPlanFor', () => {
  it('is null with no active subscription row', async () => {
    mockFindManySubscriptions.mockResolvedValueOnce([]);
    await expect(subscriptionPlanFor('did:plc:a')).resolves.toBeNull();
  });

  it('reads the single active row, still within its grace window past currentPeriodEnd', async () => {
    mockFindManySubscriptions.mockResolvedValueOnce([{ plan: 'plus' }]);
    await expect(subscriptionPlanFor('did:plc:a', NOW)).resolves.toBe('plus');
    expect(mockFindManySubscriptions).toHaveBeenCalledWith({
      where: {
        did: 'did:plc:a',
        OR: [
          {
            status: { in: ['active', 'trialing', 'past_due', 'grace_period'] },
            currentPeriodEnd: { gte: new Date(NOW.getTime() - 3 * 24 * 60 * 60 * 1000) },
          },
          {
            status: 'billing_retry',
            currentPeriodEnd: { gte: new Date(NOW.getTime() - 60 * 24 * 60 * 60 * 1000) },
          },
        ],
      },
      select: { plan: true, provider: true },
    });
  });

  it('picks the highest plan across two providers', async () => {
    mockFindManySubscriptions.mockResolvedValueOnce([{ plan: 'plus' }, { plan: 'pro' }]);
    await expect(subscriptionPlanFor('did:plc:a')).resolves.toBe('pro');
  });
});

describe('activeSubscriptionFor', () => {
  it('is null with no active subscription row', async () => {
    mockFindManySubscriptions.mockResolvedValueOnce([]);
    await expect(activeSubscriptionFor('did:plc:a')).resolves.toBeNull();
  });

  it('keeps the provider of the winning (highest-ranked) row', async () => {
    mockFindManySubscriptions.mockResolvedValueOnce([
      { plan: 'plus', provider: 'stripe' },
      { plan: 'pro', provider: 'app_store' },
    ]);
    await expect(activeSubscriptionFor('did:plc:a')).resolves.toEqual({ plan: 'pro', provider: 'app_store' });
  });

  it('reads an App Store row the same as any other provider', async () => {
    mockFindManySubscriptions.mockResolvedValueOnce([{ plan: 'plus', provider: 'app_store' }]);
    await expect(activeSubscriptionFor('did:plc:a')).resolves.toEqual({ plan: 'plus', provider: 'app_store' });
  });
});

describe('resolvePlan', () => {
  it('is Free with no gift and no subscription', () => {
    const out = resolvePlan('did:plc:a', { handle: 'alice.test', giftPlan: null, giftPlanUntil: null }, null, NOW);
    expect(out).toEqual({ plan: 'free', source: 'free' });
  });

  it('is Free for a user with no row at all', () => {
    const out = resolvePlan('did:plc:ghost', null, null, NOW);
    expect(out).toEqual({ plan: 'free', source: 'free' });
  });

  it('uses an active gift', () => {
    const out = resolvePlan(
      'did:plc:a',
      { handle: 'alice.test', giftPlan: 'plus', giftPlanUntil: null },
      null,
      NOW
    );
    expect(out).toEqual({ plan: 'plus', source: 'gift' });
  });

  it('uses a gift that has not expired yet', () => {
    const out = resolvePlan(
      'did:plc:a',
      { handle: 'alice.test', giftPlan: 'pro', giftPlanUntil: new Date('2026-12-05T00:00:00Z') },
      null,
      NOW
    );
    expect(out).toEqual({ plan: 'pro', source: 'gift' });
  });

  it('falls back to Free once a gift has expired', () => {
    const out = resolvePlan(
      'did:plc:a',
      { handle: 'alice.test', giftPlan: 'pro', giftPlanUntil: new Date('2026-12-01T00:00:00Z') },
      null,
      NOW
    );
    expect(out).toEqual({ plan: 'free', source: 'free' });
  });

  it('is Admin for a platform admin, regardless of any gift on the row', () => {
    process.env.ADMIN_DIDS = 'did:plc:admin';
    const out = resolvePlan(
      'did:plc:admin',
      { handle: 'admin.test', giftPlan: 'plus', giftPlanUntil: null },
      null,
      NOW,
      process.env
    );
    expect(out).toEqual({ plan: 'admin', source: 'free' });
  });

  it('prefers a subscription to a lower active gift', () => {
    const out = resolvePlan(
      'did:plc:a',
      { handle: 'alice.test', giftPlan: 'plus', giftPlanUntil: null },
      'pro',
      NOW
    );
    expect(out).toEqual({ plan: 'pro', source: 'subscription' });
  });

  it('prefers a more generous gift to a lower subscription', () => {
    const out = resolvePlan(
      'did:plc:a',
      { handle: 'alice.test', giftPlan: 'pro', giftPlanUntil: null },
      'plus',
      NOW
    );
    expect(out).toEqual({ plan: 'pro', source: 'gift' });
  });
});

describe('planFor', () => {
  it('queries the User row and resolves through resolvePlan', async () => {
    mockFindUnique.mockResolvedValueOnce({ handle: 'alice.test', giftPlan: 'plus', giftPlanUntil: null });
    const out = await planFor('did:plc:a', NOW);
    expect(out).toEqual({ plan: 'plus', source: 'gift' });
    expect(mockFindUnique).toHaveBeenCalledWith({
      where: { did: 'did:plc:a' },
      select: { handle: true, giftPlan: true, giftPlanUntil: true },
    });
  });
});

describe('PLAN_LIMITS', () => {
  it('matches the issue #478/#479 table', () => {
    expect(PLAN_LIMITS.free).toEqual({
      maxListeners: 100,
      maxStageSize: 3,
      maxShowMinutes: 75,
      maxShowsPerWeek: 3,
      maxListenSecondsPerWeek: 4 * 60 * 60,
      canRecord: false,
      hasPodcastFeed: false,
    });
    expect(PLAN_LIMITS.plus).toEqual({
      maxListeners: 250,
      maxStageSize: 6,
      maxShowMinutes: 120,
      maxShowsPerWeek: 10,
      maxListenSecondsPerWeek: null,
      canRecord: true,
      hasPodcastFeed: false,
    });
    expect(PLAN_LIMITS.pro).toEqual({
      maxListeners: null,
      maxStageSize: 6,
      maxShowMinutes: null,
      maxShowsPerWeek: null,
      maxListenSecondsPerWeek: null,
      canRecord: true,
      hasPodcastFeed: true,
    });
    expect(PLAN_LIMITS.admin).toEqual({
      maxListeners: null,
      maxStageSize: null,
      maxShowMinutes: null,
      maxShowsPerWeek: null,
      maxListenSecondsPerWeek: null,
      canRecord: true,
      hasPodcastFeed: true,
    });
  });
});
