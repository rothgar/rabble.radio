// tests/lib/follow-import.test.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  hostFollowFindMany: vi.fn(),
  createMany: vi.fn(),
  deleteMany: vi.fn(),
  userUpdate: vi.fn(),
  userFindMany: vi.fn(),
  userCount: vi.fn(),
  fetchFollowsFromBluesky: vi.fn(),
  runInBackground: vi.fn(),
  loggerWarn: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    hostFollow: { findMany: m.hostFollowFindMany, createMany: m.createMany, deleteMany: m.deleteMany },
    user: { update: m.userUpdate, findMany: m.userFindMany, count: m.userCount },
  },
}));
vi.mock('@/lib/follows', () => ({
  fetchFollowsFromBluesky: m.fetchFollowsFromBluesky,
  FOLLOWS_MAX: 2000,
}));
vi.mock('@/lib/background', () => ({ runInBackground: m.runInBackground }));
vi.mock('@/lib/logger', () => ({ logger: { warn: m.loggerWarn, info: vi.fn(), error: vi.fn() } }));

import {
  FOLLOW_IMPORT_RESYNC_INTERVAL_MS,
  importFollowsOnSignup,
  importHostFollows,
  resyncDueFollowImports,
} from '@/lib/follow-import';

const NOW = new Date('2026-11-28T00:00:00Z');

beforeEach(() => {
  vi.clearAllMocks();
  m.userUpdate.mockResolvedValue({});
});

describe('importHostFollows', () => {
  it('creates import-sourced rows for newly-followed rabble accounts and stamps followsImportedAt', async () => {
    m.hostFollowFindMany.mockResolvedValueOnce([]);
    m.userFindMany.mockResolvedValueOnce([{ did: 'did:a' }, { did: 'did:b' }]);
    const { added, removed } = await importHostFollows('did:me', ['did:a', 'did:b'], NOW);
    expect(added).toBe(2);
    expect(removed).toBe(0);
    expect(m.createMany).toHaveBeenCalledWith({
      data: [
        { hostDid: 'did:a', did: 'did:me', source: 'import' },
        { hostDid: 'did:b', did: 'did:me', source: 'import' },
      ],
    });
    expect(m.deleteMany).not.toHaveBeenCalled();
    expect(m.userUpdate).toHaveBeenCalledWith({ where: { did: 'did:me' }, data: { followsImportedAt: NOW } });
  });

  it('stores only the rabble accounts from a list mixing rabble and non-rabble accounts', async () => {
    m.hostFollowFindMany.mockResolvedValueOnce([]);
    // Only did:a and did:c have a rabble account; did:b and did:d do not.
    m.userFindMany.mockResolvedValueOnce([{ did: 'did:a' }, { did: 'did:c' }]);
    const { added } = await importHostFollows('did:me', ['did:a', 'did:b', 'did:c', 'did:d'], NOW);
    expect(added).toBe(2);
    expect(m.createMany).toHaveBeenCalledWith({
      data: [
        { hostDid: 'did:a', did: 'did:me', source: 'import' },
        { hostDid: 'did:c', did: 'did:me', source: 'import' },
      ],
    });
  });

  it('creates no rows when none of the followed accounts have a rabble account', async () => {
    m.hostFollowFindMany.mockResolvedValueOnce([]);
    m.userFindMany.mockResolvedValueOnce([]);
    const { added } = await importHostFollows('did:me', ['did:a', 'did:b'], NOW);
    expect(added).toBe(0);
    expect(m.createMany).not.toHaveBeenCalled();
  });

  it('never creates a row for a host already followed, manually or imported', async () => {
    m.hostFollowFindMany.mockResolvedValueOnce([
      { hostDid: 'did:a', source: 'manual' },
      { hostDid: 'did:b', source: 'import' },
    ]);
    const { added } = await importHostFollows('did:me', ['did:a', 'did:b'], NOW);
    expect(added).toBe(0);
    expect(m.createMany).not.toHaveBeenCalled();
  });

  it('drops an import-sourced row for an account no longer followed, but never a manual one', async () => {
    m.hostFollowFindMany.mockResolvedValueOnce([
      { hostDid: 'did:gone-import', source: 'import' },
      { hostDid: 'did:gone-manual', source: 'manual' },
    ]);
    const { removed } = await importHostFollows('did:me', [], NOW);
    expect(removed).toBe(1);
    expect(m.deleteMany).toHaveBeenCalledWith({
      where: { did: 'did:me', hostDid: { in: ['did:gone-import'] }, source: 'import' },
    });
  });

  it('keeps a manual follow of a non-rabble account across a re-sync', async () => {
    // A manual follow of a non-rabble account (did:non-rabble) alongside an
    // imported follow of a rabble account (did:a) that is no longer followed.
    m.hostFollowFindMany.mockResolvedValueOnce([
      { hostDid: 'did:non-rabble', source: 'manual' },
      { hostDid: 'did:a', source: 'import' },
    ]);
    const { removed } = await importHostFollows('did:me', [], NOW);
    // Only the import-sourced row is dropped; the manual row is untouched.
    expect(removed).toBe(1);
    expect(m.deleteMany).toHaveBeenCalledWith({
      where: { did: 'did:me', hostDid: { in: ['did:a'] }, source: 'import' },
    });
  });

  it('never follows yourself even if Bluesky somehow returns your own DID', async () => {
    m.hostFollowFindMany.mockResolvedValueOnce([]);
    m.userFindMany.mockResolvedValueOnce([{ did: 'did:a' }]);
    const { added } = await importHostFollows('did:me', ['did:me', 'did:a'], NOW);
    expect(added).toBe(1);
    expect(m.createMany).toHaveBeenCalledWith({ data: [{ hostDid: 'did:a', did: 'did:me', source: 'import' }] });
  });
});

