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
  BUYER_RESERVED_CALLS_PER_MINUTE,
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

  it('counts and inserts in one atomic statement', async () => {
    m.executeRaw.mockResolvedValue(1);
    await allowPlayVerifyCall('did:plc:alice');

    expect(m.executeRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = m.executeRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    const sql = strings.join('?');
    // One statement: the insert guarded by both the per-account count and the
    // deployment-wide ceiling, so neither limit can be raced past.
    expect(sql).toContain('INSERT INTO "PlayVerifyCall"');
    // Three count subqueries: the per-account limit, the deployment-wide
    // ceiling, and the prior-call check inside the ceiling CASE.
    expect(sql.match(/SELECT COUNT\(\*\) FROM "PlayVerifyCall"/g)).toHaveLength(3);
    // The per-account limit, the ceiling, and the did are bound values, not
    // inlined.
    expect(values).toContain('did:plc:alice');
    expect(values).toContain(PLAY_VERIFY_LIMIT_PER_MINUTE);
    expect(values).toContain(MAX_GOOGLE_CALLS_PER_MINUTE);
  });

  it('decides the ceiling inside the insert (full share only for a clean first call)', async () => {
    m.executeRaw.mockResolvedValue(1);
    await allowPlayVerifyCall('did:plc:alice');
    const [strings, ...values] = m.executeRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    const sql = strings.join('?');
    // The ceiling is chosen inside the INSERT by a CASE: the full (buyer-
    // reserved) share for a clean first call, the reduced share otherwise.
    // Both values are bound; the CASE picks at run time, so the decision and
    // the insert are one atomic statement.
    expect(sql).toContain('CASE');
    expect(values).toContain(MAX_GOOGLE_CALLS_PER_MINUTE);
    expect(values).toContain(MAX_GOOGLE_CALLS_PER_MINUTE - BUYER_RESERVED_CALLS_PER_MINUTE);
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
