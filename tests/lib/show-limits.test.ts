// tests/lib/show-limits.test.ts

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockFindUnique, mockFindManySubscriptions } = vi.hoisted(() => ({
  mockFindUnique: vi.fn(),
  mockFindManySubscriptions: vi.fn(async (): Promise<{ plan: string }[]> => []),
}));

vi.mock('@/lib/db', () => ({
  prisma: { user: { findUnique: mockFindUnique }, subscription: { findMany: mockFindManySubscriptions } },
}));

import {
  DEFAULT_MAX_LISTENERS,
  DEFAULT_MAX_SHOW_MINUTES,
  effectiveShowLimits,
  showLimitsFor,
} from '@/lib/show-limits';

const NOW = new Date('2026-12-04T12:00:00Z');
const originalAdminDids = process.env.ADMIN_DIDS;

function row(overrides: Record<string, unknown> = {}) {
  return {
    handle: 'alice.test',
    giftPlan: null,
    giftPlanUntil: null,
    maxListeners: null,
    maxShowMinutes: null,
    limitsUntil: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockFindManySubscriptions.mockResolvedValue([]);
  delete process.env.ADMIN_DIDS;
});

afterEach(() => {
  if (originalAdminDids === undefined) delete process.env.ADMIN_DIDS;
  else process.env.ADMIN_DIDS = originalAdminDids;
});

describe('showLimitsFor', () => {
  it('is Free by default, with no gift and no subscription', async () => {
    mockFindUnique.mockResolvedValueOnce(row());
    const out = await showLimitsFor('did:plc:a', NOW);
    expect(out).toEqual({
      plan: 'free',
      source: 'free',
      maxListeners: DEFAULT_MAX_LISTENERS,
      maxStageSize: 3,
      maxShowMinutes: DEFAULT_MAX_SHOW_MINUTES,
      maxShowsPerWeek: 3,
      maxListenSecondsPerWeek: 4 * 60 * 60,
      canRecord: false,
      hasPodcastFeed: false,
    });
  });

  it('falls back to Free for a did with no User row', async () => {
    mockFindUnique.mockResolvedValueOnce(null);
    const out = await showLimitsFor('did:plc:ghost', NOW);
    expect(out.plan).toBe('free');
    expect(out.maxListeners).toBe(DEFAULT_MAX_LISTENERS);
  });

  it('is unlimited for a platform admin, regardless of a gift or override on the row', async () => {
    process.env.ADMIN_DIDS = 'did:plc:admin';
    mockFindUnique.mockResolvedValueOnce(
      row({ giftPlan: 'plus', maxListeners: 5, maxShowMinutes: 5, limitsUntil: null })
    );
    const out = await showLimitsFor('did:plc:admin', NOW);
    expect(out.plan).toBe('admin');
    expect(out.maxListeners).toBeNull();
    expect(out.maxStageSize).toBeNull();
    expect(out.maxShowMinutes).toBeNull();
  });

  it("uses the plan's limits for an active gift", async () => {
    mockFindUnique.mockResolvedValueOnce(row({ giftPlan: 'pro' }));
    const out = await showLimitsFor('did:plc:a', NOW);
    expect(out).toMatchObject({
      plan: 'pro',
      source: 'gift',
      maxListeners: null,
      maxStageSize: 6,
      maxShowMinutes: null,
      canRecord: true,
      hasPodcastFeed: true,
    });
  });

  it('falls back to Free once a gift has expired', async () => {
    mockFindUnique.mockResolvedValueOnce(
      row({ giftPlan: 'pro', giftPlanUntil: new Date('2026-12-01T00:00:00Z') })
    );
    const out = await showLimitsFor('did:plc:a', NOW);
    expect(out.plan).toBe('free');
  });

  describe('limit merging with the #476 per-host override', () => {
    it('uses a never-expiring override more generous than Free', async () => {
      mockFindUnique.mockResolvedValueOnce(row({ maxListeners: 1000, maxShowMinutes: 180, limitsUntil: null }));
      const out = await showLimitsFor('did:plc:a', NOW);
      expect(out.maxListeners).toBe(1000);
      expect(out.maxShowMinutes).toBe(180);
      expect(out.plan).toBe('free');
    });

    it('uses an override that has not expired yet', async () => {
      mockFindUnique.mockResolvedValueOnce(
        row({ maxListeners: 1000, maxShowMinutes: 180, limitsUntil: new Date('2026-12-05T00:00:00Z') })
      );
      const out = await showLimitsFor('did:plc:a', NOW);
      expect(out.maxListeners).toBe(1000);
      expect(out.maxShowMinutes).toBe(180);
    });

    it('falls back to the plan once the override has expired', async () => {
      mockFindUnique.mockResolvedValueOnce(
        row({ maxListeners: 1000, maxShowMinutes: 180, limitsUntil: new Date('2026-12-01T00:00:00Z') })
      );
      const out = await showLimitsFor('did:plc:a', NOW);
      expect(out.maxListeners).toBe(DEFAULT_MAX_LISTENERS);
      expect(out.maxShowMinutes).toBe(DEFAULT_MAX_SHOW_MINUTES);
    });

    it('falls back to the plan when only one override field is set', async () => {
      mockFindUnique.mockResolvedValueOnce(row({ maxListeners: 1000, maxShowMinutes: null, limitsUntil: null }));
      const out = await showLimitsFor('did:plc:a', NOW);
      expect(out.maxListeners).toBe(1000);
      expect(out.maxShowMinutes).toBe(DEFAULT_MAX_SHOW_MINUTES);
    });

    it("takes the more generous of the plan's and the override's maxListeners", async () => {
      mockFindUnique.mockResolvedValueOnce(row({ giftPlan: 'plus', maxListeners: 50, limitsUntil: null }));
      const out = await showLimitsFor('did:plc:a', NOW);
      // Plus already grants 250, well above the override's 50.
      expect(out.maxListeners).toBe(250);
    });

    it('a Pro (unlimited) plan is never pulled back down by a numeric override', async () => {
      mockFindUnique.mockResolvedValueOnce(row({ giftPlan: 'pro', maxListeners: 50, limitsUntil: null }));
      const out = await showLimitsFor('did:plc:a', NOW);
      expect(out.maxListeners).toBeNull();
    });

    it('an override can raise a Free host past the plan default', async () => {
      mockFindUnique.mockResolvedValueOnce(row({ maxListeners: 5000, maxShowMinutes: 500, limitsUntil: null }));
      const out = await showLimitsFor('did:plc:a', NOW);
      expect(out.maxListeners).toBe(5000);
      expect(out.maxShowMinutes).toBe(500);
    });

    it('does not touch maxStageSize, maxShowsPerWeek, canRecord or hasPodcastFeed, which have no override', async () => {
      mockFindUnique.mockResolvedValueOnce(row({ maxListeners: 5000, maxShowMinutes: 500, limitsUntil: null }));
      const out = await showLimitsFor('did:plc:a', NOW);
      expect(out.maxStageSize).toBe(3);
      expect(out.maxShowsPerWeek).toBe(3);
      expect(out.canRecord).toBe(false);
      expect(out.hasPodcastFeed).toBe(false);
    });
  });
});

