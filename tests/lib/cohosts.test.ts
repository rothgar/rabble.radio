// tests/lib/cohosts.test.ts
//
// Unit tests for the co-host domain logic (issue #682) in src/lib/cohosts.ts:
// the invite/accept/decline lifecycle, the host predicate, and the roster
// readers. The Prisma client is faked; no real database is touched.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  findUnique: vi.fn(),
  findMany: vi.fn(),
  count: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  deleteMany: vi.fn(),
  stageBlockDeleteMany: vi.fn(),
  spaceFindUnique: vi.fn(),
  stageSpeakerFindUnique: vi.fn(),
  stageSpeakerDeleteMany: vi.fn(async () => ({ count: 0 })),
  stageInviteDeleteMany: vi.fn(async () => ({ count: 0 })),
  muteParticipant: vi.fn(async () => true),
  sendPushToUser: vi.fn(async () => undefined),
  getUserLocales: vi.fn(async () => new Map()),
  getTranslations: vi.fn(async () => (k: string) => k),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    showHost: {
      findUnique: m.findUnique,
      findMany: m.findMany,
      count: m.count,
      create: m.create,
      update: m.update,
      deleteMany: m.deleteMany,
    },
    stageBlock: { deleteMany: m.stageBlockDeleteMany },
    stageSpeaker: {
      findUnique: m.stageSpeakerFindUnique,
      deleteMany: m.stageSpeakerDeleteMany,
    },
    stageInvite: { deleteMany: m.stageInviteDeleteMany },
    space: { findUnique: m.spaceFindUnique },
  },
}));
vi.mock('@/lib/livekit', () => ({
  muteParticipant: m.muteParticipant,
  isParticipantConnected: vi.fn(async () => true),
  roomNameForSpace: (id: string) => `space-${id}`,
}));
vi.mock('@/lib/push', () => ({ sendPushToUser: m.sendPushToUser }));
vi.mock('@/lib/users', () => ({ getUserLocales: m.getUserLocales }));
vi.mock('@/lib/spaces', () => ({ defaultPublicOrigin: () => 'https://rabble.rodeo' }));
vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('next-intl/server', () => ({ getTranslations: m.getTranslations }));

import {
  MAX_SHOW_COHOSTS,
  CoHostError,
  isCoHostInviteExpired,
  isAcceptedCoHost,
  isShowHost,
  getCoHostRow,
  listCoHosts,
  listAcceptedCoHosts,
  listCoHostsForSpaces,
  inviteCoHost,
  respondToCoHostInvite,
  removeCoHost,
  leaveCoHost,
  tidyExpiredCoHostInvites,
  getPendingCoHostInvites,
  withCoHosts,
} from '@/lib/cohosts';

const NOW = new Date('2026-06-01T12:00:00Z');
// Older than the 14-day invite TTL relative to NOW.
const STALE = new Date(NOW.getTime() - 15 * 24 * 60 * 60 * 1000);

function row(overrides: Record<string, unknown> = {}) {
  return {
    spaceId: 'sp1',
    did: 'did:plc:co',
    handle: 'co.bsky.social',
    status: 'accepted',
    invitedBy: 'did:plc:host',
    createdAt: NOW,
    respondedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  // tidyExpiredCoHostInvites runs on every invite; default to "nothing to tidy".
  m.deleteMany.mockResolvedValue({ count: 0 });
});

describe('isCoHostInviteExpired', () => {
  it('is true only for a pending invite older than the TTL', () => {
    expect(isCoHostInviteExpired({ status: 'pending', createdAt: STALE }, NOW)).toBe(true);
    expect(isCoHostInviteExpired({ status: 'pending', createdAt: NOW }, NOW)).toBe(false);
  });

  it('is false for a non-pending invite regardless of age', () => {
    expect(isCoHostInviteExpired({ status: 'accepted', createdAt: STALE }, NOW)).toBe(false);
    expect(isCoHostInviteExpired({ status: 'declined', createdAt: STALE }, NOW)).toBe(false);
  });
});

