// tests/lib/follow-import.test.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  hostFollowFindMany: vi.fn(),
  createMany: vi.fn(),
  deleteMany: vi.fn(),
  updateMany: vi.fn(),
  userUpdate: vi.fn(),
  userFindMany: vi.fn(),
  userCount: vi.fn(),
  fetchFollowsFromBluesky: vi.fn(),
  fetchActivitySubscriptions: vi.fn(),
  fetchActivitySubscriptionsForResync: vi.fn(),
  runInBackground: vi.fn(),
  loggerWarn: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    hostFollow: {
      findMany: m.hostFollowFindMany,
      createMany: m.createMany,
      deleteMany: m.deleteMany,
      updateMany: m.updateMany,
    },
    user: { update: m.userUpdate, findMany: m.userFindMany, count: m.userCount },
  },
}));
vi.mock('@/lib/follows', () => ({
  fetchFollowsFromBluesky: m.fetchFollowsFromBluesky,
  FOLLOWS_MAX: 2000,
}));
vi.mock('@/lib/atproto', () => ({
  fetchActivitySubscriptions: m.fetchActivitySubscriptions,
  fetchActivitySubscriptionsForResync: m.fetchActivitySubscriptionsForResync,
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
    // No bell list read (null): new rows keep the notifying default.
    expect(m.createMany).toHaveBeenCalledWith({
      data: [
        { hostDid: 'did:a', did: 'did:me', source: 'import', notify: true },
        { hostDid: 'did:b', did: 'did:me', source: 'import', notify: true },
      ],
    });
    expect(m.deleteMany).not.toHaveBeenCalled();
    expect(m.updateMany).not.toHaveBeenCalled();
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
        { hostDid: 'did:a', did: 'did:me', source: 'import', notify: true },
        { hostDid: 'did:c', did: 'did:me', source: 'import', notify: true },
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
      { hostDid: 'did:a', source: 'manual', notify: true },
      { hostDid: 'did:b', source: 'import', notify: true },
    ]);
    const { added } = await importHostFollows('did:me', ['did:a', 'did:b'], NOW);
    expect(added).toBe(0);
    expect(m.createMany).not.toHaveBeenCalled();
  });

  it('drops an import-sourced row for an account no longer followed, but never a manual one', async () => {
    m.hostFollowFindMany.mockResolvedValueOnce([
      { hostDid: 'did:gone-import', source: 'import', notify: true },
      { hostDid: 'did:gone-manual', source: 'manual', notify: true },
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
      { hostDid: 'did:non-rabble', source: 'manual', notify: true },
      { hostDid: 'did:a', source: 'import', notify: true },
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
    expect(m.createMany).toHaveBeenCalledWith({
      data: [{ hostDid: 'did:a', did: 'did:me', source: 'import', notify: true }],
    });
  });
});

describe('importHostFollows with a bell list (issue #977)', () => {
  it('sets the notify flag of new rows from the bell list', async () => {
    m.hostFollowFindMany.mockResolvedValueOnce([]);
    m.userFindMany.mockResolvedValueOnce([{ did: 'did:a' }, { did: 'did:b' }]);
    await importHostFollows('did:me', ['did:a', 'did:b'], NOW, new Set(['did:a']));
    expect(m.createMany).toHaveBeenCalledWith({
      data: [
        { hostDid: 'did:a', did: 'did:me', source: 'import', notify: true },
        { hostDid: 'did:b', did: 'did:me', source: 'import', notify: false },
      ],
    });
  });

  it('turns the flag on for an imported row whose host gained a bell', async () => {
    m.hostFollowFindMany.mockResolvedValueOnce([
      { hostDid: 'did:a', source: 'import', notify: false },
    ]);
    await importHostFollows('did:me', ['did:a'], NOW, new Set(['did:a']));
    expect(m.updateMany).toHaveBeenCalledWith({
      where: { did: 'did:me', hostDid: { in: ['did:a'] }, source: 'import' },
      data: { notify: true },
    });
  });

  it('turns the flag off for an imported row whose host lost its bell', async () => {
    m.hostFollowFindMany.mockResolvedValueOnce([
      { hostDid: 'did:a', source: 'import', notify: true },
    ]);
    await importHostFollows('did:me', ['did:a'], NOW, new Set());
    expect(m.updateMany).toHaveBeenCalledWith({
      where: { did: 'did:me', hostDid: { in: ['did:a'] }, source: 'import' },
      data: { notify: false },
    });
  });

  it('never touches the notify flag of a manual follow', async () => {
    m.hostFollowFindMany.mockResolvedValueOnce([
      { hostDid: 'did:a', source: 'manual', notify: true },
      { hostDid: 'did:b', source: 'import', notify: true },
    ]);
    // Bell is on for neither host: the imported row must be turned off, the
    // manual row must be left alone.
    await importHostFollows('did:me', ['did:a', 'did:b'], NOW, new Set());
    const calls = m.updateMany.mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toEqual({
      where: { did: 'did:me', hostDid: { in: ['did:b'] }, source: 'import' },
      data: { notify: false },
    });
  });

  it('leaves every flag untouched when the bell list could not be read', async () => {
    const existing = [
      { hostDid: 'did:a', source: 'import', notify: true },
      { hostDid: 'did:b', source: 'manual', notify: true },
    ];
    m.hostFollowFindMany.mockResolvedValue(existing);
    await importHostFollows('did:me', ['did:a', 'did:b'], NOW, null);
    expect(m.updateMany).not.toHaveBeenCalled();
    // New rows fall back to the notifying default rather than being muted.
    m.userFindMany.mockResolvedValueOnce([{ did: 'did:c' }]);
    await importHostFollows('did:me', ['did:a', 'did:b', 'did:c'], NOW, null);
    expect(m.createMany).toHaveBeenCalledWith({
      data: [{ hostDid: 'did:c', did: 'did:me', source: 'import', notify: true }],
    });
  });
});

