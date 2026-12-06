// tests/api/users.test.ts — GET /api/users

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const { mockGetCurrentUser, mockGetUsersByDid, mockPlanBadgesFor } = vi.hoisted(() => ({
  mockGetCurrentUser: vi.fn(),
  mockGetUsersByDid: vi.fn(),
  mockPlanBadgesFor: vi.fn(),
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: mockGetCurrentUser }));
vi.mock('@/lib/users', () => ({ getUsersByDid: mockGetUsersByDid }));
vi.mock('@/lib/plans', () => ({ planBadgesFor: mockPlanBadgesFor }));

import { GET } from '@/app/api/users/route';

const USER = { did: 'did:plc:a', handle: 'alice.test' };

function req(query: string): NextRequest {
  return new NextRequest(`http://localhost/api/users${query}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetCurrentUser.mockResolvedValue(USER);
  mockPlanBadgesFor.mockResolvedValue(new Map());
});

describe('GET /api/users', () => {
  it('requires a session', async () => {
    mockGetCurrentUser.mockResolvedValue(null);
    const res = await GET(req('?identities=did:plc:b'));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
  });

  it('returns an empty list with no identities', async () => {
    const res = await GET(req(''));
    expect(await res.json()).toEqual({ users: [] });
    expect(mockGetUsersByDid).not.toHaveBeenCalled();
  });

  it('rejects more than 100 identities', async () => {
    const many = Array.from({ length: 101 }, (_, i) => `did:plc:${i}`).join(',');
    const res = await GET(req(`?identities=${many}`));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'validation_error',
      message: 'At most 100 identities per request.',
    });
  });

  it('resolves identities to public summaries', async () => {
    mockGetUsersByDid.mockResolvedValue([
      { did: 'did:plc:b', handle: 'bob.test', displayName: 'Bob', avatarUrl: null },
    ]);
    const res = await GET(req('?identities=did:plc:b'));
    expect(await res.json()).toEqual({
      users: [
        { did: 'did:plc:b', handle: 'bob.test', displayName: 'Bob', avatarUrl: null, planBadge: null },
      ],
    });
  });

  // Issue #585: this route is where the stage, the audience, the raised
  // hands and the invite rows all get their avatar rings.
  describe('planBadge', () => {
    const roster = [
      { did: 'did:plc:pirate', handle: 'pirate.test', displayName: null, avatarUrl: null },
      { did: 'did:plc:dj', handle: 'dj.test', displayName: null, avatarUrl: null },
      { did: 'did:plc:producer', handle: 'producer.test', displayName: null, avatarUrl: null },
    ];

    it('carries each person\'s badge, and null for Pirate', async () => {
      mockGetUsersByDid.mockResolvedValue(roster);
      mockPlanBadgesFor.mockResolvedValue(
        new Map([
          ['did:plc:dj', 'dj'],
          ['did:plc:producer', 'producer'],
        ])
      );
      const res = await GET(req('?identities=did:plc:pirate,did:plc:dj,did:plc:producer'));
      const body = (await res.json()) as { users: Array<Record<string, unknown>> };
      expect(body.users.map((u) => u.planBadge)).toEqual([null, 'dj', 'producer']);
    });

    it('carries the badge and nothing else from the plan', async () => {
      mockGetUsersByDid.mockResolvedValue([roster[2]]);
      mockPlanBadgesFor.mockResolvedValue(new Map([['did:plc:producer', 'producer']]));
      const res = await GET(req('?identities=did:plc:producer'));
      const body = (await res.json()) as { users: Array<Record<string, unknown>> };
      // The exact key set: no tier id, source, gift, subscription, limits
      // or isAdmin may ride along behind the badge.
      expect(Object.keys(body.users[0]).sort()).toEqual([
        'avatarUrl',
        'did',
        'displayName',
        'handle',
        'planBadge',
      ]);
    });

    it('resolves the whole roster in one call, never once per did', async () => {
      const dids = Array.from({ length: 40 }, (_, i) => `did:plc:${i}`);
      mockGetUsersByDid.mockResolvedValue(
        dids.map((did) => ({ did, handle: `${did}.test`, displayName: null, avatarUrl: null }))
      );
      await GET(req(`?identities=${dids.join(',')}`));
      expect(mockPlanBadgesFor).toHaveBeenCalledTimes(1);
      expect(mockPlanBadgesFor).toHaveBeenCalledWith(dids);
    });

    it('still returns the roster when the badge lookup fails', async () => {
      mockGetUsersByDid.mockResolvedValue([roster[1]]);
      mockPlanBadgesFor.mockRejectedValue(new Error('d1 is down'));
      const res = await GET(req('?identities=did:plc:dj'));
      expect(res.status).toBe(200);
      const body = (await res.json()) as { users: Array<Record<string, unknown>> };
      expect(body.users[0].handle).toBe('dj.test');
      expect(body.users[0].planBadge).toBeNull();
    });
  });

  it('returns a fixed message on failure, never the upstream error', async () => {
    mockGetUsersByDid.mockRejectedValue(new Error('prisma: connection refused at 10.0.0.1:5432'));
    const res = await GET(req('?identities=did:plc:b'));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'lookup_failed',
      message: 'Failed to resolve users.',
    });
  });
});
