// tests/lib/livekit.test.ts
//
// Unit tests for the server-side LiveKit helpers. We mock the livekit-server-sdk
// module so we can verify token claims + room creation logic without hitting
// the network.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

interface FakeAccessToken {
  apiKey?: string;
  apiSecret?: string;
  identity?: string;
  name?: string;
  ttl?: number | string;
  grants: Record<string, unknown>[];
  toJwt: ReturnType<typeof vi.fn>;
  addGrant: (g: Record<string, unknown>) => void;
}

interface AccessTokenOptions {
  identity?: string;
  name?: string;
  ttl?: number | string;
}

interface FakeRoomServiceClient {
  createRoom: ReturnType<typeof vi.fn>;
  listRooms: ReturnType<typeof vi.fn>;
  listParticipants: ReturnType<typeof vi.fn>;
  updateParticipant: ReturnType<typeof vi.fn>;
  sendData: ReturnType<typeof vi.fn>;
}

interface FakeEgressClient {
  stopEgress: ReturnType<typeof vi.fn>;
  startRoomCompositeEgress: ReturnType<typeof vi.fn>;
}

const tokenInstances: FakeAccessToken[] = [];
const roomClients: FakeRoomServiceClient[] = [];
const egressClients: FakeEgressClient[] = [];

vi.mock('livekit-server-sdk', () => {
  function AccessToken(
    this: FakeAccessToken,
    apiKey?: string,
    apiSecret?: string,
    options?: AccessTokenOptions
  ) {
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
    this.identity = options?.identity;
    this.name = options?.name;
    this.ttl = options?.ttl;
    this.grants = [];
    this.toJwt = vi.fn().mockResolvedValue('signed.jwt.token');
    this.addGrant = (grant: Record<string, unknown>): void => {
      this.grants.push(grant);
    };
    tokenInstances.push(this);
  }
  (AccessToken as unknown as {
    prototype: { addGrant: (g: Record<string, unknown>) => void };
  }).prototype.addGrant = function (this: FakeAccessToken, grant: Record<string, unknown>) {
    this.grants.push(grant);
  };

  function RoomServiceClient(this: FakeRoomServiceClient) {
    this.createRoom = vi.fn().mockResolvedValue(undefined);
    // By default every room asked for exists, so the participant lookup
    // reaches listParticipants.
    this.listRooms = vi
      .fn()
      .mockImplementation(async (names?: string[]) => (names ?? []).map((name) => ({ name })));
    this.listParticipants = vi.fn().mockResolvedValue([]);
    this.updateParticipant = vi.fn().mockResolvedValue(undefined);
    this.sendData = vi.fn().mockResolvedValue(undefined);
    roomClients.push(this);
  }

  function EgressClient(this: FakeEgressClient) {
    this.stopEgress = vi.fn().mockResolvedValue(undefined);
    this.startRoomCompositeEgress = vi.fn().mockResolvedValue({ egressId: 'eg-new' });
    egressClients.push(this);
  }

  return {
    AccessToken: AccessToken as unknown as new (
      apiKey?: string,
      apiSecret?: string
    ) => FakeAccessToken,
    RoomServiceClient: RoomServiceClient as unknown as new (
      host: string,
      apiKey?: string,
      apiSecret?: string
    ) => FakeRoomServiceClient,
    EgressClient: EgressClient as unknown as new (
      host: string,
      apiKey?: string,
      apiSecret?: string
    ) => FakeEgressClient,
    EncodedFileOutput: class {
      constructor(init: Record<string, unknown>) {
        Object.assign(this, init);
      }
    },
    EncodedFileType: { MP4: 0 },
    S3Upload: class {},
    DataPacket_Kind: { RELIABLE: 0, LOSSY: 1 },
  };
});

import {
  __resetLiveKitCacheForTests,
  broadcastRoomData,
  createHostToken,
  createRoom,
  generateToken,
  getRoomListenerCheck,
  getRoomListenerIdentities,
  getRoomSpeakerIdentities,
  getRoomParticipantSummary,
  isParticipantConnected,
  muteParticipant,
  ROOM_MAX_PARTICIPANTS,
  setAudienceSubscriptions,
  getLiveKitClient,
  getLiveKitConfig,
  getLiveKitWsUrl,
  getEgressClient,
  LiveKitConfigError,
  roomNameForSpace,
  startRecording,
  stopRecording,
} from '@/lib/livekit';