describe('isAcceptedCoHost / isShowHost', () => {
  it('isAcceptedCoHost is true only for an accepted row', async () => {
    m.findUnique.mockResolvedValue({ status: 'accepted' });
    expect(await isAcceptedCoHost('sp1', 'did:plc:co')).toBe(true);
    m.findUnique.mockResolvedValue({ status: 'pending' });
    expect(await isAcceptedCoHost('sp1', 'did:plc:co')).toBe(false);
    m.findUnique.mockResolvedValue(null);
    expect(await isAcceptedCoHost('sp1', 'did:plc:co')).toBe(false);
  });

  it('isShowHost is true for the owner without a DB lookup', async () => {
    expect(await isShowHost({ id: 'sp1', hostId: 'did:plc:host' }, 'did:plc:host')).toBe(true);
    expect(m.findUnique).not.toHaveBeenCalled();
  });

  it('isShowHost falls back to the co-host table for non-owners', async () => {
    m.findUnique.mockResolvedValue({ status: 'accepted' });
    expect(await isShowHost({ id: 'sp1', hostId: 'did:plc:host' }, 'did:plc:co')).toBe(true);
    m.findUnique.mockResolvedValue({ status: 'pending' });
    expect(await isShowHost({ id: 'sp1', hostId: 'did:plc:host' }, 'did:plc:co')).toBe(false);
  });
});

describe('getCoHostRow', () => {
  it('reads the row by composite key', async () => {
    const r = row();
    m.findUnique.mockResolvedValue(r);
    expect(await getCoHostRow('sp1', 'did:plc:co')).toEqual(r);
    expect(m.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { spaceId_did: { spaceId: 'sp1', did: 'did:plc:co' } },
      })
    );
  });
});

