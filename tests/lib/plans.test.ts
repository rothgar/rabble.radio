// tests/lib/plans.test.ts

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockFindUnique, mockFindMany, mockFindManySubscriptions } = vi.hoisted(() => ({
  mockFindUnique: vi.fn(),
  mockFindMany: vi.fn(async (): Promise<Record<string, unknown>[]> => []),
  mockFindManySubscriptions: vi.fn(async (): Promise<{ did?: string; plan: string; provider?: string }[]> => []),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    user: { findUnique: mockFindUnique, findMany: mockFindMany },
    subscription: { findMany: mockFindManySubscriptions },
  },
}));

import {
  PLAN_LIMITS,
  activeSubscriptionFor,
  badgeForPlan,
  planBadgeFor,
  planBadgesFor,
  planFor,
  resolvePlan,
  subscriptionPlanFor,
} from '@/lib/plans';

const NOW = new Date('2026-12-04T12:00:00Z');
const originalAdminDids = process.env.ADMIN_DIDS;

beforeEach(() => {
  vi.clearAllMocks();
  mockFindMany.mockResolvedValue([]);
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

  it("carries the row's provider along with its plan", async () => {
    mockFindManySubscriptions.mockResolvedValueOnce([{ plan: 'plus', provider: 'play' }]);
    await expect(activeSubscriptionFor('did:plc:a')).resolves.toEqual({ plan: 'plus', provider: 'play' });
  });

  it('picks the highest plan across two providers, keeping that row\'s provider', async () => {
    mockFindManySubscriptions.mockResolvedValueOnce([
      { plan: 'plus', provider: 'play' },
      { plan: 'pro', provider: 'stripe' },
    ]);
    await expect(activeSubscriptionFor('did:plc:a')).resolves.toEqual({ plan: 'pro', provider: 'stripe' });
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


// ---------- Plan badge (issue #585) ----------

describe('badgeForPlan', () => {
  it('is null for Pirate, dj for Plus, producer for Pro', () => {
    expect(badgeForPlan('free')).toBeNull();
    expect(badgeForPlan('plus')).toBe('dj');
    expect(badgeForPlan('pro')).toBe('producer');
  });

  it('reads an admin as Producer, indistinguishable from Pro', () => {
    // The owner's call on #585 — and the reason it is safe: if admin had a
    // mark of its own, every avatar would publish the ADMIN_DIDS allowlist
    // that #529 took the plan off the wire to protect.
    expect(badgeForPlan('admin')).toBe('producer');
    expect(badgeForPlan('admin')).toBe(badgeForPlan('pro'));
  });
});

describe('planBadgesFor', () => {
  it('is empty for an empty list, with no query at all', async () => {
    await expect(planBadgesFor([])).resolves.toEqual(new Map());
    expect(mockFindMany).not.toHaveBeenCalled();
    expect(mockFindManySubscriptions).not.toHaveBeenCalled();
  });

  it('resolves gifts, subscriptions and Pirate in one pair of queries', async () => {
    mockFindMany.mockResolvedValueOnce([
      { did: 'did:plc:gift', handle: 'gift.test', giftPlan: 'pro', giftPlanUntil: null },
      { did: 'did:plc:sub', handle: 'sub.test', giftPlan: null, giftPlanUntil: null },
      { did: 'did:plc:pirate', handle: 'pirate.test', giftPlan: null, giftPlanUntil: null },
    ]);
    mockFindManySubscriptions.mockResolvedValueOnce([{ did: 'did:plc:sub', plan: 'plus' }]);

    const out = await planBadgesFor(
      ['did:plc:gift', 'did:plc:sub', 'did:plc:pirate'],
      NOW
    );

    // Absent, not null: Pirate is most people, and the map rides along with
    // every roster lookup.
    expect(out).toEqual(
      new Map([
        ['did:plc:gift', 'producer'],
        ['did:plc:sub', 'dj'],
      ])
    );
    expect(mockFindMany).toHaveBeenCalledTimes(1);
    expect(mockFindManySubscriptions).toHaveBeenCalledTimes(1);
  });

  it('drops a ring the moment the plan behind it lapses', async () => {
    mockFindMany.mockResolvedValueOnce([
      { did: 'did:plc:expired', handle: 'e.test', giftPlan: 'pro', giftPlanUntil: new Date(NOW.getTime() - 1000) },
      { did: 'did:plc:lapsed', handle: 'l.test', giftPlan: null, giftPlanUntil: null },
    ]);
    // activePlanWhere already filters a lapsed row out of the query, so the
    // subscription side simply comes back empty for them.
    mockFindManySubscriptions.mockResolvedValueOnce([]);
    await expect(planBadgesFor(['did:plc:expired', 'did:plc:lapsed'], NOW)).resolves.toEqual(new Map());
  });

  it('keeps the gift when it outranks the subscription, and vice versa', async () => {
    mockFindMany.mockResolvedValueOnce([
      { did: 'did:plc:a', handle: 'a.test', giftPlan: 'pro', giftPlanUntil: null },
      { did: 'did:plc:b', handle: 'b.test', giftPlan: 'plus', giftPlanUntil: null },
    ]);
    mockFindManySubscriptions.mockResolvedValueOnce([
      { did: 'did:plc:a', plan: 'plus' },
      { did: 'did:plc:b', plan: 'pro' },
    ]);
    await expect(planBadgesFor(['did:plc:a', 'did:plc:b'], NOW)).resolves.toEqual(
      new Map([
        ['did:plc:a', 'producer'],
        ['did:plc:b', 'producer'],
      ])
    );
  });

  it('takes the highest plan when someone bought from two providers', async () => {
    mockFindMany.mockResolvedValueOnce([
      { did: 'did:plc:a', handle: 'a.test', giftPlan: null, giftPlanUntil: null },
    ]);
    mockFindManySubscriptions.mockResolvedValueOnce([
      { did: 'did:plc:a', plan: 'plus' },
      { did: 'did:plc:a', plan: 'pro' },
    ]);
    await expect(planBadgesFor(['did:plc:a'], NOW)).resolves.toEqual(
      new Map([['did:plc:a', 'producer']])
    );
  });

  it('gives an admin the Producer ring, identical to a Pro subscriber', async () => {
    process.env.ADMIN_DIDS = 'did:plc:admin';
    mockFindMany.mockResolvedValueOnce([
      { did: 'did:plc:admin', handle: 'admin.test', giftPlan: null, giftPlanUntil: null },
      { did: 'did:plc:pro', handle: 'pro.test', giftPlan: 'pro', giftPlanUntil: null },
    ]);
    const out = await planBadgesFor(['did:plc:admin', 'did:plc:pro'], NOW);
    expect(out.get('did:plc:admin')).toBe('producer');
    expect(out.get('did:plc:admin')).toBe(out.get('did:plc:pro'));
  });

  it('gives a moderator nothing of their own', async () => {
    process.env.MODERATOR_DIDS = 'did:plc:mod';
    mockFindMany.mockResolvedValueOnce([
      { did: 'did:plc:mod', handle: 'mod.test', giftPlan: null, giftPlanUntil: null },
    ]);
    await expect(planBadgesFor(['did:plc:mod'], NOW)).resolves.toEqual(new Map());
    delete process.env.MODERATOR_DIDS;
  });

  it('gives an identity with no User row nothing (anonymous listeners)', async () => {
    mockFindMany.mockResolvedValueOnce([]);
    await expect(planBadgesFor(['anon:0f0f', 'did:plc:never-signed-in'], NOW)).resolves.toEqual(
      new Map()
    );
  });

  it('de-duplicates and ignores empty dids before querying', async () => {
    await planBadgesFor(['did:plc:a', 'did:plc:a', '', 'did:plc:b'], NOW);
    expect(mockFindMany).toHaveBeenCalledWith({
      where: { did: { in: ['did:plc:a', 'did:plc:b'] } },
      select: { did: true, handle: true, giftPlan: true, giftPlanUntil: true },
    });
  });

  it('chunks a roster under D1\'s bind limit', async () => {
    const dids = Array.from({ length: 95 }, (_, i) => `did:plc:${i}`);
    await planBadgesFor(dids, NOW);
    expect(mockFindMany).toHaveBeenCalledTimes(2);
    expect(mockFindManySubscriptions).toHaveBeenCalledTimes(2);
    const batches = (mockFindMany.mock.calls as unknown as Array<[{ where: { did: { in: string[] } } }]>)
      .map((c) => c[0].where.did.in.length);
    expect(batches).toEqual([90, 5]);
  });
});

describe('planBadgeFor', () => {
  it('resolves one did through planFor', async () => {
    mockFindUnique.mockResolvedValueOnce({ handle: 'a.test', giftPlan: 'plus', giftPlanUntil: null });
    await expect(planBadgeFor('did:plc:a', NOW)).resolves.toBe('dj');
  });

  it('is null for Pirate', async () => {
    mockFindUnique.mockResolvedValueOnce({ handle: 'a.test', giftPlan: null, giftPlanUntil: null });
    await expect(planBadgeFor('did:plc:a', NOW)).resolves.toBeNull();
  });
});
