import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  deleteMany: vi.fn(),
  showHostFindUnique: vi.fn(async () => ({ status: 'accepted' })),
  spaceFindUnique: vi.fn(),
  stageSpeakerFindUnique: vi.fn(),
  stageSpeakerDeleteMany: vi.fn(async () => ({ count: 0 })),
  stageInviteDeleteMany: vi.fn(async () => ({ count: 0 })),
  muteParticipant: vi.fn(async () => true),
  isParticipantConnected: vi.fn(async (): Promise<boolean | null> => true),
  roomNameForSpace: vi.fn((id: string) => `room-${id}`),
  broadcastRoomData: vi.fn(async () => true),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    showHost: { findUnique: m.showHostFindUnique, deleteMany: m.deleteMany },
    space: { findUnique: m.spaceFindUnique },
    stageSpeaker: {
      findUnique: m.stageSpeakerFindUnique,
      deleteMany: m.stageSpeakerDeleteMany,
    },
    stageInvite: { deleteMany: m.stageInviteDeleteMany },
  },
}));
vi.mock('@/lib/livekit', () => ({
  muteParticipant: m.muteParticipant,
  isParticipantConnected: m.isParticipantConnected,
  roomNameForSpace: m.roomNameForSpace,
  broadcastRoomData: m.broadcastRoomData,
}));
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn(async () => undefined) }));
vi.mock('@/lib/users', () => ({ getUserLocales: vi.fn(async () => new Map()) }));
vi.mock('@/lib/spaces', () => ({
  defaultPublicOrigin: () => 'https://rabble.rodeo',
}));
vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('next-intl/server', () => ({
  getTranslations: vi.fn(async () => (k: string) => k),
}));

import { leaveCoHost, removeCoHost } from '@/lib/cohosts';

// A real Space row: the Space model has no roomName column, so the room name
// is derived via roomNameForSpace (mocked above to `room-<id>`).
const SPACE = {
  id: 'sp1',
  isLive: false,
  hostId: 'did:plc:host',
};

describe('removing a co-host revokes their live grant (issue #795)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.spaceFindUnique.mockResolvedValue(SPACE);
    m.deleteMany.mockResolvedValue({ count: 1 });
  });

  it('revokes the live grant of a removed co-host who holds no stage seat', async () => {
    // Not seated on the stage: the co-host row is their only standing.
    m.stageSpeakerFindUnique.mockResolvedValue(null);

    await removeCoHost('sp1', 'did:plc:co');

    // Same revoke shape as removeFromStage (src/lib/stage.ts):
    // muteParticipant(roomName, identity, muted=true, canSubscribe=isLive).
    expect(m.muteParticipant).toHaveBeenCalledWith('room-sp1', 'did:plc:co', true, false);
  });

  it('revokes the live grant of a co-host who leaves', async () => {
    m.stageSpeakerFindUnique.mockResolvedValue(null);

    await leaveCoHost('sp1', 'did:plc:co');

    expect(m.muteParticipant).toHaveBeenCalledWith('room-sp1', 'did:plc:co', true, false);
  });

  it('takes the seat and revokes the grant of a removed co-host who holds a stage seat', async () => {
    // The owner's removal takes the mic no matter how the seat was obtained
    // (a co-host can seat themselves), so the seat row is deleted and the
    // grant revoked rather than left for the stage to reclaim later.
    m.stageSpeakerDeleteMany.mockResolvedValue({ count: 1 });

    await removeCoHost('sp1', 'did:plc:co');

    expect(m.stageSpeakerDeleteMany).toHaveBeenCalledWith({
      where: { spaceId: 'sp1', identity: 'did:plc:co' },
    });
    expect(m.muteParticipant).toHaveBeenCalledWith('room-sp1', 'did:plc:co', true, false);
  });
});

