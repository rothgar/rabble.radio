// tests/lib/paid-features.test.ts

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockFindUnique } = vi.hoisted(() => ({ mockFindUnique: vi.fn() }));

vi.mock('@/lib/db', () => ({
  prisma: { user: { findUnique: mockFindUnique } },
}));

import { canUsePaidFeatures } from '@/lib/paid-features';

const NOW = new Date('2026-12-04T12:00:00Z');
const HOST = { did: 'did:plc:host', handle: 'host.test' };
const originalAdminDids = process.env.ADMIN_DIDS;

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.ADMIN_DIDS;
});

afterEach(() => {
  if (originalAdminDids === undefined) delete process.env.ADMIN_DIDS;
  else process.env.ADMIN_DIDS = originalAdminDids;
});

describe('canUsePaidFeatures', () => {
  it('is true for a platform admin without reading the row', async () => {
    process.env.ADMIN_DIDS = HOST.did;
    expect(await canUsePaidFeatures(HOST, NOW)).toBe(true);
    expect(mockFindUnique).not.toHaveBeenCalled();
  });

  it('is false for a host on the defaults', async () => {
    mockFindUnique.mockResolvedValueOnce({ maxListeners: null, maxShowMinutes: null, limitsUntil: null });
    expect(await canUsePaidFeatures(HOST, NOW)).toBe(false);
  });

  it('is false when the user row is missing', async () => {
    mockFindUnique.mockResolvedValueOnce(null);
    expect(await canUsePaidFeatures(HOST, NOW)).toBe(false);
  });

  it('is true for a host with a gift that never expires', async () => {
    mockFindUnique.mockResolvedValueOnce({ maxListeners: 250, maxShowMinutes: null, limitsUntil: null });
    expect(await canUsePaidFeatures(HOST, NOW)).toBe(true);
  });

  it('is true while a gift is unexpired, false after', async () => {
    mockFindUnique.mockResolvedValueOnce({
      maxListeners: null,
      maxShowMinutes: 120,
      limitsUntil: new Date('2026-12-05T00:00:00Z'),
    });
    expect(await canUsePaidFeatures(HOST, NOW)).toBe(true);
    mockFindUnique.mockResolvedValueOnce({
      maxListeners: null,
      maxShowMinutes: 120,
      limitsUntil: new Date('2026-12-01T00:00:00Z'),
    });
    expect(await canUsePaidFeatures(HOST, NOW)).toBe(false);
  });
});
