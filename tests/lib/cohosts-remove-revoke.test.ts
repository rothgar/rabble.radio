import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  deleteMany: vi.fn(),
  showHostFindUnique: vi.fn(async () => ({ status: 'accepted' })),
  spaceFindUnique: vi.fn(),
  stageSpeakerFindUnique: vi.fn(),
  stageSpeakerDeleteMany: vi.fn(async () => ({ count: 0 })),
  stageInviteDeleteMany: vi.fn(async () => ({ count: 0 })),
  muteParticipant: vi.fn(async () => true),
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
vi.mock('@/lib/livekit', () => ({ muteParticipant: m.muteParticipant }));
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

const SPACE = {
  id: 'sp1',
  roomName: 'room-sp1',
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
    // issue #818: the owner's removal takes the mic no matter how the seat was
    // obtained (a co-host can seat themselves), so the seat row is deleted and
    // the grant revoked rather than left for the stage to reclaim later.
    m.stageSpeakerDeleteMany.mockResolvedValue({ count: 1 });

    await removeCoHost('sp1', 'did:plc:co');

    expect(m.stageSpeakerDeleteMany).toHaveBeenCalledWith({
      where: { spaceId: 'sp1', identity: 'did:plc:co' },
    });
    expect(m.muteParticipant).toHaveBeenCalledWith('room-sp1', 'did:plc:co', true, false);
  });
});