const ENV_KEYS = [
  'LIVEKIT_URL',
  'LIVEKIT_API_KEY',
  'LIVEKIT_API_SECRET',
] as const;

const originalEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  __resetLiveKitCacheForTests();
  for (const k of ENV_KEYS) originalEnv[k] = process.env[k];
  process.env.LIVEKIT_URL = 'ws://livekit.test:7880';
  process.env.LIVEKIT_API_KEY = 'test-key';
  process.env.LIVEKIT_API_SECRET = 'test-secret-with-enough-length-1234567890';
  tokenInstances.length = 0;
  roomClients.length = 0;
  egressClients.length = 0;
  for (const t of tokenInstances) {
    t.toJwt.mockClear();
  }
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (originalEnv[k] === undefined) delete process.env[k];
    else process.env[k] = originalEnv[k];
  }
});

function lastToken(): FakeAccessToken {
  const t = tokenInstances[tokenInstances.length - 1];
  if (!t) throw new Error('expected an AccessToken instance');
  return t;
}

function lastRoomClient(): FakeRoomServiceClient {
  const c = roomClients[roomClients.length - 1];
  if (!c) throw new Error('expected a RoomServiceClient instance');
  return c;
}

describe('getLiveKitConfig', () => {
  it('throws when LIVEKIT_URL is missing', () => {
    __resetLiveKitCacheForTests();
    delete process.env.LIVEKIT_URL;
    expect(() => getLiveKitConfig()).toThrow(LiveKitConfigError);
  });

  it('throws when LIVEKIT_API_KEY is missing', () => {
    __resetLiveKitCacheForTests();
    delete process.env.LIVEKIT_API_KEY;
    expect(() => getLiveKitConfig()).toThrow(LiveKitConfigError);
  });

  it('throws when LIVEKIT_API_SECRET is missing', () => {
    __resetLiveKitCacheForTests();
    delete process.env.LIVEKIT_API_SECRET;
    expect(() => getLiveKitConfig()).toThrow(LiveKitConfigError);
  });

  it('returns the config when all vars are set', () => {
    const cfg = getLiveKitConfig();
    expect(cfg.url).toBe('ws://livekit.test:7880');
    expect(cfg.apiKey).toBe('test-key');
    expect(cfg.apiSecret.length).toBeGreaterThan(0);
  });
});

describe('getLiveKitClient', () => {
  it('returns a RoomServiceClient constructed with env credentials', () => {
    const client = getLiveKitClient();
    expect(client).toBeDefined();
    expect(roomClients).toHaveLength(1);
  });

  it('caches the client across calls', () => {
    const a = getLiveKitClient();
    const b = getLiveKitClient();
    expect(a).toBe(b);
    expect(roomClients).toHaveLength(1);
  });
});

describe('roomNameForSpace', () => {
  it('prefixes the space id with "space-"', () => {
    expect(roomNameForSpace('abc123')).toBe('space-abc123');
  });

  it('sanitises unsafe characters', () => {
    expect(roomNameForSpace('a/b c')).toBe('space-a_b_c');
  });
});

describe('generateToken', () => {
  it('mints a host token with publish + subscribe + data rights', async () => {
    const { token, wsUrl } = await generateToken({
      room: 'space-1',
      identity: 'did:plc:host',
      role: 'host',
      name: 'alice',
    });
    expect(token).toBe('signed.jwt.token');
    expect(wsUrl).toBe('ws://livekit.test:7880');
    expect(tokenInstances).toHaveLength(1);
    const t = lastToken();
    expect(t.identity).toBe('did:plc:host');
    expect(t.name).toBe('alice');
    expect(t.grants).toHaveLength(1);
    expect(t.grants[0]).toMatchObject({
      roomJoin: true,
      room: 'space-1',
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });
  });

  it('mints a speaker token with the same subscribe-only rights as audience (issue #540)', async () => {
    // A speaker token is minted by acceptStageInvite and the join route's
    // seated-speaker reconnect branch, and can be kept and reconnected on
    // for up to an hour. Publish rights must come only from the server's
    // live updateParticipant call, never baked into the token itself, or a
    // removed speaker's kept token would still open the mic on reconnect.
    await generateToken({
      room: 'space-1',
      identity: 'did:plc:speaker',
      role: 'speaker',
    });
    const t = lastToken();
    expect(t.grants[0]).toMatchObject({
      canPublish: false,
      canSubscribe: true,
      canPublishData: false,
    });
  });

  it('mints an audience token with subscribe-only rights', async () => {
    await generateToken({
      room: 'space-1',
      identity: 'did:plc:listener',
      role: 'audience',
    });
    const t = lastToken();
    expect(t.grants[0]).toMatchObject({
      roomJoin: true,
      room: 'space-1',
      canPublish: false,
      canSubscribe: true,
      canPublishData: false,
    });
  });

  it('rejects empty room name', async () => {
    await expect(
      generateToken({ room: '', identity: 'x', role: 'host' })
    ).rejects.toBeInstanceOf(LiveKitConfigError);
  });

  it('rejects empty identity', async () => {
    await expect(
      generateToken({ room: 'space-1', identity: '', role: 'host' })
    ).rejects.toBeInstanceOf(LiveKitConfigError);
  });
});

