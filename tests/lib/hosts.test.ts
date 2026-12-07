// tests/lib/hosts.test.ts
//
// Exercises the getTopHosts ranking logic and the resolveHostByIdentifier
// DID/handle resolution (issue #680) against a mocked Prisma client.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockSpaceFindMany, mockUserFindUnique, mockUserFindFirst, mockUserUpdate, mockResolveHandleToDid, mockResolveDidDocument, mockHandleFromDidDocument } =
  vi.hoisted(() => ({
    mockSpaceFindMany: vi.fn(),
    mockUserFindUnique: vi.fn(),
    mockUserFindFirst: vi.fn(),
    mockUserUpdate: vi.fn(),
    mockResolveHandleToDid: vi.fn(),
    mockResolveDidDocument: vi.fn(),
    mockHandleFromDidDocument: vi.fn(),
  }));

vi.mock('@/lib/db', () => ({
  prisma: {
    space: {
      findMany: mockSpaceFindMany,
    },
    user: {
      findUnique: mockUserFindUnique,
      findFirst: mockUserFindFirst,
      update: mockUserUpdate,
    },
  },
}));

vi.mock('@/lib/atproto-runtime', () => ({
  resolveHandleToDid: mockResolveHandleToDid,
  resolveDidDocument: mockResolveDidDocument,
  handleFromDidDocument: mockHandleFromDidDocument,
}));

import { getTopHosts, resolveHostByIdentifier } from '@/lib/hosts';

const NOW = new Date('2025-01-02T00:00:00Z');

function host(did: string, handle: string) {
  return {
    id: did,
    did,
    handle,
    displayName: null,
    avatarUrl: null,
    createdAt: new Date('2025-01-01T00:00:00Z'),
    updatedAt: new Date('2025-01-01T00:00:00Z'),
  };
}

function space(overrides: Record<string, unknown>) {
  return {
    id: 'sp',
    slug: 'sp',
    title: 'Room',
    description: null,
    hostId: 'did:plc:host1',
    isLive: false,
    listenerCount: 0,
    speakerCount: 0,
    reactionCount: 0,
    audience: 'public',
    createdAt: new Date('2025-01-01T00:00:00Z'),
    updatedAt: new Date('2025-01-01T00:00:00Z'),
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mockUserUpdate.mockResolvedValue(undefined);
});