describe('removing a co-host signals their own client (issue #814)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.spaceFindUnique.mockResolvedValue(SPACE);
    m.deleteMany.mockResolvedValue({ count: 1 });
  });

  it('tells the removed co-host, targeted at them, to drop its host UI', async () => {
    // Not seated on the stage: the co-host row is their only standing, so the
    // removal is the moment their client must drop its host UI.
    m.stageSpeakerFindUnique.mockResolvedValue(null);

    await removeCoHost('sp1', 'did:plc:co');

    expect(m.broadcastRoomData).toHaveBeenCalledWith(
      'room-sp1',
      { type: 'cohost_removed', spaceId: 'sp1', identity: 'did:plc:co' },
      ['did:plc:co']
    );
  });

  it('also signals a co-host who leaves the show themselves', async () => {
    m.stageSpeakerFindUnique.mockResolvedValue(null);

    await leaveCoHost('sp1', 'did:plc:co');

    // leaveCoHost delegates to removeCoHost, so the same targeted signal fires.
    expect(m.broadcastRoomData).toHaveBeenCalledWith(
      'room-sp1',
      { type: 'cohost_removed', spaceId: 'sp1', identity: 'did:plc:co' },
      ['did:plc:co']
    );
  });

  it('answers 502 when the revoke fails while the co-host is still connected', async () => {
    m.stageSpeakerFindUnique.mockResolvedValue(null);
    m.muteParticipant.mockResolvedValueOnce(false);
    m.isParticipantConnected.mockResolvedValue(true);

    await expect(removeCoHost('sp1', 'did:plc:co')).rejects.toMatchObject({
      code: 'livekit_unavailable',
      status: 502,
    });
  });

  it('answers 502 when the revoke fails and LiveKit cannot be reached', async () => {
    // null = LiveKit unreachable: fail closed and treat the co-host as
    // still connected.
    m.stageSpeakerFindUnique.mockResolvedValue(null);
    m.muteParticipant.mockResolvedValueOnce(false);
    m.isParticipantConnected.mockResolvedValue(null);

    await expect(removeCoHost('sp1', 'did:plc:co')).rejects.toMatchObject({
      code: 'livekit_unavailable',
      status: 502,
    });
  });

  it('does not fail when the revoke fails but the co-host has already left', async () => {
    m.stageSpeakerFindUnique.mockResolvedValue(null);
    m.muteParticipant.mockResolvedValueOnce(false);
    m.isParticipantConnected.mockResolvedValue(false);

    await expect(removeCoHost('sp1', 'did:plc:co')).resolves.toBeUndefined();
  });

  it('still runs the revoke (and 502s) when the row is already gone, so a retry after a failed revoke reaches it', async () => {
    // The row is already gone (e.g. a first attempt deleted it, then the
    // revoke failed with 502): the retry must still reach the revoke.
    m.deleteMany.mockResolvedValue({ count: 0 });
    m.stageSpeakerFindUnique.mockResolvedValue(null);
    m.muteParticipant.mockResolvedValueOnce(false);
    m.isParticipantConnected.mockResolvedValue(true);

    await expect(removeCoHost('sp1', 'did:plc:co')).rejects.toMatchObject({
      code: 'livekit_unavailable',
      status: 502,
    });
    expect(m.muteParticipant).toHaveBeenCalledWith('room-sp1', 'did:plc:co', true, false);
  });

  it('answers 404 once the retry confirms the revoke of an already-removed co-host', async () => {
    m.deleteMany.mockResolvedValue({ count: 0 });
    m.stageSpeakerFindUnique.mockResolvedValue(null);
    m.muteParticipant.mockResolvedValueOnce(true);

    await expect(removeCoHost('sp1', 'did:plc:co')).rejects.toMatchObject({
      code: 'not_found',
      status: 404,
    });
    expect(m.muteParticipant).toHaveBeenCalledWith('room-sp1', 'did:plc:co', true, false);
  });

  it('skips the revoke for a missing row when a stage seat owns the grant', async () => {
    m.deleteMany.mockResolvedValue({ count: 0 });
    m.stageSpeakerFindUnique.mockResolvedValue({ spaceId: 'sp1', identity: 'did:plc:co' });

    await expect(removeCoHost('sp1', 'did:plc:co')).rejects.toMatchObject({
      code: 'not_found',
      status: 404,
    });
    expect(m.muteParticipant).not.toHaveBeenCalled();
  });

  it('does not signal when a kept stage seat owns the removal signal', async () => {
    // A StageSpeaker seat owns its own grant and its own removal signal
    // (removeFromStage); the co-host row must not also signal, or the client
    // would be told it lost host standing it still holds via the seat. A
    // non-accepted co-host cannot have seated themselves (only the owner or an
    // accepted co-host may), so their seat is owner-granted and is kept on
    // removal — the seat, not the co-host row, stays in charge.
    m.showHostFindUnique.mockResolvedValue({ status: 'pending' });
    m.stageSpeakerFindUnique.mockResolvedValue({ spaceId: 'sp1', identity: 'did:plc:co' });

    await removeCoHost('sp1', 'did:plc:co');

    expect(m.broadcastRoomData).not.toHaveBeenCalled();
  });
});