describe('createRoom', () => {
  it('creates the room with sensible defaults', async () => {
    await createRoom('abc123');
    const c = lastRoomClient();
    expect(c.createRoom).toHaveBeenCalledTimes(1);
    expect(c.createRoom).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'space-abc123' })
    );
  });

  it('sets maxParticipants comfortably above the default listener cap (issue #476)', async () => {
    await createRoom('abc123');
    const c = lastRoomClient();
    expect(c.createRoom).toHaveBeenCalledWith(
      expect.objectContaining({ maxParticipants: ROOM_MAX_PARTICIPANTS })
    );
  });

  it('treats "already exists" errors as success', async () => {
    __resetLiveKitCacheForTests();
    tokenInstances.length = 0;
    roomClients.length = 0;
    (getLiveKitClient().createRoom as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      Object.assign(new Error('already exists'), { code: 'already_exists' })
    );
    await expect(createRoom('abc123')).resolves.toBeUndefined();
  });

  it('rethrows unexpected errors', async () => {
    __resetLiveKitCacheForTests();
    tokenInstances.length = 0;
    roomClients.length = 0;
    (getLiveKitClient().createRoom as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('boom'));
    await expect(createRoom('abc123')).rejects.toThrow('boom');
  });
});

describe('stopRecording (issue #721)', () => {
  it('returns true once stopEgress succeeds', async () => {
    await expect(stopRecording('eg1')).resolves.toBe(true);
    expect(getEgressClient().stopEgress).toHaveBeenCalledWith('eg1');
  });

  it('returns true when the egress already ended (twirp not_found)', async () => {
    (getEgressClient().stopEgress as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      Object.assign(new Error('egress does not exist'), { code: 'not_found' })
    );
    await expect(stopRecording('eg1')).resolves.toBe(true);
  });

  it('returns false for a genuine stop failure, leaving the egress possibly still running', async () => {
    (getEgressClient().stopEgress as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('deadline exceeded')
    );
    await expect(stopRecording('eg1')).resolves.toBe(false);
  });

  it('returns false without calling LiveKit for an empty egress id', async () => {
    await expect(stopRecording('')).resolves.toBe(false);
    expect(getEgressClient().stopEgress).not.toHaveBeenCalled();
  });

  it('returns false for a bare 404 or "not found" message without the twirp not_found code', async () => {
    // A proxy/LB in front of LiveKit can answer its own 404 with the egress
    // still running — only the twirp `code` is LiveKit's own signal that
    // the egress is actually gone (security review round 1, issue #721).
    (getEgressClient().stopEgress as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      Object.assign(new Error('Not Found'), { status: 404 })
    );
    await expect(stopRecording('eg1')).resolves.toBe(false);
  });
});

describe('getLiveKitWsUrl', () => {
  it('returns the configured ws URL', () => {
    expect(getLiveKitWsUrl()).toBe('ws://livekit.test:7880');
  });
});