describe('getTopHosts', () => {
  it('ranks hosts by popularity and boosts those with upcoming scheduled spaces', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([
      // Host A: very popular, no upcoming.
      space({
        id: 'a1',
        hostId: 'did:plc:hostA',
        host: host('did:plc:hostA', 'alice.bsky.social'),
        listenerCount: 100,
        speakerCount: 5,
        reactionCount: 50,
        status: 'live',
      }),
      // Host B: low popularity but has an upcoming scheduled space.
      space({
        id: 'b1',
        hostId: 'did:plc:hostB',
        host: host('did:plc:hostB', 'bob.bsky.social'),
        listenerCount: 1,
        speakerCount: 0,
        reactionCount: 0,
        status: 'scheduled',
        scheduledAt: new Date('2025-02-01T00:00:00Z'),
      }),
    ]);

    const hosts = await getTopHosts(10, NOW);

    // Host B (has upcoming) ranks first despite lower popularity.
    expect(hosts[0].host.handle).toBe('bob.bsky.social');
    expect(hosts[0].upcoming).toHaveLength(1);
    expect(hosts[0].upcoming[0].id).toBe('b1');
    expect(hosts[1].host.handle).toBe('alice.bsky.social');
    expect(hosts[1].popularity).toBe(155);
  });

  it('does not list past scheduled spaces as upcoming', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([
      space({
        id: 's2',
        hostId: 'did:plc:hostA',
        host: host('did:plc:hostA', 'alice.bsky.social'),
        status: 'scheduled',
        scheduledAt: new Date('2024-12-01T00:00:00Z'),
      }),
    ]);

    const hosts = await getTopHosts(10, NOW);
    expect(hosts).toHaveLength(1);
    expect(hosts[0].popularity).toBe(0);
    expect(hosts[0].upcoming).toHaveLength(0);
  });

  it('respects the limit', async () => {
    const many = Array.from({ length: 15 }, (_, i) =>
      space({
        id: `sp${i}`,
        hostId: `did:plc:host${i}`,
        host: host(`did:plc:host${i}`, `h${i}.bsky.social`),
        listenerCount: i,
        status: 'live',
      })
    );
    mockSpaceFindMany.mockResolvedValueOnce(many);
    const hosts = await getTopHosts(10, NOW);
    expect(hosts.length).toBe(10);
  });

  it('excludes the viewer themself', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([
      space({ id: 'a1', hostId: 'did:plc:hostA', host: host('did:plc:hostA', 'alice.bsky.social'), listenerCount: 100, status: 'live' }),
      space({ id: 'b1', hostId: 'did:plc:hostB', host: host('did:plc:hostB', 'bob.bsky.social'), listenerCount: 1, status: 'live' }),
    ]);
    const hosts = await getTopHosts(10, NOW, { excludeDid: 'did:plc:hostA' });
    expect(hosts.map((h) => h.host.did)).toEqual(['did:plc:hostB']);
  });

  it('excludes blocked hosts', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([
      space({ id: 'a1', hostId: 'did:plc:hostA', host: host('did:plc:hostA', 'alice.bsky.social'), listenerCount: 100, status: 'live' }),
      space({ id: 'b1', hostId: 'did:plc:hostB', host: host('did:plc:hostB', 'bob.bsky.social'), listenerCount: 1, status: 'live' }),
    ]);
    const hosts = await getTopHosts(10, NOW, { blockedDids: new Set(['did:plc:hostA']) });
    expect(hosts.map((h) => h.host.did)).toEqual(['did:plc:hostB']);
  });

  it('flags a host as a supporter once they have a verified tip, not before', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([
      space({
        id: 'a1',
        hostId: 'did:plc:hostA',
        host: { ...host('did:plc:hostA', 'alice.bsky.social'), firstTipAt: new Date('2026-11-01T00:00:00Z') },
      }),
      space({ id: 'b1', hostId: 'did:plc:hostB', host: host('did:plc:hostB', 'bob.bsky.social') }),
    ]);
    const hosts = await getTopHosts(10, NOW);
    expect(hosts.find((h) => h.host.did === 'did:plc:hostA')?.host.isSupporter).toBe(true);
    expect(hosts.find((h) => h.host.did === 'did:plc:hostB')?.host.isSupporter).toBe(false);
  });

  it('never ranks the reserved system host (issue #265)', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([
      space({
        id: 'sys1',
        hostId: 'did:rabble:system',
        host: host('did:rabble:system', 'system.rabble.radio'),
        listenerCount: 1000,
      }),
      space({ id: 'b1', hostId: 'did:plc:hostB', host: host('did:plc:hostB', 'bob.bsky.social') }),
    ]);
    const hosts = await getTopHosts(10, NOW);
    expect(hosts.find((h) => h.host.did === 'did:rabble:system')).toBeUndefined();
  });

  it('never ranks a restricted show (issue #331)', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([
      space({
        id: 'a1',
        hostId: 'did:plc:hostA',
        host: host('did:plc:hostA', 'alice.bsky.social'),
        listenerCount: 1000,
        audience: 'invited',
      }),
      space({ id: 'b1', hostId: 'did:plc:hostB', host: host('did:plc:hostB', 'bob.bsky.social') }),
    ]);
    const hosts = await getTopHosts(10, NOW);
    expect(hosts.find((h) => h.host.did === 'did:plc:hostA')).toBeUndefined();
    expect(hosts.find((h) => h.host.did === 'did:plc:hostB')).toBeDefined();
  });
});

function user(overrides: Record<string, unknown> = {}) {
  return {
    did: 'did:plc:alice',
    handle: 'alice.bsky.social',
    displayName: 'Alice',
    avatarUrl: null,
    firstTipAt: null,
    ...overrides,
  };
}