describe('inviteCoHost', () => {
  it('refuses a self-invite', async () => {
    await expect(
      inviteCoHost({ spaceId: 'sp1', did: 'did:plc:host', invitedBy: 'did:plc:host' })
    ).rejects.toMatchObject({ code: 'self_invite', status: 400 });
  });

  it('creates a pending row for a new invitee under the cap', async () => {
    // First findUnique (existing check) -> none; final findUnique -> the row.
    m.findUnique.mockResolvedValueOnce(null).mockResolvedValue(row({ status: 'pending' }));
    m.count.mockResolvedValue(0);
    m.create.mockResolvedValue(row({ status: 'pending' }));

    const created = await inviteCoHost({
      spaceId: 'sp1',
      did: 'did:plc:co',
      handle: 'co.bsky.social',
      invitedBy: 'did:plc:host',
    });
    expect(created.status).toBe('pending');
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(m.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'pending', did: 'did:plc:co' }),
      })
    );
  });

  it('refuses a new invitee once the cap is reached', async () => {
    m.findUnique.mockResolvedValue(null);
    m.count.mockResolvedValue(MAX_SHOW_COHOSTS);
    await expect(
      inviteCoHost({ spaceId: 'sp1', did: 'did:plc:co', invitedBy: 'did:plc:host' })
    ).rejects.toMatchObject({ code: 'cohost_limit', status: 409 });
    expect(m.create).not.toHaveBeenCalled();
  });

  it('returns an already-accepted co-host unchanged', async () => {
    m.findUnique.mockResolvedValue(row({ status: 'accepted' }));
    const res = await inviteCoHost({
      spaceId: 'sp1',
      did: 'did:plc:co',
      invitedBy: 'did:plc:host',
    });
    expect(res.status).toBe('accepted');
    expect(m.create).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
  });

  it('flips a declined invite back to pending on re-invite', async () => {
    m.findUnique
      .mockResolvedValueOnce(row({ status: 'declined' })) // existing check
      .mockResolvedValue(row({ status: 'pending' })); // final read
    m.update.mockResolvedValue(row({ status: 'pending' }));
    const res = await inviteCoHost({
      spaceId: 'sp1',
      did: 'did:plc:co',
      invitedBy: 'did:plc:host',
    });
    expect(res.status).toBe('pending');
    expect(m.update).toHaveBeenCalledTimes(1);
  });

  it('sends at most one push when a pending invitee is re-invited (issue #762)', async () => {
    // First invite: a new invitee (findUnique -> null, then the row exists).
    // Second invite: the row is already pending.
    m.findUnique
      .mockResolvedValueOnce(null) // first invite: no row yet
      .mockResolvedValue(row({ status: 'pending' })); // afterwards: pending row
    m.count.mockResolvedValue(0);
    m.create.mockResolvedValue(row({ status: 'pending' }));
    m.update.mockResolvedValue(row({ status: 'pending' }));

    await inviteCoHost({ spaceId: 'sp1', did: 'did:plc:co', invitedBy: 'did:plc:host', now: NOW });
    await inviteCoHost({ spaceId: 'sp1', did: 'did:plc:co', invitedBy: 'did:plc:host', now: NOW });

    // The invitee was told once; a re-invite of a pending invite must not
    // push again, or an owner could push-spam the invitee at will.
    expect(m.sendPushToUser).toHaveBeenCalledTimes(1);
  });

  it('does not push again when re-inviting someone who just declined (issue #762)', async () => {
    // The invitee declined a moment ago (respondedAt = now = NOW).
    m.findUnique.mockResolvedValue(
      row({ status: 'declined', respondedAt: NOW, createdAt: NOW })
    );
    m.update.mockResolvedValue(row({ status: 'pending' }));

    // A re-invite straight after a decline is refused (cooldown), so no push.
    await expect(
      inviteCoHost({ spaceId: 'sp1', did: 'did:plc:co', invitedBy: 'did:plc:host', now: NOW })
    ).rejects.toMatchObject({ code: 'reinvite_cooldown', status: 429 });
    expect(m.sendPushToUser).not.toHaveBeenCalled();
  });

  it('refuses a re-invite inside the decline cooldown (issue #762)', async () => {
    // Declined one hour before NOW.
    m.findUnique.mockResolvedValue(
      row({ status: 'declined', respondedAt: new Date(NOW.getTime() - 3600_000), createdAt: NOW })
    );
    await expect(
      inviteCoHost({ spaceId: 'sp1', did: 'did:plc:co', invitedBy: 'did:plc:host', now: NOW })
    ).rejects.toMatchObject({ code: 'reinvite_cooldown', status: 429 });
    expect(m.update).not.toHaveBeenCalled();
    expect(m.sendPushToUser).not.toHaveBeenCalled();
  });

  it('re-invites a decliner once the cooldown has passed, without a push (issue #762)', async () => {
    const later = new Date(NOW.getTime() + 25 * 60 * 60 * 1000); // > 24h after the decline
    m.findUnique
      .mockResolvedValueOnce(row({ status: 'declined', respondedAt: NOW, createdAt: NOW }))
      .mockResolvedValue(row({ status: 'pending' }));
    m.update.mockResolvedValue(row({ status: 'pending' }));
    const res = await inviteCoHost({
      spaceId: 'sp1',
      did: 'did:plc:co',
      invitedBy: 'did:plc:host',
      now: later,
    });
    expect(res.status).toBe('pending');
    expect(m.update).toHaveBeenCalledTimes(1);
    expect(m.sendPushToUser).not.toHaveBeenCalled();
  });

  it('leaves a live pending invite untouched and silent on re-invite (issue #762)', async () => {
    m.findUnique.mockResolvedValue(row({ status: 'pending' }));
    const res = await inviteCoHost({
      spaceId: 'sp1',
      did: 'did:plc:co',
      invitedBy: 'did:plc:host',
      now: NOW,
    });
    expect(res.status).toBe('pending');
    expect(m.update).not.toHaveBeenCalled();
    expect(m.sendPushToUser).not.toHaveBeenCalled();
  });

  it('revives a lapsed pending invite with a fresh clock but no push (issue #762)', async () => {
    m.findUnique
      .mockResolvedValueOnce(row({ status: 'pending', createdAt: STALE }))
      .mockResolvedValue(row({ status: 'pending' }));
    m.update.mockResolvedValue(row({ status: 'pending' }));
    const res = await inviteCoHost({
      spaceId: 'sp1',
      did: 'did:plc:co',
      invitedBy: 'did:plc:host',
      now: NOW,
    });
    expect(res.status).toBe('pending');
    expect(m.update).toHaveBeenCalledTimes(1);
    expect(m.sendPushToUser).not.toHaveBeenCalled();
  });

  it('clears any prior in-show block for the invitee (issue #682 audit)', async () => {
    m.findUnique.mockResolvedValueOnce(null).mockResolvedValue(row({ status: 'pending' }));
    m.count.mockResolvedValue(0);
    m.create.mockResolvedValue(row({ status: 'pending' }));

    await inviteCoHost({
      spaceId: 'sp1',
      did: 'did:plc:co',
      invitedBy: 'did:plc:host',
    });

    // A block written before the invite is cleared so the invitee is not left
    // locked out of the very show they now co-host.
    expect(m.stageBlockDeleteMany).toHaveBeenCalledWith({
      where: { spaceId: 'sp1', identity: 'did:plc:co' },
    });
  });
});

