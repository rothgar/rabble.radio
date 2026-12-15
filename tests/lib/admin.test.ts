// tests/lib/admin.test.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { REPORT_REASON_MAX } from '@/lib/reports';

const {
  mockCount,
  mockFindMany,
  mockFindUnique,
  mockUpdate,
  mockParticipationFindMany,
  mockSpaceFindMany,
  mockRemoveParticipant,
  mockRecordLeave,
  mockEndLiveShow,
  mockQueryRaw,
  mockModerationActionCreate,
  mockModerationActionFindMany,
} = vi.hoisted(() => ({
  mockCount: vi.fn(),
  mockFindMany: vi.fn(),
  mockFindUnique: vi.fn(),
  mockUpdate: vi.fn(),
  mockParticipationFindMany: vi.fn(),
  mockSpaceFindMany: vi.fn(),
  mockRemoveParticipant: vi.fn(),
  mockRecordLeave: vi.fn(),
  mockEndLiveShow: vi.fn(),
  mockQueryRaw: vi.fn(),
  mockModerationActionCreate: vi.fn(),
  mockModerationActionFindMany: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    user: { count: mockCount, findMany: mockFindMany, findUnique: mockFindUnique, update: mockUpdate },
    space: { count: mockCount, findMany: mockSpaceFindMany },
    showSession: { count: mockCount },
    showParticipation: { findMany: mockParticipationFindMany },
    moderationAction: { create: mockModerationActionCreate, findMany: mockModerationActionFindMany },
    $queryRaw: mockQueryRaw,
  },
  toSqliteIso: (d: Date) => d.toISOString().replace('Z', '+00:00'),
}));

vi.mock('@/lib/livekit', () => ({
  removeParticipant: mockRemoveParticipant,
  roomNameForSpace: (id: string) => `space-${id}`,
  ROOM_MAX_PARTICIPANTS: 1000,
}));

vi.mock('@/lib/metrics', () => ({ recordLeave: mockRecordLeave }));
vi.mock('@/lib/live', () => ({ endLiveShow: mockEndLiveShow }));

import {
  AdminActionError,
  adminDids,
  banUser,
  clearGiftPlan,
  getHostingLeaderboard,
  getListeningLeaderboard,
  getLocaleStats,
  clearShowLimits,
  getPlatformActivity,
  getPlatformOverview,
  getPlatformStatsTotals,
  getUserStatsForAdmin,
  isAdmin,
  kickFromPlatform,
  listModerationActions,
  listUsersForAdmin,
  setGiftPlan,
  setShowLimits,
  unbanUser,
} from '@/lib/admin';

const ACTOR = { did: 'did:plc:mod', handle: 'mod.test' };

function userRow(overrides: Record<string, unknown> = {}) {
  return {
    did: 'did:plc:a',
    handle: 'alice.test',
    displayName: null,
    createdAt: new Date('2026-11-01T00:00:00Z'),
    bannedAt: null,
    banReason: null,
    maxListeners: null,
    maxShowMinutes: null,
    limitsUntil: null,
    giftPlan: null,
    giftPlanUntil: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockSpaceFindMany.mockResolvedValue([]);
  mockModerationActionCreate.mockResolvedValue({});
});

describe('isAdmin', () => {
  it('matches DIDs from ADMIN_DIDS case-insensitively, never handles', () => {
    const env = { ADMIN_DIDS: 'DID:plc:Admin, @Justin.Test' };
    expect(isAdmin({ did: 'did:plc:admin', handle: 'x' }, env)).toBe(true);
    // Handles are reassignable on Bluesky, so a listed handle grants nothing.
    expect(isAdmin({ did: 'did:plc:other', handle: 'justin.test' }, env)).toBe(false);
    expect(isAdmin({ did: 'did:plc:other', handle: 'bob' }, env)).toBe(false);
    expect(isAdmin(null, env)).toBe(false);
    expect(isAdmin({ did: 'did:plc:admin', handle: 'x' }, {})).toBe(false);
  });

  it('adminDids trims and lowercases entries and drops anything that is not a DID', () => {
    expect(adminDids({ ADMIN_DIDS: ' DID:PLC:A , @Bob ' })).toEqual(new Set(['did:plc:a']));
  });

  it('is not granted by the host-eligibility bypass list (issue #944)', () => {
    // A DID on HOST_ELIGIBILITY_BYPASS_DIDS may host, but that must not make
    // it an admin: isAdmin reads only ADMIN_DIDS.
    const env = { ADMIN_DIDS: '', HOST_ELIGIBILITY_BYPASS_DIDS: 'did:plc:reviewer' };
    expect(isAdmin({ did: 'did:plc:reviewer', handle: 'reviewer.bsky.social' }, env)).toBe(false);
  });
});

describe('getPlatformOverview', () => {
  it('counts users, bans, shows, live-now and sessions, and reports the build id', async () => {
    mockCount.mockResolvedValue(3);
    const prev = process.env.NEXT_PUBLIC_BUILD_ID;
    process.env.NEXT_PUBLIC_BUILD_ID = 'abc1234';
    const out = await getPlatformOverview();
    process.env.NEXT_PUBLIC_BUILD_ID = prev;
    expect(out).toEqual({
      totalUsers: 3,
      bannedUsers: 3,
      totalShows: 3,
      liveNow: 3,
      totalSessions: 3,
      buildId: 'abc1234',
    });
  });
});