describe('createHostToken', () => {
  it('returns a populated token, wsUrl, roomName, and identity', async () => {
    const result = await createHostToken('abc123', {
      did: 'did:plc:host',
      handle: 'alice.bsky.social',
    });
    expect(result.token).toBeTruthy();
    expect(typeof result.token).toBe('string');
    expect(result.token.length).toBeGreaterThan(0);
    expect(result.wsUrl).toBe('ws://livekit.test:7880');
    expect(result.roomName).toBeTruthy();
    expect(result.identity).toBeTruthy();
  });

  it('uses roomNameForSpace to derive the LiveKit room name', async () => {
    const spaceId = 'xyz789';
    const result = await createHostToken(spaceId, {
      did: 'did:plc:host',
      handle: 'alice.bsky.social',
    });
    expect(result.roomName).toBe(roomNameForSpace(spaceId));
  });

  it('sets identity to the user did', async () => {
    const result = await createHostToken('abc123', {
      did: 'did:plc:host',
      handle: 'alice.bsky.social',
    });
    expect(result.identity).toBe('did:plc:host');
  });

  it('creates the room and mints a host-scoped JWT', async () => {
    await createHostToken('abc123', {
      did: 'did:plc:host',
      handle: 'alice.bsky.social',
    });
    // room should have been created
    expect(roomClients.length).toBeGreaterThan(0);
    const client = lastRoomClient();
    expect(client.createRoom).toHaveBeenCalledTimes(1);
    expect(client.createRoom).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'space-abc123' })
    );
    // token should have been minted with host role and matching identity
    expect(tokenInstances).toHaveLength(1);
    const t = lastToken();
    expect(t.identity).toBe('did:plc:host');
    expect(t.name).toBe('alice.bsky.social');
    expect(t.grants).toHaveLength(1);
    expect(t.grants[0]).toMatchObject({
      roomJoin: true,
      room: 'space-abc123',
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });
  });
});

describe('generateToken canSubscribe override', () => {
  it('audience tokens can be minted without the subscribe grant (off air)', async () => {
    await generateToken({
      room: 'space-x',
      identity: 'did:plc:listener',
      role: 'audience',
      canSubscribe: false,
    });
    expect(lastToken().grants[0]).toMatchObject({
      canPublish: false,
      canSubscribe: false,
    });
  });

  it('defaults to the role grant when no override is given', async () => {
    await generateToken({ room: 'space-x', identity: 'did:plc:listener', role: 'audience' });
    expect(lastToken().grants[0]).toMatchObject({ canSubscribe: true });
  });
});

describe('getRoomParticipantSummary', () => {
  it('does not count a listener with no permission info as a speaker', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listParticipants.mockResolvedValueOnce([
      { identity: 'did:plc:host', permission: { canPublish: true, canSubscribe: true } },
      { identity: 'did:plc:listener' },
    ]);
    const summary = await getRoomParticipantSummary('space-x');
    expect(summary).toEqual({ speakers: 1, listeners: 1 });
  });

  it('reads a room LiveKit no longer has as empty, without listing participants', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listRooms.mockResolvedValueOnce([]);
    const summary = await getRoomParticipantSummary('space-closed');
    expect(summary).toEqual({ speakers: 0, listeners: 0 });
    expect(client.listParticipants).not.toHaveBeenCalled();
  });

  it('reads a not_found answer as an empty room', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listParticipants.mockRejectedValueOnce(
      Object.assign(new Error('requested room does not exist'), { code: 'not_found', status: 404 })
    );
    const summary = await getRoomParticipantSummary('space-x');
    expect(summary).toEqual({ speakers: 0, listeners: 0 });
  });

  it('returns null (fail safe) on any other LiveKit error', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listRooms.mockRejectedValueOnce(
      Object.assign(new Error('invalid token'), { code: 'unauthenticated', status: 401 })
    );
    const summary = await getRoomParticipantSummary('space-x');
    expect(summary).toBeNull();
  });
});