describe('respondToCoHostInvite', () => {
  it('throws not_found when there is no invite', async () => {
    m.findUnique.mockResolvedValue(null);
    await expect(respondToCoHostInvite('sp1', 'did:plc:co', 'accepted', NOW)).rejects.toMatchObject({
      code: 'not_found',
      status: 404,
    });
  });

  it('throws not_pending for an already-answered invite', async () => {
    m.findUnique.mockResolvedValue(row({ status: 'accepted' }));
    await expect(respondToCoHostInvite('sp1', 'did:plc:co', 'accepted', NOW)).rejects.toMatchObject(
      { code: 'not_pending', status: 409 }
    );
  });

  it('throws invite_expired for a stale pending invite', async () => {
    m.findUnique.mockResolvedValue(row({ status: 'pending', createdAt: STALE }));
    await expect(respondToCoHostInvite('sp1', 'did:plc:co', 'accepted', NOW)).rejects.toMatchObject(
      { code: 'invite_expired', status: 410 }
    );
  });

  it('accepts a fresh pending invite', async () => {
    m.findUnique.mockResolvedValue(row({ status: 'pending' }));
    m.update.mockResolvedValue(row({ status: 'accepted' }));
    const res = await respondToCoHostInvite('sp1', 'did:plc:co', 'accepted', NOW);
    expect(res.status).toBe('accepted');
    expect(m.update).toHaveBeenCalledTimes(1);
  });
});

describe('removeCoHost / leaveCoHost', () => {
  it('throws not_found when there is nothing to remove', async () => {
    m.deleteMany.mockResolvedValue({ count: 0 });
    await expect(removeCoHost('sp1', 'did:plc:co')).rejects.toMatchObject({
      code: 'not_found',
      status: 404,
    });
  });

  it('deletes the row when present', async () => {
    m.deleteMany.mockResolvedValue({ count: 1 });
    await expect(removeCoHost('sp1', 'did:plc:co')).resolves.toBeUndefined();
    expect(m.deleteMany).toHaveBeenCalledWith({ where: { spaceId: 'sp1', did: 'did:plc:co' } });
  });

  it('leaveCoHost delegates to removeCoHost', async () => {
    m.deleteMany.mockResolvedValue({ count: 1 });
    await expect(leaveCoHost('sp1', 'did:plc:co')).resolves.toBeUndefined();
    expect(m.deleteMany).toHaveBeenCalledWith({ where: { spaceId: 'sp1', did: 'did:plc:co' } });
  });
});

describe('tidyExpiredCoHostInvites', () => {
  it('deletes stale pending invites and reports the count', async () => {
    m.deleteMany.mockResolvedValue({ count: 2 });
    expect(await tidyExpiredCoHostInvites('sp1', NOW)).toBe(2);
    expect(m.deleteMany).toHaveBeenCalledTimes(1);
  });
});