describe('listUsersForAdmin', () => {
  it('returns newest first and clamps the limit', async () => {
    mockFindMany.mockResolvedValue([userRow()]);
    const out = await listUsersForAdmin(10000);
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: undefined, orderBy: { createdAt: 'desc' }, take: 500 })
    );
    expect(out).toHaveLength(1);
  });

  it('with a query, searches every account by handle or DID instead of the default list (issue #556)', async () => {
    mockFindMany.mockResolvedValue([userRow({ handle: 'oldtimer.test' })]);
    const out = await listUsersForAdmin(100, 'oldtimer');
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { OR: [{ handle: { contains: 'oldtimer' } }, { did: { contains: 'oldtimer' } }] },
      })
    );
    expect(out).toHaveLength(1);
  });

  it('trims the query and strips a leading @ so a pasted handle still matches', async () => {
    mockFindMany.mockResolvedValue([]);
    await listUsersForAdmin(100, '  @oldtimer  ');
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { OR: [{ handle: { contains: 'oldtimer' } }, { did: { contains: 'oldtimer' } }] },
      })
    );
  });

  it('treats a blank or whitespace-only query the same as no query', async () => {
    mockFindMany.mockResolvedValue([]);
    await listUsersForAdmin(100, '   ');
    expect(mockFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: undefined }));
  });

  it('never passes a query longer than D1\'s LIKE limit to the database (issue #596)', async () => {
    mockFindMany.mockResolvedValue([]);
    await listUsersForAdmin(100, 'a'.repeat(200));
    for (const [args] of mockFindMany.mock.calls) {
      expect(args.where.OR[0].handle.contains.length).toBeLessThanOrEqual(48);
    }
  });

  it('caps a multibyte query by UTF-8 bytes, not characters, and keeps it valid UTF-8 (issue #596 review)', async () => {
    mockFindMany.mockResolvedValue([]);
    await listUsersForAdmin(100, '\u{1F600}'.repeat(60)); // 4 bytes each: 240 bytes
    const [args] = mockFindMany.mock.calls[0];
    const needle: string = args.where.OR[0].handle.contains;
    expect(new TextEncoder().encode(needle).length).toBeLessThanOrEqual(48);
    expect(needle).toBe('\u{1F600}'.repeat(Math.floor(48 / 4)));
  });

  it('does not pass raw LIKE wildcards through to the database (issue #596)', async () => {
    mockFindMany.mockResolvedValue([]);
    await listUsersForAdmin(100, '%');
    for (const [args] of mockFindMany.mock.calls) {
      const needle = args.where.OR[0].handle.contains;
      expect(needle).not.toBe('%');
      expect(needle).not.toBe('_');
    }
  });

  it('matches a mixed query with the wildcards stripped rather than erroring', async () => {
    mockFindMany.mockResolvedValue([]);
    await listUsersForAdmin(100, 'old%timer_');
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { OR: [{ handle: { contains: 'oldtimer' } }, { did: { contains: 'oldtimer' } }] },
      })
    );
  });

  it('returns no results for a query made only of wildcards, without querying the database', async () => {
    const out = await listUsersForAdmin(100, '%');
    expect(mockFindMany).not.toHaveBeenCalled();
    expect(out).toEqual([]);
  });

  it('never passes a NUL byte to the database, where LIKE would stop matching at it (issue #599)', async () => {
    mockFindMany.mockResolvedValue([]);
    await listUsersForAdmin(100, '\0zzzz');
    for (const [args] of mockFindMany.mock.calls) {
      const needle: string = args.where.OR[0].handle.contains;
      expect(needle).not.toContain('\0');
    }
  });

  it('returns no results for a needle made only of stripped characters, without querying', async () => {
    const out = await listUsersForAdmin(100, '\0\0');
    expect(mockFindMany).not.toHaveBeenCalled();
    expect(out).toEqual([]);
  });
});

