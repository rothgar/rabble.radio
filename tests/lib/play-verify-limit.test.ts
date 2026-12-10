// tests/lib/play-verify-limit.test.ts — src/lib/play-verify-limit.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { m } = vi.hoisted(() => ({
  m: {
    executeRaw: vi.fn(),
    failureCount: vi.fn(),
    failureCreate: vi.fn(),
    callDelete: vi.fn(),
    failureDelete: vi.fn(),
  },
}));

vi.mock('@/lib/db', () => ({
  toSqliteIso: (d: Date) => d.toISOString().replace('Z', '+00:00'),
  prisma: {
    $executeRaw: m.executeRaw,
    playVerifyCall: { deleteMany: m.callDelete },
    playVerifyFailure: {
      count: m.failureCount,
      create: m.failureCreate,
      deleteMany: m.failureDelete,
    },
  },
}));

import {
  allowPlayVerifyCall,
  recordPlayVerifyFailure,
  pruneOldPlayVerifyCalls,
  PLAY_VERIFY_LIMIT_PER_MINUTE,
  MAX_GOOGLE_CALLS_PER_MINUTE,
  BACKOFF_FAILURE_THRESHOLD,
} from '@/lib/play-verify-limit';

beforeEach(() => {
  vi.clearAllMocks();
  // Default: the account has no recorded failures, i.e. it is an honest buyer.
  m.failureCount.mockResolvedValue(0);
});

describe('allowPlayVerifyCall', () => {
  it('allows the call when the account is honest and the insert lands', async () => {
    m.executeRaw.mockResolvedValue(1);
    await expect(allowPlayVerifyCall('did:plc:alice')).resolves.toBe(true);
    // An honest account (no failures) is checked once, for its own back-off.
    expect(m.failureCount).toHaveBeenCalledTimes(1);
  });

  it('refuses when the atomic insert writes no row (per-account limit reached)', async () => {
    m.executeRaw.mockResolvedValue(0);
    await expect(allowPlayVerifyCall('did:plc:alice')).resolves.toBe(false);
  });

  it('backs off an account that has failed at Google enough times', async () => {
    m.failureCount.mockResolvedValue(BACKOFF_FAILURE_THRESHOLD);
    await expect(allowPlayVerifyCall('did:plc:alice')).resolves.toBe(false);
    // Backed off before it ever reaches the insert.
    expect(m.executeRaw).not.toHaveBeenCalled();
  });

  it('applies the deployment-wide junk ceiling to an account that has already failed', async () => {
    // One recent failure (below the back-off threshold) puts the account under
    // the deployment-wide junk ceiling, which is at its limit.
    m.failureCount
      .mockResolvedValueOnce(1) // per-account back-off count
      .mockResolvedValueOnce(MAX_GOOGLE_CALLS_PER_MINUTE); // global junk count
    await expect(allowPlayVerifyCall('did:plc:alice')).resolves.toBe(false);
    expect(m.executeRaw).not.toHaveBeenCalled();
  });

  it('lets an honest buyer through even when the junk pool is full', async () => {
    // Zero recent failures means the junk ceiling is never consulted, so a full
    // shared pool cannot lock this buyer out.
    m.failureCount.mockResolvedValue(0);
    m.executeRaw.mockResolvedValue(1);
    await expect(allowPlayVerifyCall('did:plc:buyer')).resolves.toBe(true);
  });

  it('counts and inserts in one atomic statement', async () => {
    m.executeRaw.mockResolvedValue(1);
    await allowPlayVerifyCall('did:plc:alice');

    expect(m.executeRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = m.executeRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    const sql = strings.join('?');
    // One statement: the insert guarded by the per-account count only. The
    // deployment-wide ceiling is no longer in the statement — it is applied to
    // junk (rejected) attempts, not to every call.
    expect(sql).toContain('INSERT INTO "PlayVerifyCall"');
    expect(sql.match(/SELECT COUNT\(\*\) FROM "PlayVerifyCall"/g)).toHaveLength(1);
    // The per-account limit and the did are bound values, not inlined.
    expect(values).toContain('did:plc:alice');
    expect(values).toContain(PLAY_VERIFY_LIMIT_PER_MINUTE);
    // The old deployment-wide ceiling is no longer bound into the insert.
    expect(values).not.toContain(MAX_GOOGLE_CALLS_PER_MINUTE);
  });
});

describe('recordPlayVerifyFailure', () => {
  it('records a rejected token against the account', async () => {
    m.failureCreate.mockResolvedValue({});
    const now = new Date('2026-12-10T12:00:00Z');
    await recordPlayVerifyFailure('did:plc:alice', now);
    expect(m.failureCreate).toHaveBeenCalledWith({ data: { did: 'did:plc:alice', createdAt: now } });
  });
});

describe('pruneOldPlayVerifyCalls', () => {
  it('deletes old rows from both tables and returns the total removed', async () => {
    m.callDelete.mockResolvedValue({ count: 5 });
    m.failureDelete.mockResolvedValue({ count: 2 });
    const now = new Date('2026-12-10T12:00:00Z');
    await expect(pruneOldPlayVerifyCalls(now)).resolves.toBe(7);
    const cutoff = new Date('2026-12-10T11:50:00Z');
    expect(m.callDelete).toHaveBeenCalledWith({ where: { createdAt: { lt: cutoff } } });
    expect(m.failureDelete).toHaveBeenCalledWith({ where: { createdAt: { lt: cutoff } } });
  });
});
