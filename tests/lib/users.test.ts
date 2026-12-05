// tests/lib/users.test.ts
//
// Exercises findMigratedHostDid and reassignHostIdentity, the Bluesky DID
// migration helpers, against a mocked Prisma client and a mocked PLC
// directory resolver.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockFindFirst, mockFindMany, mockUpdate, mockUpdateMany, mockExecuteRaw, mockResolveDidMigrationTarget } =
  vi.hoisted(() => ({
    mockFindFirst: vi.fn(),
    mockFindMany: vi.fn(),
    mockUpdate: vi.fn(),
    mockUpdateMany: vi.fn(),
    mockExecuteRaw: vi.fn(),
    mockResolveDidMigrationTarget: vi.fn(),
  }));

vi.mock('@/lib/db', () => ({
  prisma: {
    user: { findFirst: mockFindFirst, findMany: mockFindMany, update: mockUpdate, updateMany: mockUpdateMany },
    $executeRaw: mockExecuteRaw,
  },
}));

vi.mock('@/lib/atproto-runtime', () => ({
  resolveDidMigrationTarget: mockResolveDidMigrationTarget,
}));

import { findMigratedHostDid, getUserLocales, observeUserLocale, reassignHostIdentity, setUserLocale } from '@/lib/users';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('findMigratedHostDid', () => {
  it('returns null when no other row claims the handle', async () => {
    mockFindFirst.mockResolvedValueOnce(null);
    const result = await findMigratedHostDid('did:plc:new', 'alice.bsky.social');
    expect(result).toBeNull();
    expect(mockResolveDidMigrationTarget).not.toHaveBeenCalled();
  });

  it('returns the old DID when its PLC log points at the new one', async () => {
    mockFindFirst.mockResolvedValueOnce({ did: 'did:plc:old' });
    mockResolveDidMigrationTarget.mockResolvedValueOnce('did:plc:new');

    const result = await findMigratedHostDid('did:plc:new', 'alice.bsky.social');

    expect(mockFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { handle: 'alice.bsky.social', did: { not: 'did:plc:new' } } })
    );
    expect(mockResolveDidMigrationTarget).toHaveBeenCalledWith('did:plc:old');
    expect(result).toBe('did:plc:old');
  });

  it('returns null when the old DID has no recorded migration pointer', async () => {
    mockFindFirst.mockResolvedValueOnce({ did: 'did:plc:old' });
    mockResolveDidMigrationTarget.mockResolvedValueOnce(null);

    const result = await findMigratedHostDid('did:plc:new', 'alice.bsky.social');
    expect(result).toBeNull();
  });

  it('returns null when the old DID points somewhere other than the new DID', async () => {
    // A recycled handle: the stale row's old DID migrated to some third DID,
    // not the one now claiming the handle, so it's not the same identity.
    mockFindFirst.mockResolvedValueOnce({ did: 'did:plc:old' });
    mockResolveDidMigrationTarget.mockResolvedValueOnce('did:plc:someone-else');

    const result = await findMigratedHostDid('did:plc:new', 'alice.bsky.social');
    expect(result).toBeNull();
  });
});

describe('reassignHostIdentity', () => {
  it('re-points every host-keyed table and updates User.did last', async () => {
    mockExecuteRaw.mockResolvedValue(1);

    await reassignHostIdentity('did:plc:old', 'did:plc:new');

    expect(mockExecuteRaw).toHaveBeenCalledTimes(6);
    const lastCall = mockExecuteRaw.mock.calls.at(-1)?.[0] as TemplateStringsArray;
    expect(lastCall.join('')).toContain('UPDATE "User"');
  });

  it('is a no-op when the DID did not actually change', async () => {
    await reassignHostIdentity('did:plc:same', 'did:plc:same');
    expect(mockExecuteRaw).not.toHaveBeenCalled();
  });
});

describe('setUserLocale', () => {
  it('writes the locale and stamps localeSetAt, pinning it against later observation (issue #562)', async () => {
    mockUpdate.mockResolvedValue({});
    await setUserLocale('did:plc:a', 'ja');
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { did: 'did:plc:a' },
      data: { locale: 'ja', localeSetAt: expect.any(Date) },
    });
  });
});

describe('observeUserLocale', () => {
  it('writes the locale only while nobody has deliberately chosen one (issue #562)', async () => {
    mockUpdateMany.mockResolvedValue({ count: 1 });
    await observeUserLocale('did:plc:a', 'ja');
    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: { did: 'did:plc:a', localeSetAt: null },
      data: { locale: 'ja' },
    });
  });
});

describe('getUserLocales', () => {
  it('returns an empty map with no DIDs', async () => {
    expect(await getUserLocales([])).toEqual(new Map());
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  it('maps every DID to its stored locale, defaulting a missing or unsupported value to English', async () => {
    mockFindMany.mockResolvedValue([
      { did: 'did:a', locale: 'ja' },
      { did: 'did:b', locale: 'fr' },
    ]);
    const result = await getUserLocales(['did:a', 'did:b', 'did:c']);
    expect(result.get('did:a')).toBe('ja');
    expect(result.get('did:b')).toBe('en');
    expect(result.has('did:c')).toBe(false);
  });

  it('de-duplicates and chunks past the bind-parameter limit', async () => {
    mockFindMany.mockResolvedValue([]);
    const dids = Array.from({ length: 150 }, (_, i) => `did:${i % 100}`);
    await getUserLocales(dids);
    expect(mockFindMany.mock.calls.length).toBeGreaterThan(1);
    for (const call of mockFindMany.mock.calls) {
      expect((call[0].where.did.in as string[]).length).toBeLessThanOrEqual(90);
    }
  });
});