describe('banUser', () => {
  it('sets bannedAt/banReason and kicks the user from any active rooms', async () => {
    mockFindUnique.mockResolvedValueOnce({ did: 'did:plc:a', handle: 'alice.test' });
    mockUpdate.mockResolvedValueOnce(userRow({ bannedAt: new Date('2026-11-19T00:00:00Z'), banReason: 'spam' }));
    mockParticipationFindMany.mockResolvedValueOnce([{ spaceId: 'sp1' }]);
    mockRemoveParticipant.mockResolvedValueOnce(true);

    const out = await banUser('did:plc:a', ' spam ', ACTOR);

    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { did: 'did:plc:a' },
        data: expect.objectContaining({ banReason: 'spam' }),
      })
    );
    expect(mockRemoveParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:a');
    expect(mockRecordLeave).toHaveBeenCalledWith({ spaceId: 'sp1', identity: 'did:plc:a' });
    expect(out.banReason).toBe('spam');
  });

  it('records one ban row before applying the ban, not also the kick it performs internally (issue #459)', async () => {
    mockFindUnique.mockResolvedValueOnce({ did: 'did:plc:a', handle: 'alice.test' });
    mockUpdate.mockResolvedValueOnce(userRow());
    mockParticipationFindMany.mockResolvedValueOnce([{ spaceId: 'sp1' }]);
    mockRemoveParticipant.mockResolvedValueOnce(true);

    await banUser('did:plc:a', ' spam ', ACTOR);

    expect(mockModerationActionCreate).toHaveBeenCalledTimes(1);
    expect(mockModerationActionCreate).toHaveBeenCalledWith({
      data: {
        actorDid: ACTOR.did,
        actorHandle: ACTOR.handle,
        action: 'ban',
        targetDid: 'did:plc:a',
        targetHandle: 'alice.test',
        reason: 'spam',
      },
    });
    // Written before the update that applies the ban (D1 has no real
    // transactions): an audit row for an action that then fails is safer
    // than a successful action nothing recorded.
    const createOrder = mockModerationActionCreate.mock.invocationCallOrder[0];
    const updateOrder = mockUpdate.mock.invocationCallOrder[0];
    expect(createOrder).toBeLessThan(updateOrder);
  });

  it('rejects an empty did', async () => {
    await expect(banUser('', null, ACTOR)).rejects.toBeInstanceOf(AdminActionError);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockModerationActionCreate).not.toHaveBeenCalled();
  });

  it('throws user_not_found for an unknown did, recording nothing', async () => {
    mockFindUnique.mockResolvedValueOnce(null);
    await expect(banUser('did:plc:ghost', null, ACTOR)).rejects.toThrow('user_not_found');
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockModerationActionCreate).not.toHaveBeenCalled();
  });

  it('never stores a ban reason longer than REPORT_REASON_MAX (issue #591)', async () => {
    const overlong = 'x'.repeat(REPORT_REASON_MAX + 1000);
    mockFindUnique.mockResolvedValueOnce({ did: 'did:plc:a', handle: 'alice.test' });
    mockUpdate.mockResolvedValueOnce(userRow());
    mockParticipationFindMany.mockResolvedValueOnce([]);
    await banUser('did:plc:a', overlong, ACTOR).catch(() => {});
    const stored = [
      ...mockModerationActionCreate.mock.calls.map((c) => c[0]?.data?.reason),
      ...mockUpdate.mock.calls.map((c) => c[0]?.data?.banReason),
    ].filter((r): r is string => typeof r === 'string');
    expect(stored.length).toBeGreaterThan(0);
    for (const reason of stored) {
      expect(reason.length).toBeLessThanOrEqual(REPORT_REASON_MAX);
    }
  });

  it('writes no further row, and does not touch bannedAt/banReason, when the user is already banned (issue #653)', async () => {
    const bannedAt = new Date('2026-12-01T00:00:00Z');
    mockFindUnique
      .mockResolvedValueOnce({ did: 'did:plc:a', handle: 'alice.test', bannedAt: null })
      .mockResolvedValueOnce({ did: 'did:plc:a', handle: 'alice.test', bannedAt })
      .mockResolvedValueOnce(userRow({ bannedAt, banReason: 'spam' }));
    mockUpdate.mockResolvedValueOnce(userRow({ bannedAt, banReason: 'spam' }));
    mockParticipationFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

    await banUser('did:plc:a', 'spam', ACTOR);
    expect(mockModerationActionCreate).toHaveBeenCalledTimes(1);

    const out = await banUser('did:plc:a', 'spam', ACTOR);
    expect(mockModerationActionCreate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(out.banReason).toBe('spam');
  });

  it('leaves banReason and the moderation log in agreement when a re-ban gives a different reason (issue #653 security audit)', async () => {
    const bannedAt = new Date('2026-12-01T00:00:00Z');
    mockFindUnique
      .mockResolvedValueOnce({ did: 'did:plc:a', handle: 'alice.test', bannedAt: null })
      .mockResolvedValueOnce({ did: 'did:plc:a', handle: 'alice.test', bannedAt })
      .mockResolvedValueOnce(userRow({ bannedAt, banReason: 'spam' }));
    mockUpdate.mockResolvedValueOnce(userRow({ bannedAt, banReason: 'spam' }));
    mockParticipationFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

    await banUser('did:plc:a', 'spam', ACTOR);
    const out = await banUser('did:plc:a', 'impersonation', ACTOR);

    // The re-ban's different reason is dropped, not silently applied: the
    // user row still carries the reason the one audit row recorded.
    expect(out.banReason).toBe('spam');
    expect(mockModerationActionCreate).toHaveBeenCalledTimes(1);
    expect(mockModerationActionCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ reason: 'spam' }) })
    );
  });
});

