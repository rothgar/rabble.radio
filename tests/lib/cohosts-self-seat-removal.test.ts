// A co-host can seat themselves on the stage (inviteToStage +
// acceptStageInvite with their own DID), and the owner removing them
// afterwards (removeCoHost) must take the mic no matter how the seat was
// obtained — otherwise the removed co-host keeps canPublish/canPublishData,
// and the webhook restores the mic on every reconnect because the
// StageSpeaker seat row is still there.
//
// This test pins the "self-seat-then-removed" case end to end: the co-host
// invites and accepts themselves, the owner removes them, and the removal must
// leave them with no seat and no publish grant.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  getLiveKitClient: vi.fn(() => {
    throw new Error('not configured');
  }),
  generateToken: vi.fn(async () => ({ token: 'jwt.signed', wsUrl: 'ws://livekit:7880' })),
  muteParticipant: vi.fn(async () => true),
  broadcastRoomData: vi.fn(async () => true),
  getSpaceById: vi.fn(),
  getSpaceBySlug: vi.fn(async () => null),
  limitsFor: vi.fn(async () => ({ maxStageSize: null as number | null, plan: 'free' as string })),
  planBadgeFor: vi.fn(async () => null),
  getOpenSession: vi.fn(async () => null),
  claimCoHostWeeklySlot: vi.fn(async () => ({ charged: true, overLimit: false })),
  listenLimitStatusFor: vi.fn(async () => ({
    limitSeconds: null,
    secondsUsed: 0,
    secondsLeft: null,
    overLimit: false,
    overBySeconds: 0,
    resetsAt: null,
  })),
  pushHostFollowersOnAir: vi.fn(async () => ({ users: 0, delivered: 0 })),
  sendPushToUser: vi.fn(async () => undefined),
  recordPlanLimitEvent: vi.fn(async () => undefined),
}));

