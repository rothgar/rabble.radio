// tests/lib/paid-features-plan.test.ts

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockFindUnique, mockFindManySubscriptions } = vi.hoisted(() => ({
  mockFindUnique: vi.fn(),
  mockFindManySubscriptions: vi.fn(async (): Promise<{ plan: string }[]> => []),
}));

vi.mock('@/lib/db', () => ({
  prisma: { user: { findUnique: mockFindUnique }, subscription: { findMany: mockFindManySubscriptions } },
}));

import { canUsePaidFeatures } from '@/lib/paid-features';

const NOW = new Date('2026-12-04T12:00:00Z');
const HOST = { did: 'did:plc:host', handle: 'host.test' };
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

describe('canUsePaidFeatures resolves the plan, not the legacy overrides', () => {
  it('is false for a Free host carrying a numeric override', async () => {
    mockFindUnique.mockResolvedValueOnce({
      maxListeners: 10,
      maxShowMinutes: null,
      limitsUntil: null,
      giftPlan: null,
      giftPlanUntil: null,
    });
    expect(await canUsePaidFeatures(HOST, NOW)).toBe(false);
  });

  it('is true for a host with a gifted Plus plan and no numeric override', async () => {
    mockFindUnique.mockResolvedValueOnce({
      maxListeners: null,
      maxShowMinutes: null,
      limitsUntil: null,
      giftPlan: 'plus',
      giftPlanUntil: null,
    });
    expect(await canUsePaidFeatures(HOST, NOW)).toBe(true);
  });

  it('is false once the gifted plan has expired', async () => {
    mockFindUnique.mockResolvedValueOnce({
      maxListeners: null,
      maxShowMinutes: null,
      limitsUntil: null,
      giftPlan: 'plus',
      giftPlanUntil: new Date('2026-12-01T00:00:00Z'),
    });
    expect(await canUsePaidFeatures(HOST, NOW)).toBe(false);
  });
});