describe('importFollowsOnSignup', () => {
  it('fetches the signup Bluesky follows and imports them in the background', async () => {
    m.fetchFollowsFromBluesky.mockResolvedValueOnce(['did:a']);
    m.hostFollowFindMany.mockResolvedValueOnce([]);
    m.userFindMany.mockResolvedValueOnce([{ did: 'did:a' }]);
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    importFollowsOnSignup('did:me', fetchImpl);
    expect(m.runInBackground).toHaveBeenCalledWith(expect.any(Promise), 'follow_import.signup');
    await (m.runInBackground.mock.calls[0][0] as Promise<unknown>);
    expect(m.fetchFollowsFromBluesky).toHaveBeenCalledWith('did:me', fetchImpl, 2000);
    expect(m.createMany).toHaveBeenCalledWith({ data: [{ hostDid: 'did:a', did: 'did:me', source: 'import' }] });
  });
});

describe('resyncDueFollowImports', () => {
  it('sizes the per-tick batch from the user count and resyncs the oldest imports', async () => {
    // 7,200 users / 288 ticks a day => a batch of 25 per tick.
    m.userCount.mockResolvedValue(7200);
    m.userFindMany.mockResolvedValueOnce([{ did: 'did:a' }, { did: 'did:b' }]);
    m.fetchFollowsFromBluesky.mockResolvedValue([]);
    m.hostFollowFindMany.mockResolvedValue([]);
    const { attempted, succeeded } = await resyncDueFollowImports(NOW, vi.fn() as unknown as typeof fetch);
    expect(attempted).toBe(2);
    expect(succeeded).toBe(2);
    expect(m.userFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          bannedAt: null,
          OR: [
            { followsImportedAt: null },
            { followsImportedAt: { lt: new Date(NOW.getTime() - FOLLOW_IMPORT_RESYNC_INTERVAL_MS) } },
          ],
        },
        take: 25,
      })
    );
    expect(m.fetchFollowsFromBluesky).toHaveBeenCalledTimes(2);
  });

  it('grows the batch as the user base grows so the whole base is covered in a day', async () => {
    // 10,000 users / 288 ticks a day => a batch of 35 (ceil) per tick.
    m.userCount.mockResolvedValue(10000);
    m.userFindMany.mockResolvedValueOnce([]);
    await resyncDueFollowImports(NOW, vi.fn() as unknown as typeof fetch);
    expect(m.userFindMany).toHaveBeenCalledWith(expect.objectContaining({ take: 35 }));
  });

  it('logs and skips a user whose fetch fails, leaving them due again next tick', async () => {
    m.userCount.mockResolvedValue(7200);
    m.userFindMany.mockResolvedValueOnce([{ did: 'did:a' }]);
    m.fetchFollowsFromBluesky.mockRejectedValueOnce(new Error('bluesky down'));
    const { attempted, succeeded } = await resyncDueFollowImports(NOW);
    expect(attempted).toBe(1);
    expect(succeeded).toBe(0);
    expect(m.userUpdate).not.toHaveBeenCalled();
    expect(m.loggerWarn).toHaveBeenCalledWith('follow_import.resync_failed', expect.objectContaining({ did: 'did:a' }));
  });

  it('does nothing when no one is due', async () => {
    m.userCount.mockResolvedValue(0);
    m.userFindMany.mockResolvedValueOnce([]);
    expect(await resyncDueFollowImports(NOW)).toEqual({ attempted: 0, succeeded: 0 });
    expect(m.fetchFollowsFromBluesky).not.toHaveBeenCalled();
  });
});