describe('unbanUser', () => {
  it('writes no row, and runs no update, when the user is not banned (issue #653, issue #659)', async () => {
    mockFindUnique
      .mockResolvedValueOnce({ did: 'did:plc:a', handle: 'alice.test', bannedAt: null })
      .mockResolvedValueOnce(userRow());
    const out = await unbanUser('did:plc:a', ACTOR);
    expect(mockModerationActionCreate).not.toHaveBeenCalled();
    // Not just unlogged: no update at all, so a ban that lands between the
    // read and here can't be silently cleared with nothing to show for it.
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(out).toEqual(userRow());
  });

  it('clears bannedAt and banReason', async () => {
    mockFindUnique.mockResolvedValueOnce({
      did: 'did:plc:a',
      handle: 'alice.test',
      bannedAt: new Date('2026-11-19T00:00:00Z'),
    });
    mockUpdate.mockResolvedValueOnce(userRow());
    await unbanUser('did:plc:a', ACTOR);
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { did: 'did:plc:a' },
        data: { bannedAt: null, banReason: null },
      })
    );
    expect(mockModerationActionCreate).toHaveBeenCalledWith({
      data: {
        actorDid: ACTOR.did,
        actorHandle: ACTOR.handle,
        action: 'unban',
        targetDid: 'did:plc:a',
        targetHandle: 'alice.test',
        reason: null,
      },
    });
  });

  it('throws user_not_found for an unknown did', async () => {
    mockFindUnique.mockResolvedValueOnce(null);
    await expect(unbanUser('did:plc:ghost', ACTOR)).rejects.toThrow('user_not_found');
    expect(mockModerationActionCreate).not.toHaveBeenCalled();
  });
});

describe('setShowLimits', () => {
  it('gifts a listener cap and a show length, with an expiry', async () => {
    mockFindUnique.mockResolvedValueOnce({ did: 'did:plc:a' });
    const until = new Date('2026-12-11T00:00:00Z');
    mockUpdate.mockResolvedValueOnce(userRow({ maxListeners: 1000, maxShowMinutes: 180, limitsUntil: until }));
    const out = await setShowLimits('did:plc:a', { maxListeners: 1000, maxShowMinutes: 180, limitsUntil: until });
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { did: 'did:plc:a' },
      data: { maxListeners: 1000, maxShowMinutes: 180, limitsUntil: until },
      select: expect.any(Object),
    });
    expect(out.maxListeners).toBe(1000);
  });

  it('treats an omitted field as "use the default", never a crash', async () => {
    mockFindUnique.mockResolvedValueOnce({ did: 'did:plc:a' });
    mockUpdate.mockResolvedValueOnce(userRow({ maxListeners: 1000 }));
    await setShowLimits('did:plc:a', { maxListeners: 1000 });
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { maxListeners: 1000, maxShowMinutes: null, limitsUntil: null } })
    );
  });

  it('rejects a non-integer or non-positive maxListeners', async () => {
    await expect(setShowLimits('did:plc:a', { maxListeners: 0 })).rejects.toBeInstanceOf(AdminActionError);
    await expect(setShowLimits('did:plc:a', { maxListeners: 1.5 })).rejects.toBeInstanceOf(AdminActionError);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('rejects a maxListeners above the room cap', async () => {
    await expect(setShowLimits('did:plc:a', { maxListeners: 1001 })).rejects.toBeInstanceOf(AdminActionError);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('rejects an empty did', async () => {
    await expect(setShowLimits('', {})).rejects.toBeInstanceOf(AdminActionError);
    expect(mockFindUnique).not.toHaveBeenCalled();
  });

  it('throws user_not_found for an unknown did', async () => {
    mockFindUnique.mockResolvedValueOnce(null);
    await expect(setShowLimits('did:plc:ghost', { maxListeners: 500 })).rejects.toThrow('user_not_found');
  });
});

describe('clearShowLimits', () => {
  it('resets every field to the default', async () => {
    mockFindUnique.mockResolvedValueOnce({ did: 'did:plc:a' });
    mockUpdate.mockResolvedValueOnce(userRow());
    await clearShowLimits('did:plc:a');
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { maxListeners: null, maxShowMinutes: null, limitsUntil: null } })
    );
  });
});

describe('setGiftPlan (issue #478)', () => {
  it('gifts Plus or Pro, with an expiry', async () => {
    mockFindUnique.mockResolvedValueOnce({ did: 'did:plc:a' });
    const until = new Date('2026-12-11T00:00:00Z');
    mockUpdate.mockResolvedValueOnce(userRow({ giftPlan: 'pro', giftPlanUntil: until }));
    const out = await setGiftPlan('did:plc:a', { plan: 'pro', giftPlanUntil: until });
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { did: 'did:plc:a' },
      data: { giftPlan: 'pro', giftPlanUntil: until },
      select: expect.any(Object),
    });
    expect(out.giftPlan).toBe('pro');
  });

  it('treats an omitted expiry as never-expiring', async () => {
    mockFindUnique.mockResolvedValueOnce({ did: 'did:plc:a' });
    mockUpdate.mockResolvedValueOnce(userRow({ giftPlan: 'plus' }));
    await setGiftPlan('did:plc:a', { plan: 'plus' });
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { giftPlan: 'plus', giftPlanUntil: null } })
    );
  });

  it('rejects a plan outside Plus/Pro', async () => {
    await expect(setGiftPlan('did:plc:a', { plan: 'free' as never })).rejects.toBeInstanceOf(AdminActionError);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('rejects an empty did', async () => {
    await expect(setGiftPlan('', { plan: 'plus' })).rejects.toBeInstanceOf(AdminActionError);
    expect(mockFindUnique).not.toHaveBeenCalled();
  });

  it('throws user_not_found for an unknown did', async () => {
    mockFindUnique.mockResolvedValueOnce(null);
    await expect(setGiftPlan('did:plc:ghost', { plan: 'plus' })).rejects.toThrow('user_not_found');
  });
});