// Minimal in-memory stand-in for the D1 tables the flow touches, in the
// shape of the fake in tests/lib/stage.test.ts.
const fakeDb = vi.hoisted(() => {
  type Row = Record<string, unknown>;
  const tables: Record<string, Row[]> = {
    stageInvite: [],
    stageSpeaker: [],
    stageBlock: [],
    showHost: [],
    space: [],
  };
  const keyFields: Record<string, [string, string]> = {
    stageInvite: ['spaceId', 'targetIdentity'],
    stageSpeaker: ['spaceId', 'identity'],
    stageBlock: ['spaceId', 'identity'],
    showHost: ['spaceId', 'did'],
  };
  const matches = (row: Row, where: Row) =>
    Object.entries(where).every(([k, v]) => row[k] === v);
  const keyOf = (table: string, where: Row): Row => {
    const [a, b] = keyFields[table];
    const nested = (where[`${a}_${b}`] as Row | undefined) ?? where;
    return { [a]: nested[a], [b]: nested[b] };
  };
  const model = (table: string) => ({
    upsert: async ({ where, create, update }: { where: Row; create: Row; update: Row }) => {
      const key = keyOf(table, where);
      const existing = tables[table].find((r) => matches(r, key));
      if (existing) Object.assign(existing, update);
      else tables[table].push({ createdAt: new Date(), ...create });
      return existing ?? create;
    },
    create: async ({ data }: { data: Row }) => {
      const row = { createdAt: new Date(), ...data };
      tables[table].push(row);
      return row;
    },
    findUnique: async ({ where }: { where: Row }) =>
      tables[table].find((r) => matches(r, keyOf(table, where))) ?? null,
    findMany: async ({ where }: { where: Row }) => tables[table].filter((r) => matches(r, where)),
    deleteMany: async ({ where }: { where: Row }) => {
      const before = tables[table].length;
      tables[table] = tables[table].filter((r) => !matches(r, where));
      return { count: before - tables[table].length };
    },
  });
  return {
    prisma: {
      stageInvite: model('stageInvite'),
      stageSpeaker: model('stageSpeaker'),
      stageBlock: model('stageBlock'),
      showHost: model('showHost'),
      space: {
        findUnique: async ({ where }: { where: { id: string } }) =>
          tables.space.find((r) => r.id === where.id) ?? null,
        create: async ({ data }: { data: Row }) => {
          tables.space.push(data);
          return data;
        },
      },
      $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = strings.join(' ');
        if (sql.includes('INTO "StageSpeaker"')) {
          // The seat is only written while the invite still exists (issue #833),
          // so mirror that: no pending invite, no seat.
          const spaceId = values[0] as string;
          const identity = values[1] as string;
          const inviteExists = tables.stageInvite.some(
            (r) => r.spaceId === spaceId && r.targetIdentity === identity
          );
          if (!inviteExists) return 0;
          if (!tables.stageSpeaker.some((r) => r.spaceId === spaceId && r.identity === identity)) {
            tables.stageSpeaker.push({ spaceId, identity, muted: false });
          }
          return 1;
        }
        if (sql.includes('INTO "StageInvite"')) {
          // Mirror the statement's WHERE (issue #844): the invite is only
          // written while the caller is still the owner or an accepted
          // co-host. The first four bound values are always
          // [spaceId, targetIdentity, hostDid, roomName].
          const spaceId = values[0] as string;
          const targetIdentity = values[1] as string;
          const hostDid = values[2] as string;
          const roomName = values[3] as string;
          const spaceRow = tables.space.find((r) => r.id === spaceId);
          const isOwner = spaceRow?.hostId === hostDid;
          const isAcceptedCoHost = tables.showHost.some(
            (r) => r.spaceId === spaceId && r.did === hostDid && r.status === 'accepted'
          );
          if (!isOwner && !isAcceptedCoHost) return 0;
          if (
            tables.stageInvite.some(
              (r) => r.spaceId === spaceId && r.targetIdentity === targetIdentity
            )
          ) {
            return 0; // OR IGNORE: a concurrent invite already wrote this row
          }
          tables.stageInvite.push({
            spaceId,
            targetIdentity,
            hostDid,
            roomName,
            createdAt: new Date(),
          });
          return 1;
        }
        throw new Error(`unexpected $executeRaw in this test: ${sql}`);
      },
      $queryRaw: async () => {
        throw new Error('unexpected $queryRaw in this test');
      },
    },
    reset: () => {
      for (const t of Object.keys(tables)) tables[t] = [];
    },
  };
});

vi.mock('@/lib/db', () => ({ prisma: fakeDb.prisma }));

vi.mock('@/lib/livekit', () => ({
  getLiveKitClient: m.getLiveKitClient,
  generateToken: m.generateToken,
  muteParticipant: m.muteParticipant,
  broadcastRoomData: m.broadcastRoomData,
  isParticipantConnected: vi.fn(async () => true),
  removeParticipant: vi.fn(async () => undefined),
  roomNameForSpace: (id: string) => `space-${id}`,
}));

vi.mock('@/lib/spaces', () => ({
  getSpaceById: m.getSpaceById,
  getSpaceBySlug: m.getSpaceBySlug,
  claimHost: vi.fn(),
  ClaimHostError: class extends Error {},
  toPublicHost: (host: unknown) => host,
  defaultPublicOrigin: () => 'https://rabble.rodeo',
}));

vi.mock('@/lib/plans', () => ({
  limitsFor: m.limitsFor,
  planBadgeFor: m.planBadgeFor,
}));

vi.mock('@/lib/metrics', () => ({
  getOpenSession: m.getOpenSession,
  recordStageChange: vi.fn(async () => undefined),
  recordLeave: vi.fn(async () => undefined),
  recordJoin: vi.fn(async () => undefined),
  startShowSession: vi.fn(async () => undefined),
  endShowSession: vi.fn(async () => undefined),
}));

vi.mock('@/lib/weekly-show-limit', () => ({
  claimCoHostWeeklySlot: m.claimCoHostWeeklySlot,
}));

vi.mock('@/lib/listen-limit', () => ({
  BACKSTOP_GRACE_SECONDS: 5 * 60,
  listenLimitStatusFor: m.listenLimitStatusFor,
}));