describe('roster readers', () => {
  it('listCoHosts returns every row for a space', async () => {
    const rows = [row()];
    m.findMany.mockResolvedValue(rows);
    expect(await listCoHosts('sp1')).toEqual(rows);
    expect(m.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { spaceId: 'sp1' } })
    );
  });

  it('listAcceptedCoHosts filters to accepted rows', async () => {
    m.findMany.mockResolvedValue([]);
    await listAcceptedCoHosts('sp1');
    expect(m.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { spaceId: 'sp1', status: 'accepted' } })
    );
  });

  it('listCoHostsForSpaces groups rows by space without a query when empty', async () => {
    expect((await listCoHostsForSpaces([])).size).toBe(0);
    expect(m.findMany).not.toHaveBeenCalled();

    m.findMany.mockResolvedValue([
      row({ spaceId: 'a' }),
      row({ spaceId: 'b' }),
      row({ spaceId: 'a' }),
    ]);
    const map = await listCoHostsForSpaces(['a', 'b']);
    expect(map.get('a')).toHaveLength(2);
    expect(map.get('b')).toHaveLength(1);
  });
});

describe('withCoHosts (issue #754)', () => {
  it('maps accepted co-host rows to a client view and keeps the space fields', async () => {
    m.findMany.mockResolvedValue([
      row(),
      row({ did: 'did:plc:second', handle: 'second.bsky.social' }),
    ]);
    const result = await withCoHosts({ id: 'sp1', title: 'My show' }, 'sp1');
    expect(result.coHosts).toEqual([
      { did: 'did:plc:co', handle: 'co.bsky.social', displayName: null, avatarUrl: null, planBadge: null },
      {
        did: 'did:plc:second',
        handle: 'second.bsky.social',
        displayName: null,
        avatarUrl: null,
        planBadge: null,
      },
    ]);
    // The original space fields survive alongside the attached coHosts.
    expect(result.id).toBe('sp1');
    expect(result.title).toBe('My show');
  });

  it('defaults a missing handle to an empty string', async () => {
    m.findMany.mockResolvedValue([row({ handle: null })]);
    const result = await withCoHosts({ id: 'sp1' }, 'sp1');
    expect(result.coHosts).toEqual([
      { did: 'did:plc:co', handle: '', displayName: null, avatarUrl: null, planBadge: null },
    ]);
  });

  it('returns an empty list when there are no accepted co-hosts', async () => {
    m.findMany.mockResolvedValue([]);
    const result = await withCoHosts({ id: 'sp1' }, 'sp1');
    expect(result.coHosts).toEqual([]);
  });

  it('swallows a lookup failure and returns an empty list rather than throwing', async () => {
    m.findMany.mockRejectedValue(new Error('db down'));
    const result = await withCoHosts({ id: 'sp1' }, 'sp1');
    expect(result.coHosts).toEqual([]);
  });
});

describe('getPendingCoHostInvites', () => {
  it('returns only unexpired pending invites with show details', async () => {
    m.findMany.mockResolvedValue([
      {
        spaceId: 'sp1',
        did: 'did:plc:co',
        status: 'pending',
        createdAt: NOW,
        space: { id: 'sp1', title: 'Fresh', hostId: 'did:plc:h1', host: { handle: 'h1.bsky.social' } },
      },
      {
        spaceId: 'sp2',
        did: 'did:plc:co',
        status: 'pending',
        createdAt: STALE,
        space: { id: 'sp2', title: 'Stale', hostId: 'did:plc:h2', host: { handle: 'h2.bsky.social' } },
      },
    ]);
    const invites = await getPendingCoHostInvites('did:plc:co', NOW);
    expect(invites).toHaveLength(1);
    expect(invites[0]).toMatchObject({
      spaceId: 'sp1',
      spaceTitle: 'Fresh',
      hostDid: 'did:plc:h1',
      hostHandle: 'h1.bsky.social',
    });
  });
});

// Keep the CoHostError import referenced so a future rename is a hard error.
describe('CoHostError', () => {
  it('carries a code and an HTTP status', () => {
    const err = new CoHostError('boom', 500, 'nope');
    expect(err.code).toBe('boom');
    expect(err.status).toBe(500);
    expect(err).toBeInstanceOf(Error);
  });
});