describe('resolveHostByIdentifier', () => {
  it('looks a DID up directly, refreshing the cached handle from the DID document', async () => {
    mockUserFindUnique.mockResolvedValueOnce(user());
    mockResolveDidDocument.mockResolvedValueOnce({ id: 'did:plc:alice' });
    mockHandleFromDidDocument.mockReturnValueOnce('alice.new');

    const resolved = await resolveHostByIdentifier('did:plc:alice');

    expect(resolved?.user.handle).toBe('alice.new');
    expect(resolved?.redirectHandle).toBeNull();
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { did: 'did:plc:alice' },
      data: { handle: 'alice.new' },
    });
    expect(mockResolveHandleToDid).not.toHaveBeenCalled();
  });

  it('404s (returns null) for a DID with no User row', async () => {
    mockUserFindUnique.mockResolvedValueOnce(null);
    mockResolveDidDocument.mockResolvedValueOnce({ id: 'did:plc:nobody' });
    mockHandleFromDidDocument.mockReturnValueOnce('nobody.bsky.social');

    expect(await resolveHostByIdentifier('did:plc:nobody')).toBeNull();
  });

  it('404s for the reserved system host DID', async () => {
    expect(await resolveHostByIdentifier('did:rabble:system')).toBeNull();
    expect(mockUserFindUnique).not.toHaveBeenCalled();
  });

  it('resolves a handle that still matches the DID document, no redirect', async () => {
    mockResolveHandleToDid.mockResolvedValueOnce('did:plc:alice');
    mockUserFindUnique.mockResolvedValueOnce(user());
    mockResolveDidDocument.mockResolvedValueOnce({ id: 'did:plc:alice' });
    mockHandleFromDidDocument.mockReturnValueOnce('alice.bsky.social');

    const resolved = await resolveHostByIdentifier('alice.bsky.social');

    expect(resolved?.user.did).toBe('did:plc:alice');
    expect(resolved?.redirectHandle).toBeNull();
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it('redirects to the current handle when the DID document disagrees with the cache', async () => {
    mockResolveHandleToDid.mockResolvedValueOnce('did:plc:alice');
    mockUserFindUnique.mockResolvedValueOnce(user({ handle: 'alice.old' }));
    mockResolveDidDocument.mockResolvedValueOnce({ id: 'did:plc:alice' });
    mockHandleFromDidDocument.mockReturnValueOnce('alice.new');

    const resolved = await resolveHostByIdentifier('alice.old');

    expect(resolved?.redirectHandle).toBe('alice.new');
    expect(resolved?.user.handle).toBe('alice.new');
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { did: 'did:plc:alice' },
      data: { handle: 'alice.new' },
    });
  });

  it('falls back to the cache and redirects when a released handle no longer resolves live', async () => {
    mockResolveHandleToDid.mockRejectedValueOnce(new Error('404'));
    mockUserFindFirst.mockResolvedValueOnce(user({ handle: 'alice.old' }));
    mockResolveDidDocument.mockResolvedValueOnce({ id: 'did:plc:alice' });
    mockHandleFromDidDocument.mockReturnValueOnce('alice.new');

    const resolved = await resolveHostByIdentifier('alice.old');

    expect(resolved?.redirectHandle).toBe('alice.new');
    expect(mockUserFindFirst).toHaveBeenCalledWith({ where: { handle: 'alice.old' } });
  });

  it('is not found when a stale handle has no cached owner at all', async () => {
    mockResolveHandleToDid.mockRejectedValueOnce(new Error('404'));
    mockUserFindFirst.mockResolvedValueOnce(null);

    expect(await resolveHostByIdentifier('nobody.bsky.social')).toBeNull();
  });

  it('does not redirect on an unconfirmable stale handle (DID document unreachable)', async () => {
    mockResolveHandleToDid.mockRejectedValueOnce(new Error('404'));
    mockUserFindFirst.mockResolvedValueOnce(user({ handle: 'alice.old' }));
    mockResolveDidDocument.mockRejectedValueOnce(new Error('network down'));

    expect(await resolveHostByIdentifier('alice.old')).toBeNull();
  });

  it('is not found when a live handle resolves to a DID nobody has signed into Rabble as', async () => {
    mockResolveHandleToDid.mockResolvedValueOnce('did:plc:stranger');
    mockUserFindUnique.mockResolvedValueOnce(null);

    expect(await resolveHostByIdentifier('stranger.bsky.social')).toBeNull();
  });
});
