// tests/security/anon-identity-spoofing.test.ts
//
// A rabble_anon_id cookie is only as trustworthy as the secret it holds. Every
// participant in a room can read every other participant's LiveKit identity,
// so a listener can copy a victim's anon:<hash> identity out of the room and
// try to present it as their own cookie. The join route must not let that
// copied identity be claimed: a cookie is only honoured if it is a well-formed
// secret (32 hex chars), and the identity is a one-way hash of that secret. So
// a copied identity (not a well-formed secret) is never honoured, and a
// hand-crafted secret maps only to its own fresh derived identity — never a
// victim's (issue #874).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { makeSpace } from '../helpers/factories';
import { prismaStub } from '../helpers/mocks';
import { mockSession } from '../helpers/mocks';
import type { ListenLimitStatus } from '@/lib/listen-limit';
import { identityForSecret } from '@/lib/anonymous';

const mockGetCurrentUser = mockSession();
const prisma = prismaStub({
  user: ['findUnique'],
  subscription: ['findMany'],
  showHost: ['findUnique'],
});

const {
  mockGetSpaceById,
  mockGetSpaceBySlug,
  mockCreateRoom,
  mockGenerateToken,
  mockGetLiveKitClient,
  mockGetIceServers,
  mockIsBlocked,
  mockIsSpeaker,
  mockCanJoinRestrictedSpace,
  mockGetRoomAudienceSummary,
  mockGetRoomListenerCheck,
  mockGetOpenSession,
  mockListenLimitStatusFor,
  mockRecordPlanLimitEvent,
} = vi.hoisted(() => ({
  mockGetSpaceById: vi.fn(),
  mockGetSpaceBySlug: vi.fn(),
  mockCreateRoom: vi.fn(),
  mockGenerateToken: vi.fn(),
  mockGetLiveKitClient: vi.fn(),
  mockGetIceServers: vi.fn(),
  mockIsBlocked: vi.fn(async () => false),
  mockIsSpeaker: vi.fn(async () => false),
  mockCanJoinRestrictedSpace: vi.fn(async () => true),
  mockGetRoomAudienceSummary: vi.fn(),
  mockGetRoomListenerCheck: vi.fn(
    async (): Promise<{ listenerCount: number; alreadyPresent: boolean } | null> => ({
      listenerCount: 0,
      alreadyPresent: false,
    })
  ),
  mockGetOpenSession: vi.fn(async (): Promise<{ startedAt: Date } | null> => null),
  mockListenLimitStatusFor: vi.fn(
    async (): Promise<ListenLimitStatus> => ({
      limitSeconds: null,
      secondsUsed: 0,
      secondsLeft: null,
      overLimit: false,
      overBySeconds: 0,
      resetsAt: null,
      plan: 'free',
    })
  ),
  mockRecordPlanLimitEvent: vi.fn(async () => undefined),
}));

vi.mock('@/lib/listen-limit', () => ({
  listenLimitStatusFor: mockListenLimitStatusFor,
  BACKSTOP_GRACE_SECONDS: 5 * 60,
  ttlSecondsFor: (secondsLeft: number) => Math.min(60 * 60, secondsLeft + 5 * 60),
}));

vi.mock('@/lib/plan-limit-events', () => ({
  recordPlanLimitEvent: mockRecordPlanLimitEvent,
}));

vi.mock('@/lib/stage', () => ({
  isBlocked: mockIsBlocked,
  isSpeaker: mockIsSpeaker,
  listActiveSpeakers: vi.fn(async (): Promise<string[]> => []),
}));

vi.mock('@/lib/audience', () => ({
  canJoinRestrictedSpace: mockCanJoinRestrictedSpace,
  isRestrictedAudience: (audience: string) => audience !== 'public',
}));

vi.mock('@/lib/metrics', () => ({
  startShowSession: vi.fn(async () => undefined),
  endShowSession: vi.fn(async () => undefined),
  recordJoin: vi.fn(async () => undefined),
  recordLeave: vi.fn(async () => undefined),
  recordStageChange: vi.fn(async () => undefined),
  getOpenSession: mockGetOpenSession,
  getListenWindowUsage: vi.fn(
    async (): Promise<{ secondsUsed: number; oldestJoinedAt: Date | null }> => ({
      secondsUsed: 0,
      oldestJoinedAt: null,
    })
  ),
}));

