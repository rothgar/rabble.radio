// tests/api/join-cohost-token.test.ts
//
// A co-host's join token must not carry canPublish of its own (issue #764):
// their mic comes from the same live grant a speaker's does, so the stage
// cap and the weekly allowance hold from the first frame instead of resting
// on the webhook's participant_joined revoke arriving in time. The owner's
// own token keeps canPublish: this pins that only the co-host's grant
// changes.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeSpace } from '../helpers/factories';
import { jsonRequest } from '../helpers/request';
import { prismaStub } from '../helpers/mocks';

// The real @/lib/livekit mints the token; only the SDK is faked, so the
// grants actually written into the token are the ones under test.
interface FakeAccessToken {
  identity?: string;
  grants: Record<string, unknown>[];
  addGrant: (grant: Record<string, unknown>) => void;
  toJwt: () => Promise<string>;
}

const mintedTokens: { identity?: string; grants: Record<string, unknown>[] }[] = [];

vi.mock('livekit-server-sdk', () => {
  function AccessToken(
    this: FakeAccessToken,
    _apiKey?: string,
    _apiSecret?: string,
    options?: { identity?: string; name?: string; ttl?: number },
  ) {
    this.identity = options?.identity;
    this.grants = [];
    this.addGrant = (grant: Record<string, unknown>): void => {
      this.grants.push(grant);
    };
    this.toJwt = async () => {
      mintedTokens.push({ identity: this.identity, grants: this.grants });
      return 'fake.jwt.token';
    };
  }
  function RoomServiceClient(this: { createRoom: () => Promise<void> }) {
    this.createRoom = async () => undefined;
  }
  function EgressClient() {}
  return {
    AccessToken,
    RoomServiceClient,
    EgressClient,
    EncodedFileOutput: class {},
    EncodedFileType: { MP4: 0 },
    S3Upload: class {},
    DataPacket_Kind: { RELIABLE: 0, LOSSY: 1 },
  };
});

process.env.LIVEKIT_URL = 'ws://livekit.test:7880';
process.env.LIVEKIT_API_KEY = 'test-key';
process.env.LIVEKIT_API_SECRET = 'test-secret';

const COHOST_DID = 'did:plc:cohost1';

const prisma = prismaStub({
  user: ['findUnique'],
  subscription: ['findMany'],
  // isShowHost / isAcceptedCoHost (issue #682) consult the ShowHost table.
  showHost: ['findUnique'],
});

vi.mock('@/lib/db', () => ({ prisma }));

vi.mock('@/lib/session', () => ({
  getCurrentUser: vi.fn(),
}));

vi.mock('@/lib/spaces', () => ({
  resolveSpace: vi.fn(async () => makeSpace()),
}));

vi.mock('@/lib/stage', () => ({
  isBlocked: vi.fn(async () => false),
  isSpeaker: vi.fn(async () => false),
}));

vi.mock('@/lib/audience', () => ({
  canJoinRestrictedSpace: vi.fn(async () => true),
  isRestrictedAudience: (audience: string) => audience !== 'public',
}));

vi.mock('@/lib/metrics', () => ({
  getOpenSession: vi.fn(async () => null),
  recordJoin: vi.fn(async () => undefined),
  recordLeave: vi.fn(async () => undefined),
  recordStageChange: vi.fn(async () => undefined),
  startShowSession: vi.fn(async () => undefined),
  endShowSession: vi.fn(async () => undefined),
}));

vi.mock('@/lib/turn', () => ({
  getIceServers: vi.fn(async () => null),
}));

vi.mock('@/lib/plan-limit-events', () => ({
  recordPlanLimitEvent: vi.fn(async () => undefined),
}));

vi.mock('@/lib/listen-limit', () => ({
  listenLimitStatusFor: vi.fn(async () => ({
    limitSeconds: null,
    secondsUsed: 0,
    secondsLeft: null,
    overLimit: false,
    overBySeconds: 0,
    resetsAt: null,
    plan: 'free',
  })),
  BACKSTOP_GRACE_SECONDS: 5 * 60,
}));

import { getCurrentUser } from '@/lib/session';

const mockGetCurrentUser = vi.mocked(getCurrentUser);

/** The grant written into the most recently minted token. */
function lastTokenGrant() {
  const token = mintedTokens[mintedTokens.length - 1];
  expect(token, 'a token was minted').toBeDefined();
  const grant = token!.grants.find((g) => 'canPublish' in g);
  expect(grant, 'the token carries a video grant').toBeDefined();
  return grant!;
}

describe('POST /api/spaces/[id]/join token grants (issue #764)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mintedTokens.length = 0;
    prisma.user.findUnique.mockResolvedValue({
      displayName: 'Co',
      avatarUrl: null,
      handle: 'co.bsky.social',
      giftPlan: null,
      giftPlanUntil: null,
    });
    prisma.subscription.findMany.mockResolvedValue([]);
  });

  async function joinAs(user: { did: string; handle: string }) {
    mockGetCurrentUser.mockResolvedValueOnce({
      did: user.did,
      handle: user.handle,
      displayName: user.handle,
      locale: 'en',
    });
    const { POST } = await import('@/app/api/spaces/[id]/join/route');
    return POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/join'), {
      params: Promise.resolve({ id: 'sp1' }),
    });
  }

  it('does not carry canPublish in a co-host token (issue #764)', async () => {
    // An accepted co-host (not the owner) with a valid airing charge.
    prisma.showHost.findUnique.mockResolvedValue({ status: 'accepted' });

    const res = await joinAs({ did: COHOST_DID, handle: 'co.bsky.social' });
    expect(res.status).toBe(200);

    const token = mintedTokens[mintedTokens.length - 1];
    expect(token?.identity).toBe(COHOST_DID);
    // The co-host's mic comes from the live grant (the stage API's unmute
    // path), never from the token itself.
    expect(lastTokenGrant().canPublish ?? false).toBe(false);
    // The data-publish grant follows the same rule (issue #764 security
    // follow-up): a kept token must not let a co-host who has lost standing
    // keep publishing data messages, so it comes from the webhook's live
    // grant too, never from the token.
    expect(lastTokenGrant().canPublishData ?? false).toBe(false);
  });

  it('still carries canPublish in the owner-host token', async () => {
    // The owner is the space's hostId; no ShowHost row is involved.
    prisma.showHost.findUnique.mockResolvedValue(null);

    const res = await joinAs({ did: 'did:plc:host123', handle: 'alice.bsky.social' });
    expect(res.status).toBe(200);

    const grant = lastTokenGrant();
    expect(grant.canPublish).toBe(true);
  });
});