describe('effectiveShowLimits', () => {
  it('merges with no DB access, same as showLimitsFor', () => {
    const out = effectiveShowLimits('free', { maxListeners: 1000, maxShowMinutes: 180, limitsUntil: null }, NOW);
    expect(out).toEqual({ maxListeners: 1000, maxShowMinutes: 180 });
  });

  it('an override below the plan baseline has no effect', () => {
    const out = effectiveShowLimits('free', { maxListeners: 50, maxShowMinutes: 10, limitsUntil: null }, NOW);
    expect(out).toEqual({ maxListeners: DEFAULT_MAX_LISTENERS, maxShowMinutes: DEFAULT_MAX_SHOW_MINUTES });
  });

  it('ignores an expired override', () => {
    const out = effectiveShowLimits(
      'free',
      { maxListeners: 1000, maxShowMinutes: 180, limitsUntil: new Date('2026-12-01T00:00:00Z') },
      NOW
    );
    expect(out).toEqual({ maxListeners: DEFAULT_MAX_LISTENERS, maxShowMinutes: DEFAULT_MAX_SHOW_MINUTES });
  });

  it('is unlimited for admin regardless of the override', () => {
    const out = effectiveShowLimits('admin', { maxListeners: 50, maxShowMinutes: 10, limitsUntil: null }, NOW);
    expect(out).toEqual({ maxListeners: null, maxShowMinutes: null });
  });
});