describe('importFollowsOnSignup', () => {
  it('fetches the signup Bluesky follows and bell list and imports them in the background', async () => {
    m.fetchFollowsFromBluesky.mockResolvedValueOnce(['did:a']);
    m.fetchActivitySubscriptions.mockResolvedValueOnce(new Set(['did:a']));
    m.hostFollowFindMany.mockResolvedValueOnce([]);
    m.userFindMany.mockResolvedValueOnce([{ did: 'did:a' }]);
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    importFollowsOnSignup('did:me', fetchImpl);
    expect(m.runInBackground).toHaveBeenCalledWith(expect.any(Promise), 'follow_import.signup');
    await (m.runInBackground.mock.calls[0][0] as Promise<unknown>);
    expect(m.fetchFollowsFromBluesky).toHaveBeenCalledWith('did:me', fetchImpl, 2000);
    expect(m.fetchActivitySubscriptions).toHaveBeenCalledWith('did:me');
    expect(m.createMany).toHaveBeenCalledWith({
      data: [{ hostDid: 'did:a', did: 'did:me', source: 'import', notify: true }],
    });
  });
});

describe('resyncDueFollowImports', () => {
  it('sizes the per-tick batch from the user count and resyncs the oldest imports', async () => {
    // 7,200 users / 288 ticks a day => a batch of 25 per tick.
    m.userCount.mockResolvedValue(7200);
    m.userFindMany.mockResolvedValueOnce([{ did: 'did:a' }, { did: 'did:b' }]);
    m.fetchFollowsFromBluesky.mockResolvedValue([]);
    m.fetchActivitySubscriptionsForResync.mockResolvedValue(new Set(['did:a']));
    m.hostFollowFindMany.mockResolvedValue([]);
    const { attempted, succeeded } = await resyncDueFollowImports(NOW, vi.fn() as unknown as typeof fetch);
    expect(attempted).toBe(2);
    expect(succeeded).toBe(2);
    expect(m.userFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          bannedAt: null,
          signedOutAt: null,
          did: { not: 'did:rabble:system' },
          OR: [
            { followsImportedAt: null },
            { followsImportedAt: { lt: new Date(NOW.getTime() - FOLLOW_IMPORT_RESYNC_INTERVAL_MS) } },
          ],
        },
        take: 25,
      })
    );
    expect(m.fetchFollowsFromBluesky).toHaveBeenCalledTimes(2);
    // The bell list is read for every user in the batch, through the
    // resync-specific reader that never refreshes a token (issue #984).
    expect(m.fetchActivitySubscriptionsForResync).toHaveBeenCalledTimes(2);
    expect(m.fetchActivitySubscriptions).not.toHaveBeenCalled();
  });

  it('never resyncs a user who has signed out and not come back', async () => {
    // The OAuth session is deliberately kept on sign-out (so the PDS copy and
    // teardown still work), so the cron cannot lean on the session's absence to
    // tell who to skip. It stands down on the signedOutAt flag instead: a
    // signed-out user is filtered out of the due set, so no authenticated read
    // is ever made on their behalf (issue #997).
    m.userCount.mockResolvedValue(7200);
    m.userFindMany.mockResolvedValueOnce([]);
    await resyncDueFollowImports(NOW, vi.fn() as unknown as typeof fetch);
    expect(m.userFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ signedOutAt: null }),
      })
    );
  });

  it('does not resync the system host (no Bluesky account, no OAuth session)', async () => {
    m.userCount.mockResolvedValue(7200);
    m.userFindMany.mockResolvedValueOnce([{ did: 'did:rabble:system' }]);
    m.fetchFollowsFromBluesky.mockResolvedValue([]);
    m.fetchActivitySubscriptionsForResync.mockResolvedValue(new Set());
    m.hostFollowFindMany.mockResolvedValue([]);
    await resyncDueFollowImports(NOW);
    expect(m.fetchActivitySubscriptionsForResync).not.toHaveBeenCalledWith('did:rabble:system');
    expect(m.fetchFollowsFromBluesky).not.toHaveBeenCalledWith(
      'did:rabble:system',
      expect.anything(),
      2000
    );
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
    // The failed attempt is stamped so the user rotates to the back of the
    // queue, but followsImportedAt stays untouched: they are still due.
    expect(m.userUpdate).toHaveBeenCalledTimes(1);
    expect(m.userUpdate).toHaveBeenCalledWith({
      where: { did: 'did:a' },
      data: { followsResyncAttemptedAt: NOW },
    });
    expect(m.loggerWarn).toHaveBeenCalledWith('follow_import.resync_failed', expect.objectContaining({ did: 'did:a' }));
  });

  it('stamps the attempt time on success and failure alike', async () => {
    m.userCount.mockResolvedValue(7200);
    m.userFindMany.mockResolvedValueOnce([{ did: 'did:a' }, { did: 'did:b' }]);
    m.fetchFollowsFromBluesky
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('bluesky down'));
    m.fetchActivitySubscriptionsForResync.mockResolvedValue(new Set());
    m.hostFollowFindMany.mockResolvedValue([]);
    const { succeeded } = await resyncDueFollowImports(NOW);
    expect(succeeded).toBe(1);
    expect(m.userUpdate).toHaveBeenCalledWith({
      where: { did: 'did:a' },
      data: { followsResyncAttemptedAt: NOW },
    });
    expect(m.userUpdate).toHaveBeenCalledWith({
      where: { did: 'did:b' },
      data: { followsResyncAttemptedAt: NOW },
    });
  });

  it('orders the due queue by last attempt so a failing user rotates to the back', async () => {
    m.userCount.mockResolvedValue(7200);
    m.userFindMany.mockResolvedValueOnce([{ did: 'did:a' }]);
    m.fetchFollowsFromBluesky.mockResolvedValue([]);
    m.fetchActivitySubscriptionsForResync.mockResolvedValue(new Set());
    m.hostFollowFindMany.mockResolvedValue([]);
    await resyncDueFollowImports(NOW);
    expect(m.userFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ followsResyncAttemptedAt: 'asc' }, { createdAt: 'asc' }],
      })
    );
  });

  it('keeps resyncing later users when an earlier user fails', async () => {
    m.userCount.mockResolvedValue(7200);
    m.userFindMany.mockResolvedValueOnce([{ did: 'did:a' }, { did: 'did:b' }]);
    m.fetchFollowsFromBluesky
      .mockRejectedValueOnce(new Error('bluesky down'))
      .mockResolvedValueOnce([]);
    m.fetchActivitySubscriptionsForResync.mockResolvedValue(new Set());
    m.hostFollowFindMany.mockResolvedValue([]);
    const { attempted, succeeded } = await resyncDueFollowImports(NOW);
    expect(attempted).toBe(2);
    expect(succeeded).toBe(1);
  });

  it('still imports the follows when the bell list cannot be read', async () => {
    m.userCount.mockResolvedValue(7200);
    m.userFindMany
      .mockResolvedValueOnce([{ did: 'did:a' }]) // the due users
      .mockResolvedValueOnce([{ did: 'did:h' }]); // did:h has a rabble account
    m.fetchFollowsFromBluesky.mockResolvedValueOnce(['did:h']);
    m.fetchActivitySubscriptionsForResync.mockResolvedValueOnce(null);
    m.hostFollowFindMany.mockResolvedValueOnce([]);
    const { succeeded } = await resyncDueFollowImports(NOW);
    expect(succeeded).toBe(1);
    // No bell list: the new row keeps the notifying default.
    expect(m.createMany).toHaveBeenCalledWith({
      data: [{ hostDid: 'did:h', did: 'did:a', source: 'import', notify: true }],
    });
  });

  it('does nothing when no one is due', async () => {
    m.userCount.mockResolvedValue(0);
    m.userFindMany.mockResolvedValueOnce([]);
    expect(await resyncDueFollowImports(NOW)).toEqual({ attempted: 0, succeeded: 0 });
    expect(m.fetchFollowsFromBluesky).not.toHaveBeenCalled();
  });
});
