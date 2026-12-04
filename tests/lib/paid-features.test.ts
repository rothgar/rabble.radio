// tests/lib/paid-features.test.ts

import { describe, expect, it, vi } from 'vitest';

const { mockPlanFor } = vi.hoisted(() => ({ mockPlanFor: vi.fn() }));

vi.mock('@/lib/plans', () => ({
  planFor: mockPlanFor,
  PLAN_DISPLAY_NAMES: { free: 'Free', plus: 'Plus', pro: 'Pro', admin: 'Admin' },
}));

import { canUsePaidFeatures } from '@/lib/paid-features';

const NOW = new Date('2026-12-04T12:00:00Z');
const HOST = { did: 'did:plc:host', handle: 'host.test' };

describe('canUsePaidFeatures', () => {
  it('is true for a platform admin', async () => {
    mockPlanFor.mockResolvedValueOnce({ plan: 'admin', source: 'free' });
    expect(await canUsePaidFeatures(HOST, NOW)).toBe(true);
    expect(mockPlanFor).toHaveBeenCalledWith(HOST.did, NOW);
  });

  it('is false for a host on Free', async () => {
    mockPlanFor.mockResolvedValueOnce({ plan: 'free', source: 'free' });
    expect(await canUsePaidFeatures(HOST, NOW)).toBe(false);
  });

  it('is true for a host with an active gifted Plus plan', async () => {
    mockPlanFor.mockResolvedValueOnce({ plan: 'plus', source: 'gift' });
    expect(await canUsePaidFeatures(HOST, NOW)).toBe(true);
  });

  it('is true for a host with an active gifted Pro plan', async () => {
    mockPlanFor.mockResolvedValueOnce({ plan: 'pro', source: 'gift' });
    expect(await canUsePaidFeatures(HOST, NOW)).toBe(true);
  });
});