describe('getRoomListenerCheck', () => {
  it('counts only listen-only participants and flags a matching identity', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listParticipants.mockResolvedValueOnce([
      { identity: 'did:plc:host', permission: { canPublish: true, canSubscribe: true } },
      { identity: 'did:plc:a', permission: { canPublish: false, canSubscribe: true } },
      { identity: 'did:plc:b', permission: { canPublish: false, canSubscribe: true } },
    ]);
    const check = await getRoomListenerCheck('space-x', 'did:plc:a');
    expect(check).toEqual({ listenerCount: 2, alreadyPresent: true });
  });

  it('is not present when the identity is not in the room', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listParticipants.mockResolvedValueOnce([
      { identity: 'did:plc:a', permission: { canPublish: false, canSubscribe: true } },
    ]);
    const check = await getRoomListenerCheck('space-x', 'did:plc:new');
    expect(check).toEqual({ listenerCount: 1, alreadyPresent: false });
  });

  it('reads a room LiveKit no longer has as empty, without listing participants', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listRooms.mockResolvedValueOnce([]);
    const check = await getRoomListenerCheck('space-closed', 'did:plc:a');
    expect(check).toEqual({ listenerCount: 0, alreadyPresent: false });
    expect(client.listParticipants).not.toHaveBeenCalled();
  });

  it('reads a not_found answer as an empty room', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listParticipants.mockRejectedValueOnce(
      Object.assign(new Error('requested room does not exist'), { code: 'not_found', status: 404 })
    );
    const check = await getRoomListenerCheck('space-x', 'did:plc:a');
    expect(check).toEqual({ listenerCount: 0, alreadyPresent: false });
  });

  it('returns null (fail open) on any other LiveKit error', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listRooms.mockRejectedValueOnce(
      Object.assign(new Error('invalid token'), { code: 'unauthenticated', status: 401 })
    );
    const check = await getRoomListenerCheck('space-x', 'did:plc:a');
    expect(check).toBeNull();
  });
});

describe('getRoomListenerIdentities (issue #480)', () => {
  it('returns listener identities, excluding a confirmed speaker', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listParticipants.mockResolvedValueOnce([
      { identity: 'did:plc:host', permission: { canPublish: true, canSubscribe: true } },
      { identity: 'did:plc:a', permission: { canPublish: false, canSubscribe: true } },
      { identity: 'anon:guest-1', permission: { canPublish: false, canSubscribe: true } },
    ]);
    const identities = await getRoomListenerIdentities('space-x');
    expect(identities).toEqual(['did:plc:a', 'anon:guest-1']);
  });

  it('leaves out a participant with no permission info yet, not treating it as a listener', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listParticipants.mockResolvedValueOnce([
      { identity: 'did:plc:a', permission: { canPublish: false, canSubscribe: true } },
      { identity: 'did:plc:just-joined' },
    ]);
    const identities = await getRoomListenerIdentities('space-x');
    expect(identities).toEqual(['did:plc:a']);
  });

  it('reads a room LiveKit no longer has as empty, without listing participants', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listRooms.mockResolvedValueOnce([]);
    const identities = await getRoomListenerIdentities('space-closed');
    expect(identities).toEqual([]);
    expect(client.listParticipants).not.toHaveBeenCalled();
  });

  it('reads a not_found answer as an empty room', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listParticipants.mockRejectedValueOnce(
      Object.assign(new Error('requested room does not exist'), { code: 'not_found', status: 404 })
    );
    const identities = await getRoomListenerIdentities('space-x');
    expect(identities).toEqual([]);
  });

  it('returns null (fail safe) on any other LiveKit error', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listRooms.mockRejectedValueOnce(
      Object.assign(new Error('invalid token'), { code: 'unauthenticated', status: 401 })
    );
    const identities = await getRoomListenerIdentities('space-x');
    expect(identities).toBeNull();
  });
});

describe('getRoomSpeakerIdentities (issue #539)', () => {
  it('returns speaker and host identities, excluding the audience', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listParticipants.mockResolvedValueOnce([
      { identity: 'did:plc:host', permission: { canPublish: true, canSubscribe: true } },
      { identity: 'did:plc:cohost', permission: { canPublish: true, canSubscribe: true } },
      { identity: 'did:plc:a', permission: { canPublish: false, canSubscribe: true } },
      { identity: 'anon:guest-1', permission: { canPublish: false, canSubscribe: true } },
    ]);
    const identities = await getRoomSpeakerIdentities('space-x');
    expect(identities).toEqual(['did:plc:host', 'did:plc:cohost']);
  });

  it('leaves out a participant with no permission info yet, not treating it as a speaker', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listParticipants.mockResolvedValueOnce([
      { identity: 'did:plc:host', permission: { canPublish: true, canSubscribe: true } },
      { identity: 'did:plc:just-joined' },
    ]);
    const identities = await getRoomSpeakerIdentities('space-x');
    expect(identities).toEqual(['did:plc:host']);
  });

  it('reads a room LiveKit no longer has as empty, without listing participants', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listRooms.mockResolvedValueOnce([]);
    const identities = await getRoomSpeakerIdentities('space-closed');
    expect(identities).toEqual([]);
    expect(client.listParticipants).not.toHaveBeenCalled();
  });

  it('reads a not_found answer as an empty room', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listParticipants.mockRejectedValueOnce(
      Object.assign(new Error('requested room does not exist'), { code: 'not_found', status: 404 })
    );
    const identities = await getRoomSpeakerIdentities('space-x');
    expect(identities).toEqual([]);
  });

  it('returns null (fail safe) on any other LiveKit error', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listRooms.mockRejectedValueOnce(
      Object.assign(new Error('invalid token'), { code: 'unauthenticated', status: 401 })
    );
    const identities = await getRoomSpeakerIdentities('space-x');
    expect(identities).toBeNull();
  });
});

