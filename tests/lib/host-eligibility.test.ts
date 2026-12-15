// tests/lib/host-eligibility.test.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  findUnique: vi.fn(),
  upsert: vi.fn(),
  isAdmin: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child: vi.fn() },
}));

vi.mock('@/lib/db', () => ({ prisma: { profileCountCache: { findUnique: m.findUnique, upsert: m.upsert } } }));
vi.mock('@/lib/admin', () => ({ isAdmin: m.isAdmin }));
vi.mock('@/lib/logger', () => ({ logger: m.logger }));

import {
  canHost,
  checkHostEligibility,
  getProfileCounts,
  hostIneligibleMessage,
  MIN_FOLLOWERS,
  MIN_FOLLOWS,
  PROFILE_COUNTS_TTL_MS,
} from '@/lib/host-eligibility';

const NOW = new Date('2026-11-07T12:00:00Z');
const USER = { did: 'did:plc:me', handle: 'me.bsky.social' };

function profileResponse(followersCount: number, followsCount: number): Response {
  return new Response(JSON.stringify({ followersCount, followsCount }), { status: 200 });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.isAdmin.mockReturnValue(false);
  m.upsert.mockResolvedValue({});
});

describe('canHost', () => {
  it('requires both thresholds, at the boundary', () => {
    expect(canHost({ followersCount: 99, followsCount: 20 })).toBe(false);
    expect(canHost({ followersCount: 100, followsCount: 20 })).toBe(true);
    expect(canHost({ followersCount: 100, followsCount: 19 })).toBe(false);
    expect(canHost({ followersCount: 100, followsCount: 20 })).toBe(true);
  });
});