vi.mock('@/lib/plan-limit-events', () => ({
  recordPlanLimitEvent: m.recordPlanLimitEvent,
}));

vi.mock('@/lib/push', () => ({
  pushHostFollowersOnAir: m.pushHostFollowersOnAir,
  sendPushToUser: m.sendPushToUser,
}));

vi.mock('@/lib/users', () => ({
  getUserLocales: vi.fn(async () => new Map()),
}));

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/lib/atproto', () => ({
  publishBlockRecord: vi.fn(async () => ({ ok: true })),
}));

vi.mock('next-intl/server', () => ({
  getTranslations: vi.fn(async () => (k: string) => k),
}));

import { inviteToStage, acceptStageInvite, isSpeaker } from '@/lib/stage';
import { removeCoHost, leaveCoHost } from '@/lib/cohosts';

const SPACE_ID = 'sp1';
const OWNER = 'did:plc:host123';
const COHOST = 'did:plc:cohost1';
const ROOM = 'space-sp1'; // roomNameForSpace(SPACE_ID) in the livekit mock
const IS_LIVE = true;

describe('a co-host who seats themselves is fully removed by the owner (#818)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fakeDb.reset();
    m.getSpaceById.mockImplementation(
      async (id: string) =>
        id === SPACE_ID
          ? {
              id: SPACE_ID,
              slug: 'my-room-abc12345',
              title: 'My room',
              hostId: OWNER,
              audience: 'public',
              isLive: IS_LIVE,
            }
          : null
    );
    m.getSpaceBySlug.mockResolvedValue(null);
    m.limitsFor.mockResolvedValue({ maxStageSize: null, plan: 'free' });
    m.getOpenSession.mockResolvedValue(null);
    m.claimCoHostWeeklySlot.mockResolvedValue({ charged: true, overLimit: false });
    // The co-host is an accepted co-host (mayHostAiring passes) and the show
    // is live, so a removed co-host's revoke carries the live-subscribe flag.
    fakeDb.prisma.showHost.create({
      data: { spaceId: SPACE_ID, did: COHOST, status: 'accepted' },
    });
    fakeDb.prisma.space.create({ data: { id: SPACE_ID, isLive: IS_LIVE, hostId: OWNER } });
  });

  it('takes the seat and the mic when the owner removes a self-seated co-host', async () => {
    // 1. The co-host seats themselves: invite self, accept own invite.
    await inviteToStage({ spaceId: SPACE_ID, hostDid: COHOST, targetIdentity: COHOST });
    await acceptStageInvite({ spaceId: SPACE_ID, userDid: COHOST });
    expect(await isSpeaker(SPACE_ID, COHOST)).toBe(true);

    // 2. The owner removes the co-host.
    await removeCoHost(SPACE_ID, COHOST);

    // 3. The removal must revoke the mic, however the seat was obtained...
    expect(m.muteParticipant).toHaveBeenCalledWith(ROOM, COHOST, true, IS_LIVE);
    // ...and must not leave a seat row the webhook could use to restore
    // the mic on the co-host's next reconnect.
    expect(await isSpeaker(SPACE_ID, COHOST)).toBe(false);
  });

  it('withdraws a pending stage invite so the removed co-host cannot re-seat', async () => {
    // The owner had a stage invite out to the co-host when they removed them.
    await fakeDb.prisma.stageInvite.create({
      data: { spaceId: SPACE_ID, targetIdentity: COHOST },
    });

    await removeCoHost(SPACE_ID, COHOST);

    // The pending invite is withdrawn, so the ex-co-host cannot simply
    // acceptStageInvite their way back on stage.
    const invites = await fakeDb.prisma.stageInvite.findMany({ where: {} });
    expect(invites).toHaveLength(0);
  });

  it('does not let an in-flight accept seat a co-host the owner just removed', async () => {
    // The co-host invites themselves, then starts accepting.
    await inviteToStage({ spaceId: SPACE_ID, hostDid: COHOST, targetIdentity: COHOST });

    // Park the accept between its invite read and its seat write: hold it at
    // limitsFor, the first await after the invite read.
    // The executor runs synchronously, so releaseGate is set by the time it
    // is used below.
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let reachedGate: () => void;
    const reached = new Promise<void>((resolve) => {
      reachedGate = resolve;
    });
    m.limitsFor.mockImplementation(async () => {
      reachedGate();
      await gate;
      return { maxStageSize: null, plan: 'free' as const };
    });

    const accept = acceptStageInvite({ spaceId: SPACE_ID, userDid: COHOST });
    await reached; // parked after the invite read, before the seat write

    // The owner removes the co-host while the accept is in flight.
    await removeCoHost(SPACE_ID, COHOST);

    // Let the in-flight accept finish.
    releaseGate();
    try {
      await accept;
    } catch {
      // An accept whose invite was withdrawn mid-flight may also just bail.
    }

    // The removal must win: no seat row the webhook could restore from...
    expect(await isSpeaker(SPACE_ID, COHOST)).toBe(false);
    // ...and no publish grant outliving the removal: the last mic action for
    // the co-host must be the removal's revoke, not the accept's grant.
    expect(m.muteParticipant).toHaveBeenLastCalledWith(ROOM, COHOST, true, IS_LIVE);
  });

  it('withdraws a pending stage invite when an accepted co-host leaves of their own accord', async () => {
    // The co-host has a pending stage invite when they leave.
    await fakeDb.prisma.stageInvite.create({
      data: { spaceId: SPACE_ID, targetIdentity: COHOST },
    });

    await leaveCoHost(SPACE_ID, COHOST);

    // The pending invite is withdrawn, so the leaver cannot re-seat by
    // accepting a stale invite.
    const invites = await fakeDb.prisma.stageInvite.findMany({ where: {} });
    expect(invites).toHaveLength(0);
  });

  // #844: a self-invite that is still in flight when the co-host is removed
  // must not be able to land an invite row after the removal has run. The
  // invite insert is conditioned on the caller still being an accepted
  // co-host, so once the row is gone the in-flight write is a no-op.
  it.each([
    ['removeCoHost (uncapped)', (id: string, did: string) => removeCoHost(id, did), null],
    ['leaveCoHost (uncapped)', (id: string, did: string) => leaveCoHost(id, did), null],
    ['removeCoHost (capped)', (id: string, did: string) => removeCoHost(id, did), 5],
    ['leaveCoHost (capped)', (id: string, did: string) => leaveCoHost(id, did), 5],
  ])('does not let an in-flight self-invite survive %s', async (_label, remove, maxStageSize) => {
    // Hold the self-invite in flight at limitsFor (before the invite row is
    // written) so the removal can land in between.
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let reachedGate!: () => void;
    const reached = new Promise<void>((resolve) => {
      reachedGate = resolve;
    });
    m.limitsFor.mockImplementation(async () => {
      reachedGate();
      await gate;
      return { maxStageSize, plan: 'free' as const };
    });

    const invite = inviteToStage({
      spaceId: SPACE_ID,
      hostDid: COHOST,
      targetIdentity: COHOST,
    });
    await reached; // parked in flight, before the invite row is written

    // The co-host is removed (or leaves) while the self-invite is in flight.
    await remove(SPACE_ID, COHOST);

    // Let the in-flight invite finish; it must no longer be able to write.
    releaseGate();
    // The refusal must be a 403 (lost host rights), not a 409 (stage full) or
    // an unexpected 500 — this pins the 403-vs-stage_full discrimination.
    await expect(invite).rejects.toMatchObject({ code: 'forbidden', status: 403 });

    // The former co-host is left with nothing to act on: no invite to accept,
    // no seat row the webhook could restore from, and no publish grant (the
    // last mic action is the removal's revoke, not a grant).
    const invites = await fakeDb.prisma.stageInvite.findMany({ where: {} });
    expect(invites.find((i) => i.targetIdentity === COHOST)).toBeUndefined();
    expect(await isSpeaker(SPACE_ID, COHOST)).toBe(false);
    expect(m.muteParticipant).toHaveBeenLastCalledWith(ROOM, COHOST, true, IS_LIVE);
  });
});