describe('isParticipantConnected (issue #592)', () => {
  it('is true when the identity holds a connection in the room', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listParticipants.mockResolvedValueOnce([
      { identity: 'did:plc:host', permission: { canPublish: true, canSubscribe: true } },
      { identity: 'did:plc:a', permission: { canPublish: false, canSubscribe: true } },
    ]);
    expect(await isParticipantConnected('space-x', 'did:plc:a')).toBe(true);
  });

  it('is false when the identity is not in the room', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listParticipants.mockResolvedValueOnce([
      { identity: 'did:plc:host', permission: { canPublish: true, canSubscribe: true } },
    ]);
    expect(await isParticipantConnected('space-x', 'did:plc:a')).toBe(false);
  });

  it('reads a room LiveKit no longer has as empty, without listing participants', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listRooms.mockResolvedValueOnce([]);
    expect(await isParticipantConnected('space-closed', 'did:plc:a')).toBe(false);
    expect(client.listParticipants).not.toHaveBeenCalled();
  });

  it('reads a not_found answer as not connected', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listParticipants.mockRejectedValueOnce(
      Object.assign(new Error('requested room does not exist'), { code: 'not_found', status: 404 })
    );
    expect(await isParticipantConnected('space-x', 'did:plc:a')).toBe(false);
  });

  it('returns null (fail safe) on any other LiveKit error', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listRooms.mockRejectedValueOnce(
      Object.assign(new Error('invalid token'), { code: 'unauthenticated', status: 401 })
    );
    expect(await isParticipantConnected('space-x', 'did:plc:a')).toBeNull();
  });
});

describe('setAudienceSubscriptions', () => {
  it('updates only listeners whose subscribe flag differs', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listParticipants.mockResolvedValueOnce([
      { identity: 'did:plc:host', permission: { canPublish: true, canSubscribe: true } },
      { identity: 'did:plc:a', permission: { canPublish: false, canSubscribe: false } },
      { identity: 'anon:1', permission: { canPublish: false, canSubscribe: false } },
      { identity: 'did:plc:already', permission: { canPublish: false, canSubscribe: true } },
    ]);
    const updated = await setAudienceSubscriptions('space-x', true);
    expect(updated).toBe(2);
    expect(client.updateParticipant).toHaveBeenCalledTimes(2);
    expect(client.updateParticipant).toHaveBeenCalledWith('space-x', 'did:plc:a', undefined, {
      canPublish: false,
      canSubscribe: true,
      canPublishData: false,
    });
    expect(client.updateParticipant).not.toHaveBeenCalledWith(
      'space-x',
      'did:plc:host',
      expect.anything(),
      expect.anything()
    );
  });

  it('leaves a participant with no permission info untouched', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listParticipants.mockResolvedValueOnce([{ identity: 'did:plc:unsynced' }]);
    const updated = await setAudienceSubscriptions('space-x', true);
    expect(updated).toBe(0);
    expect(client.updateParticipant).not.toHaveBeenCalled();
  });

  it('returns -1 when LiveKit cannot be reached', async () => {
    getLiveKitClient();
    lastRoomClient().listParticipants.mockRejectedValueOnce(new Error('down'));
    expect(await setAudienceSubscriptions('space-x', false)).toBe(-1);
  });

  it('keeps going when one participant update fails', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    client.listParticipants.mockResolvedValueOnce([
      { identity: 'did:plc:a', permission: { canPublish: false, canSubscribe: true } },
      { identity: 'did:plc:b', permission: { canPublish: false, canSubscribe: true } },
    ]);
    client.updateParticipant.mockRejectedValueOnce(new Error('gone'));
    expect(await setAudienceSubscriptions('space-x', false)).toBe(1);
  });
});