vi.mock('@/lib/turn', () => ({
  getIceServers: mockGetIceServers,
}));

vi.mock('@/lib/session', () => ({
  getCurrentUser: mockGetCurrentUser,
}));

vi.mock('@/lib/db', () => ({ prisma }));

vi.mock('@/lib/spaces', () => ({
  getSpaceById: mockGetSpaceById,
  getSpaceBySlug: mockGetSpaceBySlug,
  resolveSpace: async (id: string) => (await mockGetSpaceById(id)) ?? (await mockGetSpaceBySlug(id)),
}));

vi.mock('@/lib/livekit', () => ({
  createRoom: mockCreateRoom,
  generateToken: mockGenerateToken,
  getLiveKitClient: mockGetLiveKitClient,
  getRoomAudienceSummary: mockGetRoomAudienceSummary,
  getRoomListenerCheck: mockGetRoomListenerCheck,
  roomNameForSpace: (id: string) => `space-${id}`,
  LiveKitConfigError: class LiveKitConfigError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'LiveKitConfigError';
    }
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  mockCreateRoom.mockResolvedValue(undefined);
  mockGetLiveKitClient.mockReturnValue({});
  mockGenerateToken.mockResolvedValue({
    token: 'jwt.token.here',
    wsUrl: 'ws://livekit:7880',
  });
  prisma.user.findUnique.mockResolvedValue({
    displayName: 'Alice',
    avatarUrl: 'https://cdn.example/avatar.png',
  });
  prisma.subscription.findMany.mockResolvedValue([]);
  mockGetIceServers.mockResolvedValue(null);
  mockGetRoomAudienceSummary.mockResolvedValue({ signedInListeners: 0, anonymousIdentities: [] });
});

describe('anonymous identity spoofing (issue #874)', () => {
  it('does not honor a rabble_anon_id the server never minted', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(null);
    mockGetSpaceById.mockResolvedValueOnce(makeSpace());
    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const req = new NextRequest('http://localhost/api/spaces/sp1/join', { method: 'POST' });
    // The attacker read this identity out of the room's participant list and
    // copied it into their own cookie. The server never minted it.
    req.cookies.set('rabble_anon_id', 'anon:victim-identity-seen-in-room');
    const res = await POST(req, { params: Promise.resolve({ id: 'sp1' }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    // The join must not adopt an identity the server did not issue: the
    // caller gets a fresh identity (and a fresh budget with it), never the
    // victim's.
    expect(body.identity).not.toBe('anon:victim-identity-seen-in-room');
    expect(body.identity).toMatch(/^anon:/);
    // The response must not echo the copied identity back as a cookie either.
    expect(res.cookies.get('rabble_anon_id')?.value).not.toBe(
      'anon:victim-identity-seen-in-room'
    );
  });

  it('does not honor a hand-rolled rabble_anon_id that merely matches the pattern', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(null);
    mockGetSpaceById.mockResolvedValueOnce(makeSpace());
    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const req = new NextRequest('http://localhost/api/spaces/sp1/join', { method: 'POST' });
    req.cookies.set('rabble_anon_id', 'anon:hand-rolled-by-attacker');
    const res = await POST(req, { params: Promise.resolve({ id: 'sp1' }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.identity).not.toBe('anon:hand-rolled-by-attacker');
    expect(body.identity).toMatch(/^anon:/);
  });

  it('honors a well-formed hand-crafted secret only by mapping it to its own derived identity', async () => {
    mockGetCurrentUser.mockResolvedValueOnce(null);
    mockGetSpaceById.mockResolvedValueOnce(makeSpace());
    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    const req = new NextRequest('http://localhost/api/spaces/sp1/join', { method: 'POST' });
    // A well-formed secret the attacker crafted themselves. The server honours
    // it, but only by mapping it to its own one-way-derived identity: the
    // attacker can choose the seed, never the resulting identity, so this can
    // never land on a victim's identity.
    const secret = 'deadbeefdeadbeefdeadbeefdeadbeef';
    req.cookies.set('rabble_anon_id', secret);
    const res = await POST(req, { params: Promise.resolve({ id: 'sp1' }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.identity).toBe(await identityForSecret(secret));
    expect(body.identity).toMatch(/^anon:[0-9a-f]{64}$/);
    // And it is not the copied victim identity from the room.
    expect(body.identity).not.toBe('anon:victim-identity-seen-in-room');
  });
});
