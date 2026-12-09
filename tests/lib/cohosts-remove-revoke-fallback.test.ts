// Exercises the PRODUCTION path of the revoke in src/lib/cohosts.ts#removeCoHost:
// a real Space row has no `roomName` column, so the room name is derived via
// roomNameForSpace(spaceId). The companion file cohosts-remove-revoke.test.ts
// (the triage-provided spec) seeds a precomputed roomName on the space; this
// file pins the fallback that every real removeCoHost call actually takes.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  deleteMany: vi.fn(),
  showHostFindUnique: vi.fn(async () => ({ status: 'accepted' })),
  spaceFindUnique: vi.fn(),
  stageSpeakerFindUnique: vi.fn(),
  stageSpeakerDeleteMany: vi.fn(async () => ({ count: 0 })),
  stageInviteDeleteMany: vi.fn(async () => ({ count: 0 })),
  muteParticipant: vi.fn(async () => true),
  isParticipantConnected: vi.fn(async () => true),
  roomNameForSpace: vi.fn((id: string) => `space-${id}`),
  broadcastRoomData: vi.fn(async () => true),
  warn: vi.fn(),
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
  logger: { warn: m.warn, error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('next-intl/server', () => ({
  getTranslations: vi.fn(async () => (k: string) => k),
}));

import { removeCoHost } from '@/lib/cohosts';

describe('removeCoHost derives the room name when the space has none (issue #795)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.deleteMany.mockResolvedValue({ count: 1 });
    m.stageSpeakerFindUnique.mockResolvedValue(null);
  });

  it('uses roomNameForSpace(spaceId) when the space carries no precomputed roomName', async () => {
    // A realistic production Space row: the Space model has no roomName column.
    m.spaceFindUnique.mockResolvedValue({ id: 'sp1', isLive: true, hostId: 'did:plc:host' });

    await removeCoHost('sp1', 'did:plc:co');

    // The derived room name is what reaches the revoke, not a phantom column.
    expect(m.roomNameForSpace).toHaveBeenCalledWith('sp1');
    expect(m.muteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:co', true, true);
    // A successful revoke is silent: nothing is logged.
    expect(m.warn).not.toHaveBeenCalled();
  });

  it('answers 502 and logs when the revoke fails while the co-host is still connected', async () => {
    m.spaceFindUnique.mockResolvedValue({ id: 'sp1', isLive: false, hostId: 'did:plc:host' });
    m.muteParticipant.mockResolvedValueOnce(false);
    m.isParticipantConnected.mockResolvedValue(true);

    await expect(removeCoHost('sp1', 'did:plc:co')).rejects.toMatchObject({
      code: 'livekit_unavailable',
      status: 502,
    });

    // The revoke is still attempted against the derived room name...
    expect(m.muteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:co', true, false);
    // ...and the failure is surfaced via the logger so it is traceable.
    expect(m.roomNameForSpace).toHaveBeenCalledWith('sp1');
    expect(m.warn).toHaveBeenCalledWith('cohosts.revoke_failed', {
      spaceId: 'sp1',
      did: 'did:plc:co',
      roomName: 'space-sp1',
    });
  });
});
