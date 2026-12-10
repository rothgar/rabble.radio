// tests/lib/play-verify-limit-shared-pool.test.ts
//
// Buyer protection under the deployment-wide ceiling (issue #901). The ceiling
// is a hard bound on the calls reaching Google, so a fleet of looping accounts
// could in principle starve a real buyer out of it. Two things stop that: a
// looping account is backed off, and an account with a recent refusal draws
// from a smaller share of the ceiling, reserving the rest for honest buyers.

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
  BUYER_RESERVED_CALLS_PER_MINUTE,
  BACKOFF_FAILURE_THRESHOLD,
} from '@/lib/play-verify-limit';

beforeEach(() => {
  vi.clearAllMocks();
  m.executeRaw.mockResolvedValue(1);
});

describe('buyer protection under the deployment-wide ceiling', () => {
  it('lets an honest buyer through while a looping account is backed off', async () => {
    // A looping account (several recent refusals) is backed off; an honest
    // buyer (no refusals) is not.
    m.failureCount.mockImplementation(async (arg: { where: { did?: string } }) => {
      return arg.where.did === 'did:plc:attacker' ? BACKOFF_FAILURE_THRESHOLD : 0;
    });

    await expect(allowPlayVerifyCall('did:plc:attacker')).resolves.toBe(false);
    await expect(allowPlayVerifyCall('did:plc:buyer')).resolves.toBe(true);
  });

  it('decides each account\'s share inside the insert by its cleanliness', async () => {
    // The buyer-reserved share is enforced inside the INSERT: a CASE gives the
    // full ceiling only to an account with no recent refusal and no prior call,
    // and the reduced share to everyone else. Both ceiling values are bound;
    // the CASE picks at run time, so the decision is atomic with the insert.
    m.failureCount.mockResolvedValue(0);
    await allowPlayVerifyCall('did:plc:buyer');
    const [strings, ...values] = m.executeRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    const sql = strings.join('?');
    expect(sql).toContain('CASE');
    // The CASE keys on the refusal count, so a recently refused account is
    // steered to the reduced share.
    expect(sql).toContain('"PlayVerifyFailure"');
    expect(values).toContain(MAX_GOOGLE_CALLS_PER_MINUTE);
    expect(values).toContain(MAX_GOOGLE_CALLS_PER_MINUTE - BUYER_RESERVED_CALLS_PER_MINUTE);
  });
});