describe('clearGiftPlan', () => {
  it('clears the gifted plan', async () => {
    mockFindUnique.mockResolvedValueOnce({ did: 'did:plc:a' });
    mockUpdate.mockResolvedValueOnce(userRow());
    await clearGiftPlan('did:plc:a');
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { giftPlan: null, giftPlanUntil: null } })
    );
  });

  it('throws user_not_found for an unknown did', async () => {
    mockFindUnique.mockResolvedValueOnce(null);
    await expect(clearGiftPlan('did:plc:ghost')).rejects.toThrow('user_not_found');
  });
});

describe('kickFromPlatform', () => {
  it('removes the identity from every room it currently holds presence in', async () => {
    mockParticipationFindMany
      .mockResolvedValueOnce([{ id: 'p0' }]) // existence check
      .mockResolvedValueOnce([{ spaceId: 'sp1' }, { spaceId: 'sp2' }]);
    mockRemoveParticipant.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const kicked = await kickFromPlatform('did:plc:a', ACTOR);
    expect(kicked).toBe(1);
    expect(mockRemoveParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:a');
    expect(mockRemoveParticipant).toHaveBeenCalledWith('space-sp2', 'did:plc:a');
    expect(mockRecordLeave).toHaveBeenCalledTimes(2);
  });

  it('records a kick row, naming the actor and target', async () => {
    mockFindUnique.mockResolvedValueOnce({ handle: 'alice.test' });
    mockParticipationFindMany.mockResolvedValueOnce([{ spaceId: 'sp1' }]);
    await kickFromPlatform('did:plc:a', ACTOR);
    expect(mockModerationActionCreate).toHaveBeenCalledWith({
      data: {
        actorDid: ACTOR.did,
        actorHandle: ACTOR.handle,
        action: 'kick',
        targetDid: 'did:plc:a',
        targetHandle: 'alice.test',
        reason: null,
      },
    });
  });

  it('is a no-op when the user holds no active presence', async () => {
    mockParticipationFindMany.mockResolvedValueOnce([{ id: 'p0' }]).mockResolvedValueOnce([]);
    expect(await kickFromPlatform('did:plc:a', ACTOR)).toBe(0);
    expect(mockRemoveParticipant).not.toHaveBeenCalled();
    expect(mockModerationActionCreate).not.toHaveBeenCalled();
  });

  it('writes no moderation row when a repeated kick disconnects nothing (issue #645)', async () => {
    mockFindUnique
      .mockResolvedValueOnce({ handle: 'alice.test' })
      .mockResolvedValueOnce({ handle: 'alice.test' });
    mockParticipationFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    await kickFromPlatform('did:plc:a', ACTOR);
    const rowsAfterFirstKick = mockModerationActionCreate.mock.calls.length;
    await kickFromPlatform('did:plc:a', ACTOR);
    expect(mockModerationActionCreate).toHaveBeenCalledTimes(rowsAfterFirstKick);
    expect(rowsAfterFirstKick).toBe(0);
  });

  it('ends any show the identity currently hosts live', async () => {
    mockParticipationFindMany.mockResolvedValueOnce([{ id: 'p0' }]).mockResolvedValueOnce([]);
    mockSpaceFindMany.mockResolvedValueOnce([{ id: 'sp1' }, { id: 'sp2' }]);
    mockEndLiveShow.mockResolvedValue({ space: {}, atproto: { ok: true } });
    await kickFromPlatform('did:plc:host', ACTOR);
    expect(mockSpaceFindMany).toHaveBeenCalledWith({
      where: { hostId: 'did:plc:host', isLive: true },
      select: { id: true },
    });
    expect(mockEndLiveShow).toHaveBeenCalledWith('sp1', { did: 'did:plc:host' });
    expect(mockEndLiveShow).toHaveBeenCalledWith('sp2', { did: 'did:plc:host' });
  });

  it('does not let one hosted show failing to end stop the others', async () => {
    mockParticipationFindMany.mockResolvedValueOnce([{ id: 'p0' }]).mockResolvedValueOnce([]);
    mockSpaceFindMany.mockResolvedValueOnce([{ id: 'sp1' }, { id: 'sp2' }]);
    mockEndLiveShow.mockRejectedValueOnce(new Error('egress down')).mockResolvedValueOnce({
      space: {},
      atproto: { ok: true },
    });
    await expect(kickFromPlatform('did:plc:host', ACTOR)).resolves.toBeDefined();
    expect(mockEndLiveShow).toHaveBeenCalledTimes(2);
  });

  it('rejects and records no row for a target that is neither a user nor a present identity (issue #591)', async () => {
    mockFindUnique.mockResolvedValueOnce(null);
    mockParticipationFindMany.mockResolvedValueOnce([]);
    await expect(kickFromPlatform('not-a-did <b>x</b>', ACTOR)).rejects.toThrow('user_not_found');
    expect(mockModerationActionCreate).not.toHaveBeenCalled();
    expect(mockRemoveParticipant).not.toHaveBeenCalled();
  });
});

describe('listModerationActions', () => {
  it('returns newest first and clamps the limit', async () => {
    mockModerationActionFindMany.mockResolvedValueOnce([]);
    await listModerationActions(10000);
    expect(mockModerationActionFindMany).toHaveBeenCalledWith({
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
  });

  it('narrows to one action when asked (issue #645)', async () => {
    mockModerationActionFindMany.mockResolvedValueOnce([]);
    await listModerationActions(100, 'ban');
    expect(mockModerationActionFindMany).toHaveBeenCalledWith({
      where: { action: 'ban' },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  });
});

describe('moderator predicates (issue #459)', () => {
  it('isModerator matches DIDs from MODERATOR_DIDS, never handles', async () => {
    const { isModerator } = await import('@/lib/admin');
    const env = { MODERATOR_DIDS: 'DID:plc:Mod, @justin.test' };
    expect(isModerator({ did: 'did:plc:mod', handle: 'x' }, env)).toBe(true);
    expect(isModerator({ did: 'did:plc:other', handle: 'justin.test' }, env)).toBe(false);
    expect(isModerator(null, env)).toBe(false);
  });

  it('canModerate is true for an admin or a moderator, false for neither', async () => {
    const { canModerate } = await import('@/lib/admin');
    const env = { ADMIN_DIDS: 'did:plc:admin', MODERATOR_DIDS: 'did:plc:mod' };
    expect(canModerate({ did: 'did:plc:admin', handle: 'x' }, env)).toBe(true);
    expect(canModerate({ did: 'did:plc:mod', handle: 'x' }, env)).toBe(true);
    expect(canModerate({ did: 'did:plc:other', handle: 'x' }, env)).toBe(false);
  });

  it('isProtectedTarget matches a DID in either allowlist', async () => {
    const { isProtectedTarget } = await import('@/lib/admin');
    const env = { ADMIN_DIDS: 'did:plc:admin', MODERATOR_DIDS: 'did:plc:mod' };
    expect(isProtectedTarget('did:plc:admin', env)).toBe(true);
    expect(isProtectedTarget('did:plc:mod', env)).toBe(true);
    expect(isProtectedTarget('did:plc:listener', env)).toBe(false);
  });
});

describe('getPlatformActivity', () => {
  const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
  const now = new Date('2026-11-27T12:00:00.000Z');
  const toSqliteIso = (d: Date) => d.toISOString().replace('Z', '+00:00');
  const nowIso = toSqliteIso(now);
  const last7Iso = toSqliteIso(new Date(now.getTime() - WEEK_MS));
  const prev7Iso = toSqliteIso(new Date(now.getTime() - 2 * WEEK_MS));
  const seriesStartIso = toSqliteIso(new Date(now.getTime() - 12 * WEEK_MS));

  function valuesOf(call: unknown[]): unknown[] {
    return call.slice(1);
  }
  function sqlOf(call: unknown[]): string {
    return (call[0] as string[]).join('');
  }

  function queueHappyPath(): void {
    mockQueryRaw
      .mockResolvedValueOnce([{ current: 5, previous: 3 }]) // User sign-ups
      .mockResolvedValueOnce([
        { showsCurrent: 4, showsPrevious: 2, secondsCurrent: 7200, secondsPrevious: 3600, peakCurrent: 10, peakPrevious: 6 },
      ]) // ShowSession
      .mockResolvedValueOnce([{ joinsCurrent: 20, joinsPrevious: 15, distinctCurrent: 8, distinctPrevious: 5 }]) // ShowParticipation
      .mockResolvedValueOnce([{ current: 30, previous: 25 }]) // ShowReaction
      .mockResolvedValueOnce([{ current: 9, previous: 4 }]) // ShowLike
      .mockResolvedValueOnce([
        { week: 0, count: 5 },
        { week: 5, count: 2 },
      ]) // sign-up weeks
      .mockResolvedValueOnce([
        { week: 0, count: 4 },
        { week: 11, count: 1 },
      ]) // show weeks
      .mockResolvedValueOnce([{ week: 0, count: 20 }]); // listener-join weeks
  }

  it('reports each window and rolls durationSeconds up into hours', async () => {
    queueHappyPath();
    const out = await getPlatformActivity(now);
    expect(out.signUps).toEqual({ current: 5, previous: 3 });
    expect(out.showsHosted).toEqual({ current: 4, previous: 2 });
    expect(out.hoursHosted).toEqual({ current: 2, previous: 1 });
    expect(out.listenerJoins).toEqual({ current: 20, previous: 15 });
    expect(out.distinctListeners).toEqual({ current: 8, previous: 5 });
    expect(out.peakConcurrentListeners).toEqual({ current: 10, previous: 6 });
    expect(out.reactions).toEqual({ current: 30, previous: 25 });
    expect(out.likes).toEqual({ current: 9, previous: 4 });
  });

  it('zero-fills weeks the DB returned no bucket for, newest first', async () => {
    queueHappyPath();
    const out = await getPlatformActivity(now);
    expect(out.weeklySeries).toHaveLength(12);
    expect(out.weeklySeries[0]).toEqual({
      weekStart: new Date(now.getTime() - WEEK_MS).toISOString().slice(0, 10),
      signUps: 5,
      showsHosted: 4,
      listenerJoins: 20,
    });
    expect(out.weeklySeries[5].signUps).toBe(2);
    expect(out.weeklySeries[5].showsHosted).toBe(0);
    expect(out.weeklySeries[11].showsHosted).toBe(1);
    expect(out.weeklySeries[11].signUps).toBe(0);
    expect(out.weeklySeries[11].weekStart).toBe(new Date(now.getTime() - 12 * WEEK_MS).toISOString().slice(0, 10));
  });

  it('windows every query on the same last-7/previous-7/now boundaries', async () => {
    queueHappyPath();
    await getPlatformActivity(now);
    expect(valuesOf(mockQueryRaw.mock.calls[0])).toEqual([last7Iso, last7Iso, prev7Iso, nowIso]);
    expect(valuesOf(mockQueryRaw.mock.calls[3])).toEqual([last7Iso, last7Iso, prev7Iso, nowIso]); // ShowReaction
    expect(valuesOf(mockQueryRaw.mock.calls[4])).toEqual([last7Iso, last7Iso, prev7Iso, nowIso]); // ShowLike
    expect(valuesOf(mockQueryRaw.mock.calls[5])).toEqual([nowIso, seriesStartIso, nowIso]); // sign-up weeks
  });

  it('counts only listener-role rows, distinct on non-anonymous identity', async () => {
    queueHappyPath();
    await getPlatformActivity(now);
    const participationCall = mockQueryRaw.mock.calls[2];
    expect(sqlOf(participationCall)).toContain(`"role" = 'listener'`);
    expect(sqlOf(participationCall)).toContain('"anonymous" = 0 THEN "identity"');
    expect(valuesOf(participationCall)).toEqual([last7Iso, last7Iso, last7Iso, last7Iso, prev7Iso, nowIso]);

    const joinWeeksCall = mockQueryRaw.mock.calls[7];
    expect(sqlOf(joinWeeksCall)).toContain(`"role" = 'listener'`);
  });

  it('defaults every window and the series to zero when nothing matches', async () => {
    mockQueryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const out = await getPlatformActivity(now);
    expect(out.signUps).toEqual({ current: 0, previous: 0 });
    expect(out.hoursHosted).toEqual({ current: 0, previous: 0 });
    expect(out.peakConcurrentListeners).toEqual({ current: 0, previous: 0 });
    expect(out.weeklySeries.every((w) => w.signUps === 0 && w.showsHosted === 0 && w.listenerJoins === 0)).toBe(true);
  });
});

describe('hosting and listening leaderboards and stats (issue #477)', () => {
  const now = new Date('2026-11-27T12:00:00.000Z');
  const toSqliteIso = (d: Date) => d.toISOString().replace('Z', '+00:00');
  const nowIso = toSqliteIso(now);
  const sevenDaysIso = toSqliteIso(new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000));
  const thirtyDaysIso = toSqliteIso(new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000));

  function valuesOf(call: unknown[]): unknown[] {
    return call.slice(1);
  }
  function sqlOf(call: unknown[]): string {
    return (call[0] as string[]).join('');
  }

  describe('getHostingLeaderboard', () => {
    it('windows on the last 7 days and joins user profiles', async () => {
      mockQueryRaw.mockResolvedValueOnce([
        { did: 'did:plc:a', seconds: 7200, shows: 2 },
        { did: 'did:plc:b', seconds: 3600, shows: 0 },
      ]);
      mockFindMany.mockResolvedValueOnce([
        { did: 'did:plc:a', handle: 'alice.test', displayName: 'Alice', avatarUrl: null, bannedAt: null },
        { did: 'did:plc:b', handle: 'bob.test', displayName: null, avatarUrl: null, bannedAt: new Date('2026-01-01') },
      ]);

      const board = await getHostingLeaderboard('7d', now);

      // Three branches (owner, co-host, guest) each bind now/start/now, then the limit.
      expect(valuesOf(mockQueryRaw.mock.calls[0])).toEqual([
        nowIso,
        sevenDaysIso,
        nowIso,
        nowIso,
        sevenDaysIso,
        nowIso,
        nowIso,
        sevenDaysIso,
        nowIso,
        10,
      ]);
      expect(board).toEqual([
        { did: 'did:plc:a', handle: 'alice.test', displayName: 'Alice', avatarUrl: null, bannedAt: null, hours: 2, shows: 2 },
        {
          did: 'did:plc:b',
          handle: 'bob.test',
          displayName: null,
          avatarUrl: null,
          bannedAt: new Date('2026-01-01'),
          hours: 1,
          shows: 0,
        },
      ]);
    });

    it('uses a 30-day window and clamps the limit', async () => {
      mockQueryRaw.mockResolvedValueOnce([]);
      await getHostingLeaderboard('30d', now, 500);
      expect(valuesOf(mockQueryRaw.mock.calls[0])).toEqual([
        nowIso,
        thirtyDaysIso,
        nowIso,
        nowIso,
        thirtyDaysIso,
        nowIso,
        nowIso,
        thirtyDaysIso,
        nowIso,
        100,
      ]);
      expect(mockFindMany).not.toHaveBeenCalled();
    });

    it("skips the host's own participation rows (never counted twice)", async () => {
      mockQueryRaw.mockResolvedValueOnce([]);
      await getHostingLeaderboard('all', now);
      expect(sqlOf(mockQueryRaw.mock.calls[0])).toContain('s."hostDid" != p."identity"');
    });

    it('never pads the board with plain listeners (no stage time, never on it)', async () => {
      mockQueryRaw.mockResolvedValueOnce([]);
      await getHostingLeaderboard('all', now);
      expect(sqlOf(mockQueryRaw.mock.calls[0])).toContain(`p."role" != 'listener'`);
    });
  });

  describe('getListeningLeaderboard', () => {
    it('excludes anonymous identities and sums listenSeconds', async () => {
      mockQueryRaw.mockResolvedValueOnce([{ did: 'did:plc:a', seconds: 1800, shows: 3 }]);
      mockFindMany.mockResolvedValueOnce([
        { did: 'did:plc:a', handle: 'alice.test', displayName: 'Alice', avatarUrl: null, bannedAt: null },
      ]);

      const board = await getListeningLeaderboard('7d', now);

      expect(sqlOf(mockQueryRaw.mock.calls[0])).toContain('p."anonymous" = 0');
      expect(sqlOf(mockQueryRaw.mock.calls[0])).toContain('p."listenSeconds"');
      expect(valuesOf(mockQueryRaw.mock.calls[0])).toEqual([nowIso, sevenDaysIso, nowIso, 10]);
      expect(board).toEqual([
        { did: 'did:plc:a', handle: 'alice.test', displayName: 'Alice', avatarUrl: null, bannedAt: null, hours: 0.5, shows: 3 },
      ]);
    });
  });

  describe('getPlatformStatsTotals', () => {
    it('rolls hosted, signed-in and anonymous listening seconds into hours', async () => {
      mockQueryRaw
        .mockResolvedValueOnce([{ seconds: 36000 }])
        .mockResolvedValueOnce([{ signedIn: 7200, anon: 1800 }])
        .mockResolvedValueOnce([{ hasRows: 1 }]);

      const out = await getPlatformStatsTotals('all', now);
      expect(out).toEqual({
        hoursHosted: 10,
        signedInListeningHours: 2,
        anonymousListeningHours: 0.5,
        hasParticipationData: true,
      });
    });

    it('flags no participation data at all so the UI can explain the zeros', async () => {
      mockQueryRaw
        .mockResolvedValueOnce([{ seconds: 0 }])
        .mockResolvedValueOnce([{ signedIn: 0, anon: 0 }])
        .mockResolvedValueOnce([{ hasRows: 0 }]);

      const out = await getPlatformStatsTotals('7d', now);
      expect(out.hasParticipationData).toBe(false);
    });
  });

  describe('getUserStatsForAdmin', () => {
    it('maps aggregated rows by did and converts lastActiveAt to a Date', async () => {
      mockQueryRaw.mockResolvedValueOnce([
        {
          did: 'did:plc:a',
          hostedSeconds: 7200,
          showsHosted: 2,
          guestSeconds: 1800,
          listenedSeconds: 3600,
          lastActiveAt: '2026-11-20T10:00:00.000+00:00',
        },
        {
          did: 'did:plc:b',
          hostedSeconds: 0,
          showsHosted: 0,
          guestSeconds: 0,
          listenedSeconds: 0,
          lastActiveAt: null,
        },
      ]);

      const stats = await getUserStatsForAdmin(now);
      expect(stats.get('did:plc:a')).toEqual({
        hoursHosted: 2,
        hoursGuested: 0.5,
        hoursListened: 1,
        showsHosted: 2,
        lastActiveAt: new Date('2026-11-20T10:00:00.000+00:00'),
      });
      expect(stats.get('did:plc:b')).toEqual({
        hoursHosted: 0,
        hoursGuested: 0,
        hoursListened: 0,
        showsHosted: 0,
        lastActiveAt: null,
      });
      expect(stats.has('did:plc:ghost')).toBe(false);
    });
  });

  describe('getLocaleStats', () => {
    it("groups users by stored locale with each group's total listening hours (issue #500), from a precomputed stats map", async () => {
      mockFindMany.mockResolvedValueOnce([
        { did: 'did:plc:a', locale: 'en' },
        { did: 'did:plc:b', locale: 'ja' },
        { did: 'did:plc:c', locale: 'ja' },
      ]);
      const statsByDid = new Map([
        ['did:plc:a', { hoursHosted: 0, hoursGuested: 0, hoursListened: 1, showsHosted: 0, lastActiveAt: null }],
        ['did:plc:b', { hoursHosted: 0, hoursGuested: 0, hoursListened: 2, showsHosted: 0, lastActiveAt: null }],
        // did:plc:c never appears in the aggregate — no participation rows.
      ]);

      const stats = await getLocaleStats(statsByDid);

      expect(stats).toEqual([
        { locale: 'ja', users: 2, hoursListened: 2 },
        { locale: 'en', users: 1, hoursListened: 1 },
      ]);
      // getLocaleStats takes the per-user totals as an input: it must not
      // run its own copy of getUserStatsForAdmin's raw-SQL aggregate.
      expect(mockQueryRaw).not.toHaveBeenCalled();
    });

    it('reports a zero-user, zero-hour locale as absent, not a bogus row', async () => {
      mockFindMany.mockResolvedValueOnce([]);
      expect(await getLocaleStats(new Map())).toEqual([]);
    });
  });
});
