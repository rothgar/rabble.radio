// tests/lib/play-verify-limit.test.ts — src/lib/play-verify-limit.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { m } = vi.hoisted(() => ({
  m: {
    executeRaw: vi.fn(),
    deleteMany: vi.fn(),
  },
}));

vi.mock('@/lib/db', () => ({
  toSqliteIso: (d: Date) => d.toISOString().replace('Z', '+00:00'),
  prisma: {
    $executeRaw: m.executeRaw,
    playVerifyCall: { deleteMany: m.deleteMany },
  },
}));

import {
  allowPlayVerifyCall,
  pruneOldPlayVerifyCalls,
  PLAY_VERIFY_LIMIT_PER_MINUTE,
  MAX_GOOGLE_CALLS_PER_MINUTE,
} from '@/lib/play-verify-limit';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('allowPlayVerifyCall', () => {
  it('allows the call when the atomic insert lands a row', async () => {
    m.executeRaw.mockResolvedValue(1);
    await expect(allowPlayVerifyCall('did:plc:alice')).resolves.toBe(true);
  });

  it('refuses when the atomic insert writes no row (limit reached)', async () => {
    m.executeRaw.mockResolvedValue(0);
    await expect(allowPlayVerifyCall('did:plc:alice')).resolves.toBe(false);
  });

  it('counts and inserts in one statement, so concurrent calls cannot both pass', async () => {
    m.executeRaw.mockResolvedValue(1);
    await allowPlayVerifyCall('did:plc:alice');

    expect(m.executeRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = m.executeRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    const sql = strings.join('?');
    // One statement: the insert and the count guards against it.
    expect(sql).toContain('INSERT INTO "PlayVerifyCall"');
    // Two count guards in the one statement: the per-account count and the
    // deployment-wide count, so neither limit can be raced past.
    expect(sql.match(/SELECT COUNT\(\*\) FROM "PlayVerifyCall"/g)).toHaveLength(2);
    // The limits are bound values, not inlined, and the did is bound too.
    expect(values).toContain('did:plc:alice');
    expect(values).toContain(PLAY_VERIFY_LIMIT_PER_MINUTE);
    expect(values).toContain(MAX_GOOGLE_CALLS_PER_MINUTE);
  });
});

describe('pruneOldPlayVerifyCalls', () => {
  it('deletes rows older than the prune horizon and returns the count', async () => {
    m.deleteMany.mockResolvedValue({ count: 7 });
    const now = new Date('2026-12-10T12:00:00Z');
    await expect(pruneOldPlayVerifyCalls(now)).resolves.toBe(7);
    expect(m.deleteMany).toHaveBeenCalledWith({
      where: { createdAt: { lt: new Date('2026-12-10T11:50:00Z') } },
    });
  });
});