describe('hostIneligibleMessage', () => {
  it('names both thresholds and the caller\'s own counts', () => {
    expect(hostIneligibleMessage({ followers: 42, follows: 18 })).toBe(
      'Hosting needs 100 followers and 20 follows on Bluesky; you have 42 and 18.'
    );
  });

  it('never asserts counts it does not have when the lookup failed', () => {
    const message = hostIneligibleMessage({ followers: 0, follows: 0, unknown: true });
    expect(message).not.toMatch(/0/);
    expect(message).toMatch(/could.?n'?t check/i);
  });
});

describe('getProfileCounts', () => {
  it('serves a fresh cache without calling Bluesky', async () => {
    m.findUnique.mockResolvedValue({
      followersCount: 150,
      followsCount: 40,
      fetchedAt: new Date(NOW.getTime() - 1000),
    });
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    expect(await getProfileCounts('did:plc:me', NOW, fetchImpl)).toEqual({
      followersCount: 150,
      followsCount: 40,
      fetchedAt: new Date(NOW.getTime() - 1000),
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refreshes a stale cache and stores the result', async () => {
    m.findUnique.mockResolvedValue({
      followersCount: 1,
      followsCount: 1,
      fetchedAt: new Date(NOW.getTime() - PROFILE_COUNTS_TTL_MS - 1),
    });
    const fetchImpl = vi.fn(async () => profileResponse(150, 40)) as unknown as typeof fetch;
    expect(await getProfileCounts('did:plc:me', NOW, fetchImpl)).toEqual({
      followersCount: 150,
      followsCount: 40,
    });
    const url = new URL((fetchImpl as unknown as { mock: { calls: [string][] } }).mock.calls[0][0]);
    expect(url.origin).toBe('https://public.api.bsky.app');
    expect(url.searchParams.get('actor')).toBe('did:plc:me');
    expect(m.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { did: 'did:plc:me' },
        create: expect.objectContaining({ followersCount: 150, followsCount: 40 }),
      })
    );
  });

  it('falls back to the stale cache when Bluesky is down', async () => {
    m.findUnique.mockResolvedValue({
      followersCount: 150,
      followsCount: 40,
      fetchedAt: new Date(0),
    });
    const fetchImpl = vi.fn(async () => new Response('', { status: 503 })) as unknown as typeof fetch;
    expect(await getProfileCounts('did:plc:me', NOW, fetchImpl)).toEqual({
      followersCount: 150,
      followsCount: 40,
      fetchedAt: new Date(0),
    });
  });

  it('returns null when Bluesky is down and there is no cache', async () => {
    m.findUnique.mockResolvedValue(null);
    const fetchImpl = vi.fn(async () => new Response('', { status: 503 })) as unknown as typeof fetch;
    expect(await getProfileCounts('did:plc:me', NOW, fetchImpl)).toBeNull();
  });
});

describe('checkHostEligibility', () => {
  it('exempts an admin without a profile lookup', async () => {
    m.isAdmin.mockReturnValue(true);
    const result = await checkHostEligibility(USER, { failOpen: false });
    expect(result).toEqual({ eligible: true, followers: 0, follows: 0 });
    expect(m.findUnique).not.toHaveBeenCalled();
  });

  it('is eligible at exactly the thresholds', async () => {
    m.findUnique.mockResolvedValue({
      followersCount: MIN_FOLLOWERS,
      followsCount: MIN_FOLLOWS,
      fetchedAt: new Date(),
    });
    const result = await checkHostEligibility(USER, { failOpen: false });
    expect(result).toEqual({ eligible: true, followers: 100, follows: 20 });
  });

  it('is ineligible one short of either threshold', async () => {
    m.findUnique.mockResolvedValue({ followersCount: 99, followsCount: 20, fetchedAt: new Date() });
    expect((await checkHostEligibility(USER, { failOpen: false })).eligible).toBe(false);
    m.findUnique.mockResolvedValue({ followersCount: 100, followsCount: 19, fetchedAt: new Date() });
    expect((await checkHostEligibility(USER, { failOpen: false })).eligible).toBe(false);
  });

  it('fails closed on an unreachable lookup with no cache when asked to', async () => {
    m.findUnique.mockResolvedValue(null);
    global.fetch = vi.fn(async () => new Response('', { status: 503 })) as unknown as typeof fetch;
    const result = await checkHostEligibility(USER, { failOpen: false });
    expect(result.eligible).toBe(false);
    // Distinct from a real 0/0 profile: the counts below are not known, not zero.
    expect(result.unknown).toBe(true);
  });

  it('fails open on an unreachable lookup with no cache when asked to', async () => {
    m.findUnique.mockResolvedValue(null);
    global.fetch = vi.fn(async () => new Response('', { status: 503 })) as unknown as typeof fetch;
    const result = await checkHostEligibility(USER, { failOpen: true });
    expect(result.eligible).toBe(true);
    expect(result.unknown).toBe(true);
  });
});

describe('HOST_ELIGIBILITY_BYPASS_DIDS (issue #944)', () => {
  it('lets a listed DID host without the follower/follow minimums', async () => {
    const result = await checkHostEligibility(USER, { failOpen: false }, {
      HOST_ELIGIBILITY_BYPASS_DIDS: USER.did,
    });
    expect(result).toEqual({ eligible: true, followers: 0, follows: 0 });
    // Exempt before the profile lookup: no round-trip to Bluesky.
    expect(m.findUnique).not.toHaveBeenCalled();
  });

  it('still refuses a 0-follower account that is not on the list', async () => {
    m.findUnique.mockResolvedValue({ followersCount: 0, followsCount: 0, fetchedAt: new Date() });
    const result = await checkHostEligibility(USER, { failOpen: false }, {
      HOST_ELIGIBILITY_BYPASS_DIDS: 'did:plc:someone-else',
    });
    expect(result.eligible).toBe(false);
    // Today's refusal message, unchanged.
    expect(hostIneligibleMessage(result)).toBe(
      'Hosting needs 100 followers and 20 follows on Bluesky; you have 0 and 0.'
    );
  });

  it('bypasses nobody when the list is unset, empty, or malformed', async () => {
    m.findUnique.mockResolvedValue({ followersCount: 0, followsCount: 0, fetchedAt: new Date() });
    for (const value of [undefined, '', '   ', 'not-a-did']) {
      const result = await checkHostEligibility(USER, { failOpen: false }, {
        HOST_ELIGIBILITY_BYPASS_DIDS: value,
      });
      expect(result.eligible, `value=${JSON.stringify(value)}`).toBe(false);
    }
  });
});
