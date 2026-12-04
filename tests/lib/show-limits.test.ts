// tests/lib/show-limits.test.ts

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockFindUnique } = vi.hoisted(() => ({
  mockFindUnique: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: { user: { findUnique: mockFindUnique } },
}));

import { DEFAULT_MAX_LISTENERS, DEFAULT_MAX_SHOW_MINUTES, showLimitsFor } from '@/lib/show-limits';

const NOW = new Date('2026-12-04T12:00:00Z');
const originalAdminDids = process.env.ADMIN_DIDS;

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.ADMIN_DIDS;
});

afterEach(() => {
  if (originalAdminDids === undefined) delete process.env.ADMIN_DIDS;
  else process.env.ADMIN_DIDS = originalAdminDids;
});

describe('showLimitsFor', () => {
  it('is unlimited for a platform admin, regardless of any override on the row', async () => {
    process.env.ADMIN_DIDS = 'did:plc:admin';
    mockFindUnique.mockResolvedValueOnce({
      handle: 'admin.test',
      maxListeners: 5,
      maxShowMinutes: 5,
      limitsUntil: null,
    });
    const out = await showLimitsFor('did:plc:admin', NOW);
    expect(out).toEqual({ maxListeners: null, maxShowMinutes: null });
  });

  it('falls back to the defaults with no override set', async () => {
    mockFindUnique.mockResolvedValueOnce({
      handle: 'alice.test',
      maxListeners: null,
      maxShowMinutes: null,
      limitsUntil: null,
    });
    const out = await showLimitsFor('did:plc:a', NOW);
    expect(out).toEqual({ maxListeners: DEFAULT_MAX_LISTENERS, maxShowMinutes: DEFAULT_MAX_SHOW_MINUTES });
  });

  it('uses a never-expiring override', async () => {
    mockFindUnique.mockResolvedValueOnce({
      handle: 'alice.test',
      maxListeners: 1000,
      maxShowMinutes: 180,
      limitsUntil: null,
    });
    const out = await showLimitsFor('did:plc:a', NOW);
    expect(out).toEqual({ maxListeners: 1000, maxShowMinutes: 180 });
  });

  it('uses an override that has not expired yet', async () => {
    mockFindUnique.mockResolvedValueOnce({
      handle: 'alice.test',
      maxListeners: 1000,
      maxShowMinutes: 180,
      limitsUntil: new Date('2026-12-05T00:00:00Z'),
    });
    const out = await showLimitsFor('did:plc:a', NOW);
    expect(out).toEqual({ maxListeners: 1000, maxShowMinutes: 180 });
  });

  it('falls back to the defaults once the override has expired', async () => {
    mockFindUnique.mockResolvedValueOnce({
      handle: 'alice.test',
      maxListeners: 1000,
      maxShowMinutes: 180,
      limitsUntil: new Date('2026-12-01T00:00:00Z'),
    });
    const out = await showLimitsFor('did:plc:a', NOW);
    expect(out).toEqual({ maxListeners: DEFAULT_MAX_LISTENERS, maxShowMinutes: DEFAULT_MAX_SHOW_MINUTES });
  });

  it('falls back to the defaults when only one override field is set', async () => {
    mockFindUnique.mockResolvedValueOnce({
      handle: 'alice.test',
      maxListeners: 1000,
      maxShowMinutes: null,
      limitsUntil: null,
    });
    const out = await showLimitsFor('did:plc:a', NOW);
    expect(out).toEqual({ maxListeners: 1000, maxShowMinutes: DEFAULT_MAX_SHOW_MINUTES });
  });

  it('falls back to the defaults for a did with no User row', async () => {
    mockFindUnique.mockResolvedValueOnce(null);
    const out = await showLimitsFor('did:plc:ghost', NOW);
    expect(out).toEqual({ maxListeners: DEFAULT_MAX_LISTENERS, maxShowMinutes: DEFAULT_MAX_SHOW_MINUTES });
  });
});
