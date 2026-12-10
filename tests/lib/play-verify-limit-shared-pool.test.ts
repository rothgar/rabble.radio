// tests/lib/play-verify-limit-shared-pool.test.ts
//
// The deployment-wide ceiling used to be one shared pool every call drew from,
// so a fleet of ~60 accounts each spending their per-account allowance could
// fill it and lock honest buyers out of verification (issue #901). The pool is
// now filled only by junk — attempts Google rejected — so a real buyer, whose
// token verifies, never counts against it and can never be locked out.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { m } = vi.hoisted(() => ({
  m: {
    executeRaw: vi.fn(),
    failureCount: vi.fn(),
  },
}));

vi.mock('@/lib/db', () => ({
  toSqliteIso: (d: Date) => d.toISOString().replace('Z', '+00:00'),
  prisma: {
    $executeRaw: m.executeRaw,
    playVerifyFailure: { count: m.failureCount },
  },
}));

import {
  allowPlayVerifyCall,
  MAX_GOOGLE_CALLS_PER_MINUTE,
  BACKOFF_FAILURE_THRESHOLD,
} from '@/lib/play-verify-limit';

beforeEach(() => {
  vi.clearAllMocks();
  m.executeRaw.mockResolvedValue(1);
});

describe('the shared junk pool cannot lock an honest buyer out', () => {
  it('lets an honest buyer through while the junk pool is full', async () => {
    // The deployment is full of junk: the pool is at its ceiling, and any
    // account that has already failed is backed off by it.
    m.failureCount.mockImplementation(async (arg: { where: { did?: string } }) => {
      const did = arg.where.did;
      if (did) return did === 'did:plc:buyer' ? 0 : BACKOFF_FAILURE_THRESHOLD;
      return MAX_GOOGLE_CALLS_PER_MINUTE; // the shared junk pool, at its ceiling
    });

    // A looping account (prior failures) is kept out by the full pool.
    await expect(allowPlayVerifyCall('did:plc:attacker')).resolves.toBe(false);
    // An honest buyer, whose token verifies, is never counted in the pool and
    // gets through even though it is full.
    await expect(allowPlayVerifyCall('did:plc:buyer')).resolves.toBe(true);
  });

  it('lets a whole fleet of real buyers through, however many there are', async () => {
    // Every account here is a real buyer: its token verifies, so it has no
    // recorded failures and never touches the junk pool.
    m.failureCount.mockResolvedValue(0);
    const buyers = MAX_GOOGLE_CALLS_PER_MINUTE / 5; // 60, the old "lockout" size
    for (let a = 0; a < buyers; a++) {
      for (let i = 0; i < 5; i++) {
        await expect(allowPlayVerifyCall(`did:plc:buyer-${a}`)).resolves.toBe(true);
      }
    }
  });
});