describe('muteParticipant', () => {
  it('defaults canSubscribe to true (muting a speaker never deafens them)', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    const ok = await muteParticipant('space-x', 'did:plc:a', true);
    expect(ok).toBe(true);
    expect(client.updateParticipant).toHaveBeenCalledWith('space-x', 'did:plc:a', undefined, {
      canPublish: false,
      canSubscribe: true,
      canPublishData: false,
    });
  });

  it('honours an explicit canSubscribe override when revoking stage membership', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    // A speaker demoted to audience during the pre-show hold must not keep
    // hearing host-only audio a regular off-air listener can't.
    await muteParticipant('space-x', 'did:plc:a', true, false);
    expect(client.updateParticipant).toHaveBeenCalledWith('space-x', 'did:plc:a', undefined, {
      canPublish: false,
      canSubscribe: false,
      canPublishData: false,
    });
  });
});

describe('broadcastRoomData', () => {
  it('publishes a packet the room can actually decode', async () => {
    getLiveKitClient();
    const client = lastRoomClient();
    // livekit-server-sdk serialises its third argument as
    // livekit.SendDataRequest.kind: anything but the packet kind there is a
    // publish that never leaves the server.
    client.sendData.mockImplementation(async (_room, _data, kind) => {
      if (typeof kind !== 'number') {
        throw new Error('cannot encode field livekit.SendDataRequest.kind to JSON');
      }
    });

    const ok = await broadcastRoomData(
      'space-x',
      { type: 'reaction', spaceId: 'sp1', did: 'did:plc:a', emoji: '🎧' },
      ['did:plc:b']
    );

    const [room, data, kind] = client.sendData.mock.calls[0] as unknown as [
      string,
      Uint8Array,
      unknown,
    ];
    expect(typeof kind).toBe('number');
    expect(room).toBe('space-x');
    expect(JSON.parse(new TextDecoder().decode(data))).toMatchObject({
      type: 'reaction',
      did: 'did:plc:a',
    });
    // One publish, addressed to the target identity alone.
    expect(client.sendData).toHaveBeenCalledTimes(1);
    expect(client.sendData.mock.calls[0][3]).toMatchObject({
      destinationIdentities: ['did:plc:b'],
    });
    expect(ok).toBe(true);
  });

  it('returns false when the SDK call fails', async () => {
    getLiveKitClient();
    lastRoomClient().sendData.mockRejectedValue(new Error('nope'));
    expect(await broadcastRoomData('space-x', { type: 'x' })).toBe(false);
  });
});

describe('startRecording', () => {
  const S3_KEYS = ['S3_ENDPOINT'] as const;
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of S3_KEYS) saved[k] = process.env[k];
    process.env.S3_ENDPOINT = 'https://r2.test';
  });
  afterEach(() => {
    for (const k of S3_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('starts an audio-only room composite with no layout', async () => {
    await expect(startRecording('space-1', { filepath: 'r/k.mp4' })).resolves.toEqual({
      egressId: 'eg-new',
    });
    expect(getEgressClient().startRoomCompositeEgress).toHaveBeenCalledWith(
      'space-1',
      expect.objectContaining({
        filepath: 'r/k.mp4',
        output: expect.objectContaining({ case: 's3' }),
      }),
      { audioOnly: true }
    );
  });

  it('returns null and logs the reason when LiveKit refuses the egress', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    (getEgressClient().startRoomCompositeEgress as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('egress limit reached')
    );
    await expect(startRecording('space-1')).resolves.toBeNull();
    expect(warn.mock.calls.flat().join(' ')).toContain('livekit.start_recording.failed');
    warn.mockRestore();
  });

  it('returns null without calling LiveKit when storage is not configured', async () => {
    delete process.env.S3_ENDPOINT;
    await expect(startRecording('space-1')).resolves.toBeNull();
    expect(getEgressClient().startRoomCompositeEgress).not.toHaveBeenCalled();
  });
});
