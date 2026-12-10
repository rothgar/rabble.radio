// tests/lib/stage.test.ts
//
// Unit tests for the stage service. Mocks LiveKit and spaces modules so we
// can focus on permission checks, in-memory state, and token re-issuance.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockGetLiveKitClient,
  mockGenerateToken,
  mockMuteParticipant,
  mockRemoveParticipant,
  mockBroadcastRoomData,
  mockIsParticipantConnected,
  mockGetSpaceById,
  mockGetSpaceBySlug,
  mockClaimHostSpace,
  mockPushHostFollowersOnAir,
  mockLimitsFor,
  mockListenLimitStatusFor,
  mockPlanBadgeFor,
  mockRecordPlanLimitEvent,
  mockGetOpenSession,
  mockClaimCoHostWeeklySlot,
} = vi.hoisted(() => ({
  mockGetLiveKitClient: vi.fn(),
  mockGenerateToken: vi.fn(),
  mockMuteParticipant: vi.fn(async () => true),
  mockRemoveParticipant: vi.fn(async () => undefined),
  mockBroadcastRoomData: vi.fn(async () => true),
  mockIsParticipantConnected: vi.fn(async () => true),
  mockGetSpaceById: vi.fn(),
  mockGetSpaceBySlug: vi.fn(),
  mockClaimHostSpace: vi.fn(),
  mockPushHostFollowersOnAir: vi.fn(async () => ({ users: 0, delivered: 0 })),
  mockLimitsFor: vi.fn(async () => ({ maxStageSize: null as number | null, plan: 'free' as string })),
  // No open airing by default: mayHostAiring then treats an accepted
  // co-host as able to host without taking a (chargeable) claim.
  mockGetOpenSession: vi.fn(async () => null as { startedAt: Date } | null),
  mockClaimCoHostWeeklySlot: vi.fn(async () => ({ charged: true, overLimit: false })),
  mockListenLimitStatusFor: vi.fn(async () => ({
    limitSeconds: null as number | null,
    secondsUsed: 0,
    secondsLeft: null as number | null,
    overLimit: false,
    overBySeconds: 0,
    resetsAt: null as Date | null,
  })),
  mockPlanBadgeFor: vi.fn(async () => 'producer' as 'dj' | 'producer' | null),
  mockRecordPlanLimitEvent: vi.fn(async () => undefined),
}));

vi.mock('@/lib/metrics', () => ({
  startShowSession: vi.fn(async () => undefined),
  endShowSession: vi.fn(async () => undefined),
  recordJoin: vi.fn(async () => undefined),
  recordLeave: vi.fn(async () => undefined),
  recordStageChange: vi.fn(async () => undefined),
  getOpenSession: mockGetOpenSession,
}));

vi.mock('@/lib/weekly-show-limit', () => ({
  claimCoHostWeeklySlot: mockClaimCoHostWeeklySlot,
}));

vi.mock('@/lib/push', () => ({
  pushHostFollowersOnAir: mockPushHostFollowersOnAir,
}));

vi.mock('@/lib/plans', () => ({
  limitsFor: mockLimitsFor,
  planBadgeFor: mockPlanBadgeFor,
}));

vi.mock('@/lib/listen-limit', () => ({
  BACKSTOP_GRACE_SECONDS: 5 * 60,
  listenLimitStatusFor: mockListenLimitStatusFor,
  ttlSecondsFor: (secondsLeft: number) => Math.min(60 * 60, secondsLeft + 5 * 60),
}));

vi.mock('@/lib/plan-limit-events', () => ({
  recordPlanLimitEvent: mockRecordPlanLimitEvent,
}));

const { mockPublishBlockRecord } = vi.hoisted(() => ({
  mockPublishBlockRecord: vi.fn(
    async (): Promise<{ ok: boolean; uri?: string; error?: string }> => ({
      ok: true,
      uri: 'at://did:plc:host123/app.bsky.graph.block/did_plc_listener',
    })
  ),
}));

vi.mock('@/lib/atproto', () => ({
  publishBlockRecord: mockPublishBlockRecord,
}));

// In-memory stand-in for the D1 tables that hold stage state.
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
    update: async ({ where, data }: { where: Row; data: Row }) => {
      const existing = tables[table].find((r) => matches(r, keyOf(table, where)));
      if (existing) Object.assign(existing, data);
      return existing;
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
  // Fakes the two conditional-insert `$executeRaw` calls stage.ts uses to
  // close the invite/accept cap race (issue #485 security audit): the count
  // and the write must happen as one "statement" here too, or the race the
  // production code closes would silently reopen in these tests.
  const executeRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join('?');
    if (sql.includes('INTO "StageSpeaker"')) {
      // acceptStageInvite's conditional seat insert (issue #833): the seat is
      // only written while the invite still exists, and (for capped shows)
      // only under the cap. Route on the INSERT target, not on a bare
      // "StageSpeaker" substring, because the invite-exists subquery in the
      // WHERE clause also names "StageInvite".
      const spaceId = values[0] as string;
      const identity = values[1] as string;
      if (
        !tables.stageInvite.some(
          (r) => r.spaceId === spaceId && r.targetIdentity === identity
        )
      ) {
        return 0;
      }
      // The capped variant carries the cap as its 4th bind value; the uncapped
      // variant binds the target DID there instead, so a number means "capped".
      const cap = values[3];
      if (typeof cap === 'number') {
        const count = tables.stageSpeaker.filter((r) => r.spaceId === spaceId).length;
        if (count >= cap) return 0;
      }
      if (!tables.stageSpeaker.some((r) => r.spaceId === spaceId && r.identity === identity)) {
        tables.stageSpeaker.push({ spaceId, identity });
      }
      return 1;
    }
    if (sql.includes('INTO "StageInvite"')) {
      const [spaceId, targetIdentity, hostDid, roomName, , , cap] = values as [
        string,
        string,
        string,
        string,
        string,
        string,
        number,
      ];
      const speakerCount = tables.stageSpeaker.filter((r) => r.spaceId === spaceId).length;
      const inviteCount = tables.stageInvite.filter((r) => r.spaceId === spaceId).length;
      if (speakerCount + inviteCount >= cap) return 0;
      if (!tables.stageInvite.some((r) => r.spaceId === spaceId && r.targetIdentity === targetIdentity)) {
        tables.stageInvite.push({ spaceId, targetIdentity, hostDid, roomName, createdAt: new Date() });
      }
      return 1;
    }
    throw new Error(`unhandled $executeRaw in fake db: ${sql}`);
  };
  // Fakes clearStageForSpace's `DELETE ... RETURNING "identity"` (security
  // audit, issue #549): delete and return, in one step, same as D1/SQLite's
  // own RETURNING clause.
  const queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join('?');
    if (sql.includes('DELETE FROM "StageSpeaker"') && sql.includes('RETURNING "identity"')) {
      const [spaceId] = values as [string];
      const removed = tables.stageSpeaker.filter((r) => r.spaceId === spaceId);
      tables.stageSpeaker = tables.stageSpeaker.filter((r) => r.spaceId !== spaceId);
      return removed.map((r) => ({ identity: r.identity }));
    }
    throw new Error(`unhandled $queryRaw in fake db: ${sql}`);
  };
  return {
    prisma: {
      stageInvite: model('stageInvite'),
      stageSpeaker: model('stageSpeaker'),
      stageBlock: model('stageBlock'),
      // Co-host rows (issue #682). Tests seed accepted co-hosts here to
      // exercise the co-host branches of requireHost / stageOccupancy; with
      // no rows seeded only the owner passes requireHost, as before.
      showHost: model('showHost'),
      // Space rows (issue #795): removeCoHost reads the space's isLive flag to
      // revoke a removed co-host's live grant. Seeded rows are looked up by id.
      space: {
        findUnique: async ({ where }: { where: { id: string } }) =>
          tables.space.find((r) => r.id === where.id) ?? null,
      },
      $executeRaw: executeRaw,
      $queryRaw: queryRaw,
    },
    reset: () => {
      for (const t of Object.keys(tables)) tables[t] = [];
    },
    seedSpace: (row: Row) => {
      tables.space.push(row);
    },
  };
});

vi.mock('@/lib/db', () => ({ prisma: fakeDb.prisma }));

vi.mock('@/lib/livekit', () => ({
  getLiveKitClient: mockGetLiveKitClient,
  generateToken: mockGenerateToken,
  muteParticipant: mockMuteParticipant,
  removeParticipant: mockRemoveParticipant,
  broadcastRoomData: mockBroadcastRoomData,
  isParticipantConnected: mockIsParticipantConnected,
  roomNameForSpace: (id: string) => `space-${id}`,
}));

const { FakeClaimHostError } = vi.hoisted(() => {
  class FakeClaimHostError extends Error {
    code: 'not_found' | 'already_claimed' | 'not_claimable';
    constructor(code: 'not_found' | 'already_claimed' | 'not_claimable', message: string) {
      super(message);
      this.name = 'ClaimHostError';
      this.code = code;
    }
  }
  return { FakeClaimHostError };
});

vi.mock('@/lib/spaces', () => ({
  getSpaceById: mockGetSpaceById,
  getSpaceBySlug: mockGetSpaceBySlug,
  claimHost: mockClaimHostSpace,
  ClaimHostError: FakeClaimHostError,
  toPublicHost: (
    host: {
      did: string;
      handle: string;
      displayName?: string | null;
      avatarUrl?: string | null;
      firstTipAt?: Date | null;
    },
    planBadge: 'dj' | 'producer' | null
  ) => ({
    did: host.did,
    handle: host.handle,
    displayName: host.displayName ?? null,
    avatarUrl: host.avatarUrl ?? null,
    planBadge,
    isSupporter: Boolean(host.firstTipAt),
    isSystem: false,
  }),
}));

function makeSpace(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sp1',
    slug: 'my-room-abc12345',
    title: 'My room',
    description: null,
    hostId: 'did:plc:host123',
    // The Space.audience column is NOT NULL with a "public" default; carry
    // it so audience-gated code under test sees a realistic row.
    audience: 'public',
    isLive: false,
    createdAt: new Date('2025-01-02T00:00:00Z'),
    updatedAt: new Date('2025-01-02T00:00:00Z'),
    host: {
      did: 'did:plc:host123',
      handle: 'alice.bsky.social',
      displayName: 'Alice',
      avatarUrl: null,
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  // LiveKit client is unreachable for these tests — we exercise the
  // best-effort path which gracefully degrades.
  mockGetLiveKitClient.mockImplementation(() => {
    throw new Error('not configured');
  });
  mockGenerateToken.mockResolvedValue({
    token: 'jwt.signed',
    wsUrl: 'ws://livekit:7880',
  });
  mockGetSpaceById.mockImplementation(async (id: string) => makeSpace({ id }));
  mockGetSpaceBySlug.mockResolvedValue(null);
  // No stage cap unless a test says otherwise (issue #485).
  mockLimitsFor.mockResolvedValue({ maxStageSize: null, plan: 'free' });
  // Unlimited weekly listen allowance unless a test says otherwise (issue #580).
  mockListenLimitStatusFor.mockResolvedValue({
    limitSeconds: null,
    secondsUsed: 0,
    secondsLeft: null,
    overLimit: false,
    overBySeconds: 0,
    resetsAt: null,
  });
  // No airing is open and a co-host's weekly claim succeeds unless a test
  // says otherwise (issue #682 audit: mayHostAiring).
  mockGetOpenSession.mockResolvedValue(null);
  mockClaimCoHostWeeklySlot.mockResolvedValue({ charged: true, overLimit: false });
});

/** Seeds an active speaker straight into the fake D1 table, for stage-cap tests. */
async function seedSpeaker(identity: string, spaceId = 'sp1'): Promise<void> {
  await fakeDb.prisma.stageSpeaker.upsert({
    where: { spaceId_identity: { spaceId, identity } },
    create: { spaceId, identity },
    update: {},
  });
}

describe('inviteToStage', () => {
  it('records a pending invite and notifies only the target, without promoting them', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();

    const result = await stage.inviteToStage({
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      targetIdentity: 'did:plc:listener',
    });
    expect(result.ok).toBe(true);
    // Nothing changes for them until they accept or decline.
    expect(await stage.listActiveSpeakers('sp1')).not.toContain('did:plc:listener');
    expect(mockMuteParticipant).not.toHaveBeenCalled();
    const invite = await stage.getPendingInvite('sp1', 'did:plc:listener');
    expect(invite).toMatchObject({ hostDid: 'did:plc:host123', targetIdentity: 'did:plc:listener' });
    expect(mockBroadcastRoomData).toHaveBeenCalledWith(
      'space-sp1',
      expect.objectContaining({ type: 'stage_invite', identity: 'did:plc:listener' }),
      ['did:plc:listener']
    );
  });

  it('refuses to invite an identity the host has blocked', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    await stage.blockFromSpace({
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      targetIdentity: 'did:plc:listener',
    });
    await expect(
      stage.inviteToStage({
        spaceId: 'sp1',
        hostDid: 'did:plc:host123',
        targetIdentity: 'did:plc:listener',
      })
    ).rejects.toMatchObject({ code: 'blocked', status: 403 });
    expect(await stage.getPendingInvite('sp1', 'did:plc:listener')).toBeNull();
  });

  it('throws 403 when the caller is not the host', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();

    await expect(
      stage.inviteToStage({
        spaceId: 'sp1',
        hostDid: 'did:plc:not-host',
        targetIdentity: 'did:plc:listener',
      })
    ).rejects.toMatchObject({ code: 'forbidden', status: 403 });
  });

  it('throws 404 when the space does not exist', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    mockGetSpaceById.mockResolvedValueOnce(null);
    mockGetSpaceBySlug.mockResolvedValueOnce(null);

    await expect(
      stage.inviteToStage({
        spaceId: 'missing',
        hostDid: 'did:plc:host123',
        targetIdentity: 'did:plc:listener',
      })
    ).rejects.toMatchObject({ code: 'not_found', status: 404 });
  });

  it('throws 400 when targetIdentity is missing', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();

    await expect(
      stage.inviteToStage({
        spaceId: 'sp1',
        hostDid: 'did:plc:host123',
        targetIdentity: '',
      })
    ).rejects.toMatchObject({ code: 'validation_error', status: 400 });
  });
});

describe('inviteToStage stage size cap (issue #485)', () => {
  it('refuses with 409 stage_full once the host, speakers and pending invites reach the limit, and records it (issue #727)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    mockLimitsFor.mockResolvedValue({ maxStageSize: 3, plan: 'free' });
    // Host (1) + two speakers already on stage (2) = 3, the Free cap.
    await seedSpeaker('did:plc:speaker1');
    await seedSpeaker('did:plc:speaker2');

    await expect(
      stage.inviteToStage({
        spaceId: 'sp1',
        hostDid: 'did:plc:host123',
        targetIdentity: 'did:plc:listener',
      })
    ).rejects.toMatchObject({ code: 'stage_full', status: 409, extra: { limit: 3 } });
    expect(await stage.getPendingInvite('sp1', 'did:plc:listener')).toBeNull();
    expect(mockBroadcastRoomData).not.toHaveBeenCalled();
    expect(mockRecordPlanLimitEvent).toHaveBeenCalledWith({
      kind: 'stage_cap',
      subjectDid: 'did:plc:host123',
      plan: 'free',
      spaceId: 'sp1',
    });
  });

  it('counts pending invites toward the cap, not just active speakers, and records exactly one refusal (issue #727)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    mockLimitsFor.mockResolvedValue({ maxStageSize: 2, plan: 'free' });
    // Host (1) + one pending invite (1) = 2, the cap — a second invite is refused.
    await seedPendingInvite({ targetIdentity: 'did:plc:other' });

    await expect(
      stage.inviteToStage({
        spaceId: 'sp1',
        hostDid: 'did:plc:host123',
        targetIdentity: 'did:plc:listener',
      })
    ).rejects.toMatchObject({ code: 'stage_full', status: 409 });
    // Only one of the early occupancy check and the atomic insert's own
    // count can fire per call -- whichever catches it first stops the
    // function there -- so exactly one event is recorded, not two.
    expect(mockRecordPlanLimitEvent).toHaveBeenCalledTimes(1);
    expect(mockRecordPlanLimitEvent).toHaveBeenCalledWith({
      kind: 'stage_cap',
      subjectDid: 'did:plc:host123',
      plan: 'free',
      spaceId: 'sp1',
    });
  });

  it('allows an invite below the cap', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    mockLimitsFor.mockResolvedValue({ maxStageSize: 3, plan: 'free' });
    await seedSpeaker('did:plc:speaker1');

    const result = await stage.inviteToStage({
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      targetIdentity: 'did:plc:listener',
    });
    expect(result.ok).toBe(true);
  });

  it('re-invites an identity that already has a pending invite without recounting it against the cap', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    mockLimitsFor.mockResolvedValue({ maxStageSize: 1, plan: 'free' });
    await seedPendingInvite({ targetIdentity: 'did:plc:listener' });

    const result = await stage.inviteToStage({
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      targetIdentity: 'did:plc:listener',
    });
    expect(result.ok).toBe(true);
  });

  it('never refuses when the plan has no stage cap (an admin host)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    mockLimitsFor.mockResolvedValue({ maxStageSize: null, plan: 'free' });
    await seedSpeaker('did:plc:speaker1');
    await seedSpeaker('did:plc:speaker2');
    await seedSpeaker('did:plc:speaker3');

    const result = await stage.inviteToStage({
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      targetIdentity: 'did:plc:listener',
    });
    expect(result.ok).toBe(true);
  });

  it('never overfills the cap when invites to different targets truly race (security audit, issue #485)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    mockLimitsFor.mockResolvedValue({ maxStageSize: 3, plan: 'free' });
    const targets = ['did:plc:a', 'did:plc:b', 'did:plc:c', 'did:plc:d', 'did:plc:e'];

    const results = await Promise.allSettled(
      targets.map((targetIdentity) =>
        stage.inviteToStage({ spaceId: 'sp1', hostDid: 'did:plc:host123', targetIdentity })
      )
    );

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    // Host (1) + at most 2 pending invites = cap of 3, however many fire at once.
    expect(fulfilled).toHaveLength(2);
    expect(rejected).toHaveLength(3);
    for (const r of rejected) {
      expect((r as PromiseRejectedResult).reason).toMatchObject({ code: 'stage_full', status: 409 });
    }
    expect(await stage.listPendingInvites('sp1')).toHaveLength(2);
  });

  it('two concurrent invites to the same target never report a spurious stage_full (review finding, issue #485)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    mockLimitsFor.mockResolvedValue({ maxStageSize: 2, plan: 'free' });

    const results = await Promise.allSettled([
      stage.inviteToStage({ spaceId: 'sp1', hostDid: 'did:plc:host123', targetIdentity: 'did:plc:listener' }),
      stage.inviteToStage({ spaceId: 'sp1', hostDid: 'did:plc:host123', targetIdentity: 'did:plc:listener' }),
    ]);

    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    expect(await stage.listPendingInvites('sp1')).toHaveLength(1);
  });
});

// Most acceptStageInvite/declineStageInvite tests seed a pending invite
// straight into the fake D1 table (bypassing inviteToStage) to isolate the
// behaviour under test.
async function seedPendingInvite(overrides: Record<string, unknown> = {}): Promise<void> {
  const row = {
    spaceId: 'sp1',
    targetIdentity: 'did:plc:listener',
    hostDid: 'did:plc:host123',
    roomName: 'space-sp1',
    createdAt: new Date(),
    ...overrides,
  };
  await fakeDb.prisma.stageInvite.upsert({
    where: { spaceId_targetIdentity: { spaceId: row.spaceId, targetIdentity: row.targetIdentity } },
    create: row,
    update: row,
  });
}

describe('acceptStageInvite', () => {
  it('mints a speaker token when there is a pending invite', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    await seedPendingInvite();

    const result = await stage.acceptStageInvite({
      spaceId: 'sp1',
      userDid: 'did:plc:listener',
    });
    expect(result.role).toBe('speaker');
    expect(result.token).toBe('jwt.signed');
    expect(result.identity).toBe('did:plc:listener');
    expect(mockGenerateToken).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'speaker', identity: 'did:plc:listener' })
    );
    // Invite consumed.
    expect(await stage.getPendingInvite('sp1', 'did:plc:listener')).toBeNull();
    // Speaker tracked.
    expect(await stage.listActiveSpeakers('sp1')).toContain('did:plc:listener');
    // Granted publish rights live so their already-connected client can
    // unmute without a new token; muted=false here only lifts the gate —
    // it does not turn their microphone on.
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:listener', false);
    // No handle/origin given, so the best-effort push to the new speaker's
    // own followers (issue #37) is skipped, same as tests above it.
    expect(mockPushHostFollowersOnAir).not.toHaveBeenCalled();
  });

  it('notifies the new speaker\'s own followers that they are on air, not just the host\'s', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    mockGetSpaceById.mockImplementation(async (id: string) => makeSpace({ id, isLive: true }));
    await seedPendingInvite();

    await stage.acceptStageInvite({
      spaceId: 'sp1',
      userDid: 'did:plc:listener',
      handle: 'listener.bsky.social',
      profileDisplayName: 'Listener',
      origin: 'https://rabble.rodeo',
    });

    expect(mockPushHostFollowersOnAir).toHaveBeenCalledWith(
      {
        id: 'sp1',
        title: 'My room',
        audience: 'public',
        host: { did: 'did:plc:listener', handle: 'listener.bsky.social', displayName: 'Listener' },
      },
      'https://rabble.rodeo'
    );
  });

  it('does not push to the speaker\'s followers when the show is restricted (issue #743)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    mockGetSpaceById.mockImplementation(async (id: string) =>
      makeSpace({ id, isLive: true, audience: 'invited' })
    );
    await seedPendingInvite();

    await stage.acceptStageInvite({
      spaceId: 'sp1',
      userDid: 'did:plc:listener',
      handle: 'listener.bsky.social',
      profileDisplayName: 'Listener',
      origin: 'https://rabble.rodeo',
    });

    expect(mockPushHostFollowersOnAir).not.toHaveBeenCalled();
  });

  it('does not push to the speaker\'s followers when the audience is unrecognised (issue #743)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    // A mode a newer build wrote that this one does not recognise: the
    // audience is neither "public" nor a recognised restricted set, so the
    // push must fail closed rather than read it as "public".
    mockGetSpaceById.mockImplementation(async (id: string) =>
      makeSpace({ id, isLive: true, audience: 'public,streaming' })
    );
    await seedPendingInvite();

    await stage.acceptStageInvite({
      spaceId: 'sp1',
      userDid: 'did:plc:listener',
      handle: 'listener.bsky.social',
      profileDisplayName: 'Listener',
      origin: 'https://rabble.rodeo',
    });

    expect(mockPushHostFollowersOnAir).not.toHaveBeenCalled();
  });

  it('does not push when the guest accepts before the show is live (pre-show hold)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    // Default makeSpace() fixture is isLive: false — a guest can accept an
    // invite during the pre-show hold, before the host has gone live.
    await seedPendingInvite();

    await stage.acceptStageInvite({
      spaceId: 'sp1',
      userDid: 'did:plc:listener',
      handle: 'listener.bsky.social',
      profileDisplayName: 'Listener',
      origin: 'https://rabble.rodeo',
    });

    expect(mockPushHostFollowersOnAir).not.toHaveBeenCalled();
  });

  it('throws 404 when there is no pending invite', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();

    await expect(
      stage.acceptStageInvite({
        spaceId: 'sp1',
        userDid: 'did:plc:nobody',
      })
    ).rejects.toMatchObject({ code: 'no_pending_invite', status: 404 });
    expect(mockGenerateToken).not.toHaveBeenCalled();
  });

  it('does not let a remove that lands between the seat insert and the grant be superseded by the grant (issue #553)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    await seedPendingInvite();

    // Hold acceptStageInvite between the seat insert and the mic grant so
    // the host's remove can land in between (the interleaving of #553). The
    // seat is now written by a conditional $executeRaw (issue #833), so park
    // right after that statement instead of the old upsert.
    let releaseAccept: () => void;
    const gated = new Promise<void>((resolve) => (releaseAccept = resolve));
    const realExecuteRaw = fakeDb.prisma.$executeRaw.bind(fakeDb.prisma);
    fakeDb.prisma.$executeRaw = async (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ) => {
      const result = await realExecuteRaw(strings, ...values);
      if (strings.join('?').includes('INTO "StageSpeaker"')) {
        // the seat row is in; the grant has not run yet
        await gated;
      }
      return result;
    };

    const accepting = stage.acceptStageInvite({ spaceId: 'sp1', userDid: 'did:plc:listener' });
    await vi.waitFor(async () => {
      expect(await fakeDb.prisma.stageSpeaker.findMany({ where: {} })).toHaveLength(1);
    });

    // The host removes the speaker while the grant is still in flight.
    await stage.removeFromStage({
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      targetIdentity: 'did:plc:listener',
    });

    releaseAccept!();
    await accepting;

    // The seat is gone...
    expect(await fakeDb.prisma.stageSpeaker.findMany({ where: {} })).toHaveLength(0);
    // ...so the last word on their mic must be the remove's revoke, not the
    // accept's stale grant.
    expect(mockMuteParticipant.mock.calls.at(-1)).toEqual(['space-sp1', 'did:plc:listener', true, false]);
  });

  it('records the stage change as off-stage when the seat is removed before the re-check (issue #572)', async () => {
    const stage = await import('@/lib/stage');
    const metrics = await import('@/lib/metrics');
    fakeDb.reset();
    await seedPendingInvite();

    // Hold acceptStageInvite between the seat insert and the grant so the
    // host's remove can land in between (the interleaving of #572).
    let releaseAccept: () => void;
    const gated = new Promise<void>((resolve) => (releaseAccept = resolve));
    const realExecuteRaw = fakeDb.prisma.$executeRaw.bind(fakeDb.prisma);
    fakeDb.prisma.$executeRaw = async (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ) => {
      const result = await realExecuteRaw(strings, ...values);
      if (strings.join('?').includes('INTO "StageSpeaker"')) {
        await gated;
      }
      return result;
    };

    const accepting = stage.acceptStageInvite({ spaceId: 'sp1', userDid: 'did:plc:listener' });
    await vi.waitFor(async () => {
      expect(await fakeDb.prisma.stageSpeaker.findMany({ where: {} })).toHaveLength(1);
    });

    // The host removes the speaker while the grant is still in flight.
    await stage.removeFromStage({
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      targetIdentity: 'did:plc:listener',
    });

    releaseAccept!();
    await accepting;

    // The seat is gone, so the stage-change metric must record off-stage, not
    // the stale on-stage read taken before the removal.
    expect(metrics.recordStageChange).toHaveBeenLastCalledWith({
      spaceId: 'sp1',
      identity: 'did:plc:listener',
      onStage: false,
    });
  });
});

describe('acceptStageInvite stage size cap (issue #485)', () => {
  it('refuses stage_full and clears the invite when the stage filled up while it was pending (simultaneous-accept race), and records it (issue #727)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    mockLimitsFor.mockResolvedValue({ maxStageSize: 2, plan: 'free' });
    await seedPendingInvite();
    // The stage already holds the host (1) plus one speaker (1) = the
    // cap — the other invite someone else just accepted a moment ago.
    await seedSpeaker('did:plc:other-speaker');

    await expect(
      stage.acceptStageInvite({
        spaceId: 'sp1',
        userDid: 'did:plc:listener',
      })
    ).rejects.toMatchObject({ code: 'stage_full', status: 409, extra: { limit: 2 } });
    expect(mockGenerateToken).not.toHaveBeenCalled();
    expect(await stage.listActiveSpeakers('sp1')).not.toContain('did:plc:listener');
    // The invite is cleared either way, so it doesn't linger.
    expect(await stage.getPendingInvite('sp1', 'did:plc:listener')).toBeNull();
    expect(mockRecordPlanLimitEvent).toHaveBeenCalledWith({
      kind: 'stage_cap',
      subjectDid: 'did:plc:host123',
      plan: 'free',
      spaceId: 'sp1',
    });
  });

  it('does not count other pending invites toward its own re-check, only who is actually on stage', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    mockLimitsFor.mockResolvedValue({ maxStageSize: 3, plan: 'free' });
    await seedPendingInvite();
    // Two more pending invites besides this one — none of them occupy a
    // stage slot yet, so they must not block this accept.
    await seedPendingInvite({ targetIdentity: 'did:plc:other1' });
    await seedPendingInvite({ targetIdentity: 'did:plc:other2' });

    const result = await stage.acceptStageInvite({ spaceId: 'sp1', userDid: 'did:plc:listener' });
    expect(result.role).toBe('speaker');
  });

  it('accepts normally below the cap', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    mockLimitsFor.mockResolvedValue({ maxStageSize: 3, plan: 'free' });
    await seedPendingInvite();

    const result = await stage.acceptStageInvite({ spaceId: 'sp1', userDid: 'did:plc:listener' });
    expect(result.role).toBe('speaker');
    expect(await stage.listActiveSpeakers('sp1')).toContain('did:plc:listener');
  });

  it('never overfills the cap when accepts truly race (security audit, issue #485): exactly cap-1 of N concurrent accepts win', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    mockLimitsFor.mockResolvedValue({ maxStageSize: 3, plan: 'free' });
    const targets = ['did:plc:a', 'did:plc:b', 'did:plc:c', 'did:plc:d', 'did:plc:e'];
    for (const targetIdentity of targets) {
      await seedPendingInvite({ targetIdentity });
    }

    const results = await Promise.allSettled(
      targets.map((userDid) => stage.acceptStageInvite({ spaceId: 'sp1', userDid }))
    );

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    // Host (1) + at most 2 speakers = cap of 3, however many fire at once.
    expect(fulfilled).toHaveLength(2);
    expect(rejected).toHaveLength(3);
    for (const r of rejected) {
      expect((r as PromiseRejectedResult).reason).toMatchObject({ code: 'stage_full', status: 409 });
    }
    expect(await stage.listActiveSpeakers('sp1')).toHaveLength(2);
  });

  it('two concurrent accepts of the same invite never report a spurious stage_full (review finding, issue #485)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    mockLimitsFor.mockResolvedValue({ maxStageSize: 2, plan: 'free' });
    await seedPendingInvite();

    const results = await Promise.allSettled([
      stage.acceptStageInvite({ spaceId: 'sp1', userDid: 'did:plc:listener' }),
      stage.acceptStageInvite({ spaceId: 'sp1', userDid: 'did:plc:listener' }),
    ]);

    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    expect(await stage.listActiveSpeakers('sp1')).toEqual(['did:plc:listener']);
  });
});

describe('declineStageInvite', () => {
  it('deletes the invite and tells the host', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    await seedPendingInvite();

    const result = await stage.declineStageInvite({
      spaceId: 'sp1',
      userDid: 'did:plc:listener',
    });
    expect(result.ok).toBe(true);
    expect(await stage.getPendingInvite('sp1', 'did:plc:listener')).toBeNull();
    expect(mockBroadcastRoomData).toHaveBeenCalledWith(
      'space-sp1',
      expect.objectContaining({ type: 'stage_invite_declined', identity: 'did:plc:listener' }),
      ['did:plc:host123']
    );
  });

  it('is a no-op when there is no pending invite', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();

    const result = await stage.declineStageInvite({
      spaceId: 'sp1',
      userDid: 'did:plc:nobody',
    });
    expect(result.ok).toBe(true);
    expect(mockBroadcastRoomData).not.toHaveBeenCalled();
  });
});

describe('leaveStage', () => {
  it('returns an audience token for the speaker and revokes publish rights', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    await seedPendingInvite();
    await stage.acceptStageInvite({ spaceId: 'sp1', userDid: 'did:plc:listener' });
    mockGenerateToken.mockClear();
    mockMuteParticipant.mockClear();

    const result = await stage.leaveStage({
      spaceId: 'sp1',
      userDid: 'did:plc:listener',
    });
    expect(result.role).toBe('audience');
    expect(result.identity).toBe('did:plc:listener');
    expect(mockGenerateToken).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'audience', identity: 'did:plc:listener' })
    );
    expect(await stage.listActiveSpeakers('sp1')).not.toContain('did:plc:listener');
    // The room, not just the roster, has to change: a speaker who keeps
    // canPublish still renders on stage for everyone in the room. The
    // fixture space is off air, so canSubscribe follows the audience rule
    // (false here) rather than muteParticipant's speaker-mute default.
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:listener', true, false);
  });

  it('lets a demoted speaker keep subscribing when the show is on air', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    mockGetSpaceById.mockImplementation(async (id: string) => makeSpace({ id, isLive: true }));
    await seedPendingInvite();
    await stage.acceptStageInvite({ spaceId: 'sp1', userDid: 'did:plc:listener' });
    mockMuteParticipant.mockClear();

    await stage.leaveStage({ spaceId: 'sp1', userDid: 'did:plc:listener' });
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:listener', true, true);
  });

  it('refuses with 409 not_on_stage and mints no token for a caller never on stage (security review)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    mockGenerateToken.mockClear();

    await expect(
      stage.leaveStage({ spaceId: 'sp1', userDid: 'did:plc:listener' })
    ).rejects.toMatchObject({ code: 'not_on_stage', status: 409 });
    expect(mockGenerateToken).not.toHaveBeenCalled();
  });

  it('refuses an over-limit listener trying to use leave as a side door around the join route (security review)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    mockGenerateToken.mockClear();

    // Never accepted a stage invite, so has no StageSpeaker row — exactly
    // the shape of a listener the join route 403'd on weekly_listen_limit
    // trying `action: 'leave'` instead to get a fresh audience token.
    await expect(
      stage.leaveStage({ spaceId: 'sp1', userDid: 'did:plc:over-limit-listener' })
    ).rejects.toMatchObject({ code: 'not_on_stage', status: 409 });
    expect(mockGenerateToken).not.toHaveBeenCalled();
  });

  it('caps the audience token TTL for a weekly-capped listener (issue #580)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    mockListenLimitStatusFor.mockResolvedValueOnce({
      limitSeconds: 4 * 3600,
      secondsUsed: 4 * 3600 - 30 * 60,
      secondsLeft: 30 * 60,
      overLimit: false,
      overBySeconds: 0,
      resetsAt: null,
    });
    await seedPendingInvite();
    await stage.acceptStageInvite({ spaceId: 'sp1', userDid: 'did:plc:listener' });
    mockGenerateToken.mockClear();

    await stage.leaveStage({ spaceId: 'sp1', userDid: 'did:plc:listener' });

    // The token must not outlive the listener's remaining weekly time plus
    // the backstop grace, or a backstop removal could be walked back in on
    // a still-valid token (the #535 hole, via leaveStage).
    expect(mockGenerateToken).toHaveBeenCalledWith(
      expect.objectContaining({
        role: 'audience',
        ttlSeconds: 30 * 60 + 5 * 60,
      })
    );
  });

  it('keeps the default TTL for an unlimited-plan listener', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    await seedPendingInvite();
    await stage.acceptStageInvite({ spaceId: 'sp1', userDid: 'did:plc:listener' });
    mockGenerateToken.mockClear();

    await stage.leaveStage({ spaceId: 'sp1', userDid: 'did:plc:listener' });

    expect(mockGenerateToken).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'audience', ttlSeconds: undefined })
    );
  });
});

describe('removeFromStage', () => {
  it('removes the speaker and revokes publish rights, minting no token (security review)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    await seedPendingInvite();
    await stage.acceptStageInvite({ spaceId: 'sp1', userDid: 'did:plc:listener' });
    mockGenerateToken.mockClear();
    mockMuteParticipant.mockClear();

    const result = await stage.removeFromStage({
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      targetIdentity: 'did:plc:listener',
    });
    // No token in the identity, or anywhere else: a host must never be
    // able to mint an audience token for an arbitrary victim DID through
    // this path (it would let them connect as the victim and burn their
    // weekly listen quota — the security finding this test guards).
    expect(result).toEqual({ ok: true });
    expect(mockGenerateToken).not.toHaveBeenCalled();
    expect(await stage.listActiveSpeakers('sp1')).not.toContain('did:plc:listener');
    // Revokes the removed speaker's publish rights so the room sees it. The
    // fixture space is off air, so canSubscribe follows the audience rule.
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:listener', true, false);
  });

  it('throws 403 when the caller is not the host', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    await expect(
      stage.removeFromStage({
        spaceId: 'sp1',
        hostDid: 'did:plc:not-host',
        targetIdentity: 'did:plc:listener',
      })
    ).rejects.toMatchObject({ code: 'forbidden', status: 403 });
  });

  it('throws 400 when targetIdentity is missing', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    await expect(
      stage.removeFromStage({
        spaceId: 'sp1',
        hostDid: 'did:plc:host123',
        targetIdentity: '',
      })
    ).rejects.toMatchObject({ code: 'validation_error', status: 400 });
  });
});

describe('clearStageForSpace (issue #549)', () => {
  it('deletes every stage seat and pending invite for the space, leaving other spaces untouched', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    await seedSpeaker('did:plc:speaker1');
    await seedSpeaker('did:plc:speaker2');
    await seedSpeaker('did:plc:other-space-speaker', 'sp2');
    await seedPendingInvite({ targetIdentity: 'did:plc:listener1' });
    await seedPendingInvite({ spaceId: 'sp2', targetIdentity: 'did:plc:listener2', roomName: 'space-sp2' });

    await stage.clearStageForSpace('sp1');

    expect(await stage.listActiveSpeakers('sp1')).toEqual([]);
    expect(await stage.listPendingInvites('sp1')).toEqual([]);
    // A show ending on one station never clears another station's stage.
    expect(await stage.listActiveSpeakers('sp2')).toContain('did:plc:other-space-speaker');
    expect(await stage.listPendingInvites('sp2')).toHaveLength(1);
  });

  it('revokes each cleared speaker\'s LiveKit publish grant, not just the row (security audit, issue #549)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    await seedSpeaker('did:plc:speaker1');
    await seedSpeaker('did:plc:speaker2');
    await seedSpeaker('did:plc:other-space-speaker', 'sp2');

    await stage.clearStageForSpace('sp1');

    // A speaker still connected from the ended show must lose canPublish
    // live, not just the StageSpeaker row the plan cap counts — otherwise
    // ending and restarting a show lets a host park more publishers than
    // their plan allows.
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:speaker1', true, false);
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:speaker2', true, false);
    expect(mockMuteParticipant).not.toHaveBeenCalledWith(
      expect.anything(),
      'did:plc:other-space-speaker',
      expect.anything(),
      expect.anything()
    );
  });

  it("deletes the rows before revoking, so a grant made in between is never silently abandoned (security audit, issue #549)", async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    await seedSpeaker('did:plc:speaker1');

    // A concurrent acceptStageInvite finishing its own insert after this
    // call's delete (but before its revoke loop reaches the end) must not
    // be swept up: it was never in the `DELETE ... RETURNING` roster, so
    // this call must neither revoke its grant nor delete its (separate) row.
    mockMuteParticipant.mockImplementationOnce(async () => {
      expect(await stage.listActiveSpeakers('sp1')).toEqual([]);
      await seedSpeaker('did:plc:late-joiner');
      return true;
    });

    await stage.clearStageForSpace('sp1');

    expect(mockMuteParticipant).not.toHaveBeenCalledWith(
      expect.anything(),
      'did:plc:late-joiner',
      expect.anything(),
      expect.anything()
    );
    expect(await stage.listActiveSpeakers('sp1')).toEqual(['did:plc:late-joiner']);
  });
});

describe('muteSpeaker (security audit, issue #485)', () => {
  it('refuses to unmute an identity that is not a current stage speaker', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();

    await expect(
      stage.muteSpeaker({
        spaceId: 'sp1',
        hostDid: 'did:plc:host123',
        targetIdentity: 'did:plc:listener',
        muted: false,
      })
    ).rejects.toMatchObject({ code: 'not_on_stage', status: 409 });
    expect(mockMuteParticipant).not.toHaveBeenCalled();
  });

  it('unmutes a current stage speaker', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    await seedSpeaker('did:plc:speaker1');

    const result = await stage.muteSpeaker({
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      targetIdentity: 'did:plc:speaker1',
      muted: false,
    });
    expect(result).toEqual({ ok: true, muted: false });
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:speaker1', false);
  });

  it('revokes a grant that outlives a concurrent removal before this unmute lands (security audit, issue #549)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    await seedSpeaker('did:plc:speaker1');

    // A concurrent clearStageForSpace/removeFromStage/kickFromSpace/
    // blockFromSpace/leaveStage removes the seat between the check above
    // and the grant below taking effect.
    mockMuteParticipant.mockImplementationOnce(async () => {
      await fakeDb.prisma.stageSpeaker.deleteMany({ where: { spaceId: 'sp1', identity: 'did:plc:speaker1' } });
      return true;
    });

    const result = await stage.muteSpeaker({
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      targetIdentity: 'did:plc:speaker1',
      muted: false,
    });
    expect(result).toEqual({ ok: true, muted: false });
    // The grant from the unmute above, then the re-check's revoke.
    expect(mockMuteParticipant).toHaveBeenNthCalledWith(1, 'space-sp1', 'did:plc:speaker1', false);
    expect(mockMuteParticipant).toHaveBeenNthCalledWith(2, 'space-sp1', 'did:plc:speaker1', true, false);
  });

  it('lets the host unmute themselves, even though the host is never a StageSpeaker row', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();

    const result = await stage.muteSpeaker({
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      targetIdentity: 'did:plc:host123',
      muted: false,
    });
    expect(result).toEqual({ ok: true, muted: false });
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:host123', false);
  });

  it('refuses to mute an identity that is not a current stage speaker (issue #545)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();

    await expect(
      stage.muteSpeaker({
        spaceId: 'sp1',
        hostDid: 'did:plc:host123',
        targetIdentity: 'did:plc:listener',
        muted: true,
      })
    ).rejects.toMatchObject({ code: 'not_on_stage', status: 409 });
    expect(mockMuteParticipant).not.toHaveBeenCalled();
  });

  it('refuses to mute an anon listener with no stage seat (issue #545)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();

    await expect(
      stage.muteSpeaker({
        spaceId: 'sp1',
        hostDid: 'did:plc:host123',
        targetIdentity: 'anon:abc123',
        muted: true,
      })
    ).rejects.toMatchObject({ code: 'not_on_stage', status: 409 });
    expect(mockMuteParticipant).not.toHaveBeenCalled();
  });

  it('mutes a current stage speaker', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    await seedSpeaker('did:plc:speaker1');

    const result = await stage.muteSpeaker({
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      targetIdentity: 'did:plc:speaker1',
      muted: true,
    });
    expect(result).toEqual({ ok: true, muted: true });
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:speaker1', true);
  });

  it('does not answer ok when the revoke of a connected speaker fails (issue #592)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    await seedSpeaker('did:plc:speaker1');
    // The seat is held by a connected speaker, but the LiveKit revoke
    // itself fails (updateParticipant times out / LiveKit unreachable).
    mockMuteParticipant.mockResolvedValueOnce(false);

    const result = await stage
      .muteSpeaker({
        spaceId: 'sp1',
        hostDid: 'did:plc:host123',
        targetIdentity: 'did:plc:speaker1',
        muted: true,
      })
      .then((r) => r, (err: unknown) => err);

    // A failed revoke must not be reported as a completed mute: the
    // speaker is still in the room and still holds canPublish.
    expect((result as { ok?: boolean }).ok).not.toBe(true);
  });

  it('answers ok when the revoke of an already-disconnected speaker fails, since the D1 flag is the only mute there is', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    await seedSpeaker('did:plc:speaker1');
    mockMuteParticipant.mockResolvedValueOnce(false);
    mockIsParticipantConnected.mockResolvedValueOnce(false);

    const result = await stage.muteSpeaker({
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      targetIdentity: 'did:plc:speaker1',
      muted: true,
    });
    expect(result).toEqual({ ok: true, muted: true });
  });

  it('lets the host mute themselves, even though the host is never a StageSpeaker row', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();

    const result = await stage.muteSpeaker({
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      targetIdentity: 'did:plc:host123',
      muted: true,
    });
    expect(result).toEqual({ ok: true, muted: true });
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:host123', true);
  });

  it("persists a seated speaker's mute on the seat, so a reconnect can be told apart from a normal one (issue #554)", async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    await seedSpeaker('did:plc:speaker1');

    await stage.muteSpeaker({
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      targetIdentity: 'did:plc:speaker1',
      muted: true,
    });
    expect(await stage.isSpeakerMuted('sp1', 'did:plc:speaker1')).toBe(true);

    await stage.muteSpeaker({
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      targetIdentity: 'did:plc:speaker1',
      muted: false,
    });
    expect(await stage.isSpeakerMuted('sp1', 'did:plc:speaker1')).toBe(false);
  });

  it('writes the mute to D1 before revoking the LiveKit grant, so a reconnect racing the revoke still sees it (issue #554 audit)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    await seedSpeaker('did:plc:speaker1');

    const order: string[] = [];
    const realUpdate = fakeDb.prisma.stageSpeaker.update.bind(fakeDb.prisma.stageSpeaker);
    fakeDb.prisma.stageSpeaker.update = async (args: Parameters<typeof realUpdate>[0]) => {
      order.push('db-write');
      return realUpdate(args);
    };
    mockMuteParticipant.mockImplementationOnce(async () => {
      order.push('livekit-revoke');
      return true;
    });

    await stage.muteSpeaker({
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      targetIdentity: 'did:plc:speaker1',
      muted: true,
    });

    expect(order).toEqual(['db-write', 'livekit-revoke']);
  });

  it('does not grant the mic until the D1 unmute has landed, so a racing webhook cannot revoke it (issue #650)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    await seedSpeaker('did:plc:speaker1');
    // The speaker is currently muted; the host is now unmuting them.
    await fakeDb.prisma.stageSpeaker.update({
      where: { spaceId_identity: { spaceId: 'sp1', identity: 'did:plc:speaker1' } },
      data: { muted: true },
    });

    // Capture what D1 says at the exact moment the LiveKit grant is issued.
    let d1MutedAtGrant: boolean | undefined;
    mockMuteParticipant.mockImplementationOnce(async () => {
      const row = await fakeDb.prisma.stageSpeaker.findUnique({
        where: { spaceId_identity: { spaceId: 'sp1', identity: 'did:plc:speaker1' } },
      });
      d1MutedAtGrant = row?.muted === true;
      return true;
    });

    await stage.muteSpeaker({
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      targetIdentity: 'did:plc:speaker1',
      muted: false,
    });

    // The mic must not be granted while D1 still reads muted: a
    // participant_joined webhook landing in that gap reads the stale mute and
    // revokes the mic the host just restored (issue #650).
    expect(d1MutedAtGrant).toBe(false);
  });

  it('does not try to persist a mute for the host, who has no seat to persist it on', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();

    await expect(
      stage.muteSpeaker({
        spaceId: 'sp1',
        hostDid: 'did:plc:host123',
        targetIdentity: 'did:plc:host123',
        muted: true,
      })
    ).resolves.toEqual({ ok: true, muted: true });
  });

  it('throws 403 when the caller is not the host', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    await seedSpeaker('did:plc:speaker1');

    await expect(
      stage.muteSpeaker({
        spaceId: 'sp1',
        hostDid: 'did:plc:not-the-host',
        targetIdentity: 'did:plc:speaker1',
        muted: false,
      })
    ).rejects.toMatchObject({ code: 'forbidden', status: 403 });
  });

  // Make the given DIDs read as accepted co-hosts in the fake D1, returning a
  // restore function so each test leaves the fake as it found it.
  function mockAcceptedCoHosts(...dids: string[]): () => void {
    const restore = fakeDb.prisma.showHost.findUnique;
    (
      fakeDb.prisma.showHost as {
        findUnique: (a: { where: { spaceId_did: { did: string } } }) => Promise<{ status: string } | null>;
      }
    ).findUnique = async ({ where }) =>
      dids.includes(where.spaceId_did.did) ? { status: 'accepted' } : null;
    return () => {
      fakeDb.prisma.showHost.findUnique = restore;
    };
  }

  it('lets the owner mute an accepted co-host in place (issue #682)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    const restore = mockAcceptedCoHosts('did:plc:cohost1');
    try {
      const result = await stage.muteSpeaker({
        spaceId: 'sp1',
        hostDid: 'did:plc:host123',
        targetIdentity: 'did:plc:cohost1',
        muted: true,
      });
      expect(result).toEqual({ ok: true, muted: true });
      expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:cohost1', true);
    } finally {
      restore();
    }
  });

  it('refuses a co-host muting the owner (issue #682)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    const restore = mockAcceptedCoHosts('did:plc:cohost1');
    try {
      await expect(
        stage.muteSpeaker({
          spaceId: 'sp1',
          hostDid: 'did:plc:cohost1',
          targetIdentity: 'did:plc:host123',
          muted: true,
        })
      ).rejects.toMatchObject({ code: 'not_on_stage', status: 409 });
      expect(mockMuteParticipant).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it('lets a co-host mute another co-host, who can already mute speakers (issue #682)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    const restore = mockAcceptedCoHosts('did:plc:cohost1', 'did:plc:cohost2');
    try {
      const result = await stage.muteSpeaker({
        spaceId: 'sp1',
        hostDid: 'did:plc:cohost1',
        targetIdentity: 'did:plc:cohost2',
        muted: true,
      });
      expect(result).toEqual({ ok: true, muted: true });
      expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:cohost2', true);
    } finally {
      restore();
    }
  });

  it('revokes a co-host unmute if the co-host is removed before the grant lands (issue #682)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    // Accepted when the gate checks, gone by the time the post-grant re-check
    // runs (a concurrent removeCoHost landed in between).
    const realFindUnique = fakeDb.prisma.showHost.findUnique;
    let checks = 0;
    (
      fakeDb.prisma.showHost as {
        findUnique: (a: { where: { spaceId_did: { did: string } } }) => Promise<{ status: string } | null>;
      }
    ).findUnique = async ({ where }) => {
      if (where.spaceId_did.did !== 'did:plc:cohost1') return null;
      checks += 1;
      return checks <= 1 ? { status: 'accepted' } : null;
    };
    try {
      const result = await stage.muteSpeaker({
        spaceId: 'sp1',
        hostDid: 'did:plc:host123',
        targetIdentity: 'did:plc:cohost1',
        muted: false,
      });
      expect(result).toEqual({ ok: true, muted: false });
      // The unmute grant, then the revoke once the re-check sees the removal.
      expect(mockMuteParticipant).toHaveBeenNthCalledWith(1, 'space-sp1', 'did:plc:cohost1', false);
      expect(mockMuteParticipant).toHaveBeenNthCalledWith(2, 'space-sp1', 'did:plc:cohost1', true, false);
    } finally {
      fakeDb.prisma.showHost.findUnique = realFindUnique;
    }
  });

  it('persists a mute for a co-host who also holds a stage seat (issue #682)', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    const restore = mockAcceptedCoHosts('did:plc:cohost1');
    // A co-host who also holds a stage seat (nothing stops inviting one to the
    // stage): the mute must persist to the seat, not just the live grant.
    await seedSpeaker('did:plc:cohost1');
    try {
      const result = await stage.muteSpeaker({
        spaceId: 'sp1',
        hostDid: 'did:plc:host123',
        targetIdentity: 'did:plc:cohost1',
        muted: true,
      });
      expect(result).toEqual({ ok: true, muted: true });
      expect(await stage.isSpeakerMuted('sp1', 'did:plc:cohost1')).toBe(true);
    } finally {
      restore();
    }
  });
});

describe('listPendingInvites', () => {
  it('returns invites for the requested space only', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();

    await seedPendingInvite({ targetIdentity: 'did:plc:listener1' });
    await seedPendingInvite({ spaceId: 'sp2', targetIdentity: 'did:plc:listener2', roomName: 'space-sp2' });

    const sp1Invites = await stage.listPendingInvites('sp1');
    expect(sp1Invites).toHaveLength(1);
    expect(sp1Invites[0].targetIdentity).toBe('did:plc:listener1');

    const sp2Invites = await stage.listPendingInvites('sp2');
    expect(sp2Invites).toHaveLength(1);
    expect(sp2Invites[0].targetIdentity).toBe('did:plc:listener2');
  });
});

describe('claimHost (issue #265)', () => {
  it('reassigns the space and notifies the room with the full new host (issue #317)', async () => {
    const stage = await import('@/lib/stage');
    mockClaimHostSpace.mockResolvedValueOnce(
      makeSpace({
        id: 'sp1',
        hostId: 'did:plc:claimer',
        host: {
          did: 'did:plc:claimer',
          handle: 'claimer.bsky.social',
          displayName: 'Claimer',
          avatarUrl: null,
        },
      })
    );

    const result = await stage.claimHost({ spaceId: 'sp1', userDid: 'did:plc:claimer' });

    expect(result).toEqual({ ok: true });
    expect(mockClaimHostSpace).toHaveBeenCalledWith('sp1', 'did:plc:claimer');
    expect(mockBroadcastRoomData).toHaveBeenCalledWith('space-sp1', {
      type: 'host_changed',
      spaceId: 'sp1',
      identity: 'did:plc:claimer',
      host: {
        did: 'did:plc:claimer',
        handle: 'claimer.bsky.social',
        displayName: 'Claimer',
        avatarUrl: null,
        // The new host's own ring travels with the redraw (issue #585), so
        // a client already in the room doesn't lose it until it refetches.
        planBadge: 'producer',
        isSupporter: false,
        isSystem: false,
      },
    });
  });

  it('maps ClaimHostError(already_claimed) to StageError(409)', async () => {
    const stage = await import('@/lib/stage');
    mockClaimHostSpace.mockRejectedValueOnce(
      new FakeClaimHostError('already_claimed', 'Someone else just became the host.')
    );

    await expect(stage.claimHost({ spaceId: 'sp1', userDid: 'did:plc:claimer' })).rejects.toMatchObject({
      code: 'already_claimed',
      status: 409,
    });
    expect(mockBroadcastRoomData).not.toHaveBeenCalled();
  });

  it('maps ClaimHostError(not_found) to StageError(404)', async () => {
    const stage = await import('@/lib/stage');
    mockClaimHostSpace.mockRejectedValueOnce(new FakeClaimHostError('not_found', 'Space not found: sp1'));

    await expect(stage.claimHost({ spaceId: 'sp1', userDid: 'did:plc:claimer' })).rejects.toMatchObject({
      code: 'not_found',
      status: 404,
    });
  });

  it('maps ClaimHostError(not_claimable) to StageError(409)', async () => {
    const stage = await import('@/lib/stage');
    mockClaimHostSpace.mockRejectedValueOnce(
      new FakeClaimHostError('not_claimable', 'This show cannot be claimed right now.')
    );

    await expect(stage.claimHost({ spaceId: 'sp1', userDid: 'did:plc:claimer' })).rejects.toMatchObject({
      code: 'not_claimable',
      status: 409,
    });
  });
});

describe('blockFromSpace scope (issue #748)', () => {
  it('scope "show" (the default) writes no Bluesky record', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();

    await stage.blockFromSpace({
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      targetIdentity: 'did:plc:listener',
    });

    expect(await stage.isBlocked('sp1', 'did:plc:listener')).toBe(true);
    expect(mockPublishBlockRecord).not.toHaveBeenCalled();
  });

  it('explicit scope "show" also writes no Bluesky record', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();

    await stage.blockFromSpace({
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      targetIdentity: 'did:plc:listener',
      scope: 'show',
    });

    expect(await stage.isBlocked('sp1', 'did:plc:listener')).toBe(true);
    expect(mockPublishBlockRecord).not.toHaveBeenCalled();
  });

  it('scope "network" writes exactly one app.bsky.graph.block record for the target DID', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();

    await stage.blockFromSpace({
      spaceId: 'sp1',
      hostDid: 'did:plc:host123',
      targetIdentity: 'did:plc:listener',
      scope: 'network',
    });

    expect(await stage.isBlocked('sp1', 'did:plc:listener')).toBe(true);
    expect(mockPublishBlockRecord).toHaveBeenCalledTimes(1);
    expect(mockPublishBlockRecord).toHaveBeenCalledWith({
      did: 'did:plc:host123',
      targetDid: 'did:plc:listener',
    });
  });

  it('scope "network" keeps the in-show block when the Bluesky write fails', async () => {
    const stage = await import('@/lib/stage');
    fakeDb.reset();
    mockPublishBlockRecord.mockResolvedValueOnce({
      ok: false,
      error: 'PDS unreachable',
    });

    await expect(
      stage.blockFromSpace({
        spaceId: 'sp1',
        hostDid: 'did:plc:host123',
        targetIdentity: 'did:plc:listener',
        scope: 'network',
      })
    ).rejects.toMatchObject({ code: 'network_block_failed', status: 502 });

    // The in-show block still stands: the StageBlock row was written before
    // the network write was attempted.
    expect(await stage.isBlocked('sp1', 'did:plc:listener')).toBe(true);
  });
});

describe('co-host security audit (issue #682 audit)', () => {
  // Seed an accepted co-host into the fake D1 so both isAcceptedCoHost
  // (findUnique) and listAcceptedCoHosts (findMany) see it.
  async function seedCoHost(did: string, spaceId = 'sp1'): Promise<void> {
    await fakeDb.prisma.showHost.create({
      data: { spaceId, did, status: 'accepted' },
    });
  }

  describe('a co-host may not target the show owner', () => {
    it('refuses a co-host removing the owner from the stage', async () => {
      const stage = await import('@/lib/stage');
      fakeDb.reset();
      await seedCoHost('did:plc:cohost1');

      await expect(
        stage.removeFromStage({
          spaceId: 'sp1',
          hostDid: 'did:plc:cohost1',
          targetIdentity: 'did:plc:host123',
        })
      ).rejects.toMatchObject({ code: 'forbidden', status: 403 });
    });

    it('refuses a co-host kicking the owner', async () => {
      const stage = await import('@/lib/stage');
      fakeDb.reset();
      await seedCoHost('did:plc:cohost1');

      await expect(
        stage.kickFromSpace({
          spaceId: 'sp1',
          hostDid: 'did:plc:cohost1',
          targetIdentity: 'did:plc:host123',
        })
      ).rejects.toMatchObject({ code: 'forbidden', status: 403 });
    });

    it('refuses a co-host blocking the owner (in-show and network)', async () => {
      const stage = await import('@/lib/stage');
      fakeDb.reset();
      await seedCoHost('did:plc:cohost1');

      await expect(
        stage.blockFromSpace({
          spaceId: 'sp1',
          hostDid: 'did:plc:cohost1',
          targetIdentity: 'did:plc:host123',
        })
      ).rejects.toMatchObject({ code: 'forbidden', status: 403 });
      // The owner must not be left blocked in the show as a side effect.
      expect(await stage.isBlocked('sp1', 'did:plc:host123')).toBe(false);
    });

    it('still lets the owner remove a co-host', async () => {
      const stage = await import('@/lib/stage');
      fakeDb.reset();
      await seedCoHost('did:plc:cohost1');

      const result = await stage.removeFromStage({
        spaceId: 'sp1',
        hostDid: 'did:plc:host123',
        targetIdentity: 'did:plc:cohost1',
      });
      expect(result).toEqual({ ok: true });
    });
  });

  describe('a co-host may not lock out another co-host (issue #682 audit)', () => {
    it('refuses a co-host blocking another co-host (no unblock route exists)', async () => {
      const stage = await import('@/lib/stage');
      fakeDb.reset();
      await seedCoHost('did:plc:cohost1');
      await seedCoHost('did:plc:cohost2');

      await expect(
        stage.blockFromSpace({
          spaceId: 'sp1',
          hostDid: 'did:plc:cohost1',
          targetIdentity: 'did:plc:cohost2',
        })
      ).rejects.toMatchObject({ code: 'forbidden', status: 403 });
      // The target must not be left blocked in the show as a side effect.
      expect(await stage.isBlocked('sp1', 'did:plc:cohost2')).toBe(false);
    });

    it('refuses a co-host blocking a pending (not-yet-accepted) co-host invitee', async () => {
      const stage = await import('@/lib/stage');
      fakeDb.reset();
      await seedCoHost('did:plc:cohost1');
      // A pending invitee: a ShowHost row that is not yet accepted. The guard
      // must protect them too, so a co-host cannot lock them out pre-accept.
      await fakeDb.prisma.showHost.create({
        data: { spaceId: 'sp1', did: 'did:plc:cohost2', status: 'pending' },
      });

      await expect(
        stage.blockFromSpace({
          spaceId: 'sp1',
          hostDid: 'did:plc:cohost1',
          targetIdentity: 'did:plc:cohost2',
        })
      ).rejects.toMatchObject({ code: 'forbidden', status: 403 });
      // The pending invitee must not be left blocked as a side effect.
      expect(await stage.isBlocked('sp1', 'did:plc:cohost2')).toBe(false);
    });

    it('strips the ShowHost row when the owner blocks an accepted co-host', async () => {
      const stage = await import('@/lib/stage');
      fakeDb.reset();
      await seedCoHost('did:plc:cohost1');

      const result = await stage.blockFromSpace({
        spaceId: 'sp1',
        hostDid: 'did:plc:host123',
        targetIdentity: 'did:plc:cohost1',
      });
      expect(result).toEqual({ ok: true });
      // The owner's block strips the co-host's host rights (their ShowHost row)…
      const rows = await fakeDb.prisma.showHost.findMany({
        where: { did: 'did:plc:cohost1' },
      });
      expect(rows).toHaveLength(0);
      // …while the in-show block itself stands.
      expect(await stage.isBlocked('sp1', 'did:plc:cohost1')).toBe(true);
    });

    it('strips the ShowHost row when the owner blocks a pending co-host invitee', async () => {
      const stage = await import('@/lib/stage');
      fakeDb.reset();
      // A pending (not-yet-accepted) co-host invitee.
      await fakeDb.prisma.showHost.create({
        data: { spaceId: 'sp1', did: 'did:plc:cohost1', status: 'pending' },
      });

      const result = await stage.blockFromSpace({
        spaceId: 'sp1',
        hostDid: 'did:plc:host123',
        targetIdentity: 'did:plc:cohost1',
      });
      expect(result).toEqual({ ok: true });
      // Blocking a pending invitee strips their row too, so they can no longer
      // accept their way back to host rights.
      const rows = await fakeDb.prisma.showHost.findMany({
        where: { did: 'did:plc:cohost1' },
      });
      expect(rows).toHaveLength(0);
      expect(await stage.isBlocked('sp1', 'did:plc:cohost1')).toBe(true);
    });

    it('still strips and kicks a blocked co-host when the revoke fails (502)', async () => {
      const stage = await import('@/lib/stage');
      fakeDb.reset();
      await seedCoHost('did:plc:cohost1');
      // A real space row so the revoke reaches LiveKit and can fail.
      fakeDb.seedSpace({ id: 'sp1', isLive: false });
      mockMuteParticipant.mockResolvedValueOnce(false);
      // mockIsParticipantConnected defaults to true: the co-host is still
      // connected, so the failed revoke must answer 502.

      await expect(
        stage.blockFromSpace({
          spaceId: 'sp1',
          hostDid: 'did:plc:host123',
          targetIdentity: 'did:plc:cohost1',
        })
      ).rejects.toMatchObject({ code: 'livekit_unavailable', status: 502 });

      // The block, the strip and the kick all happened before the 502 was
      // reported: a failed revoke must not leave a blocked co-host in the room.
      expect(await stage.isBlocked('sp1', 'did:plc:cohost1')).toBe(true);
      const rows = await fakeDb.prisma.showHost.findMany({
        where: { did: 'did:plc:cohost1' },
      });
      expect(rows).toHaveLength(0);
      expect(mockRemoveParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:cohost1');
    });

    it('re-attempts the revoke when a block is retried after a failed revoke', async () => {
      const stage = await import('@/lib/stage');
      fakeDb.reset();
      await seedCoHost('did:plc:cohost1');
      // A real space row so the revoke reaches LiveKit and can fail.
      fakeDb.seedSpace({ id: 'sp1', isLive: false });
      // LiveKit is down for the whole exchange: every revoke attempt fails.
      mockMuteParticipant.mockResolvedValue(false);
      // mockIsParticipantConnected defaults to true: the co-host is still
      // connected, so each failed revoke answers 502.

      // First attempt: the row is deleted and the revoke fails with 502.
      await expect(
        stage.blockFromSpace({
          spaceId: 'sp1',
          hostDid: 'did:plc:host123',
          targetIdentity: 'did:plc:cohost1',
        })
      ).rejects.toMatchObject({ code: 'livekit_unavailable', status: 502 });

      // Retry: the co-host row is already gone, but the revoke must still be
      // re-attempted — otherwise a failed revoke could never be confirmed.
      await expect(
        stage.blockFromSpace({
          spaceId: 'sp1',
          hostDid: 'did:plc:host123',
          targetIdentity: 'did:plc:cohost1',
        })
      ).rejects.toMatchObject({ code: 'livekit_unavailable', status: 502 });

      // Both attempts reached the revoke: the retry did not skip it just
      // because the co-host row was already deleted.
      expect(mockMuteParticipant).toHaveBeenCalledTimes(2);
    });
  });

  describe('co-hosts count toward the stage-size cap', () => {
    it('counts accepted co-hosts against the cap when inviting a speaker', async () => {
      const stage = await import('@/lib/stage');
      fakeDb.reset();
      // Cap of 3: host (1) + two co-hosts (2) already fills it, so a new
      // speaker invite must be refused even though no one is on stage yet.
      mockLimitsFor.mockResolvedValue({ maxStageSize: 3, plan: 'free' });
      await seedCoHost('did:plc:cohost1');
      await seedCoHost('did:plc:cohost2');

      await expect(
        stage.inviteToStage({
          spaceId: 'sp1',
          hostDid: 'did:plc:host123',
          targetIdentity: 'did:plc:listener',
        })
      ).rejects.toMatchObject({ code: 'stage_full', status: 409 });
    });

    it('refuses to unmute a co-host once the stage is over its cap', async () => {
      const stage = await import('@/lib/stage');
      fakeDb.reset();
      // Cap of 2: host (1) + one co-host (1) already fills it, so unmuting a
      // second co-host (who would take the next seat) must be refused.
      mockLimitsFor.mockResolvedValue({ maxStageSize: 2, plan: 'free' });
      await seedCoHost('did:plc:cohost1');
      await seedCoHost('did:plc:cohost2');

      await expect(
        stage.muteSpeaker({
          spaceId: 'sp1',
          hostDid: 'did:plc:host123',
          targetIdentity: 'did:plc:cohost2',
          muted: false,
        })
      ).rejects.toMatchObject({ code: 'stage_full', status: 409 });
    });
  });

  describe('mayHostAiring (issue #682 audit)', () => {
    const space = { id: 'sp1', hostId: 'did:plc:host123' };

    it('lets the owner host unconditionally', async () => {
      const { mayHostAiring } = await import('@/lib/cohosts');
      fakeDb.reset();
      await expect(mayHostAiring(space, 'did:plc:host123')).resolves.toMatchObject({
        allowed: true,
      });
    });

    it('refuses a non-co-host', async () => {
      const { mayHostAiring } = await import('@/lib/cohosts');
      fakeDb.reset();
      await expect(mayHostAiring(space, 'did:plc:stranger')).resolves.toMatchObject({
        allowed: false,
      });
    });

    it('lets an accepted co-host host while no airing is open (no charge yet)', async () => {
      const { mayHostAiring } = await import('@/lib/cohosts');
      fakeDb.reset();
      await seedCoHost('did:plc:cohost1');
      // No open session (default): admitted without taking a charge.
      await expect(mayHostAiring(space, 'did:plc:cohost1')).resolves.toMatchObject({
        allowed: true,
      });
      expect(mockClaimCoHostWeeklySlot).not.toHaveBeenCalled();
    });

    it('lets an accepted co-host host when their claim for the open airing succeeds', async () => {
      const { mayHostAiring } = await import('@/lib/cohosts');
      fakeDb.reset();
      await seedCoHost('did:plc:cohost1');
      mockGetOpenSession.mockResolvedValueOnce({ startedAt: new Date() });
      mockClaimCoHostWeeklySlot.mockResolvedValueOnce({ charged: true, overLimit: false });

      await expect(mayHostAiring(space, 'did:plc:cohost1')).resolves.toMatchObject({
        allowed: true,
      });
    });

    it('refuses an accepted co-host whose claim for the open airing fails', async () => {
      const { mayHostAiring } = await import('@/lib/cohosts');
      fakeDb.reset();
      await seedCoHost('did:plc:cohost1');
      mockGetOpenSession.mockResolvedValueOnce({ startedAt: new Date() });
      mockClaimCoHostWeeklySlot.mockResolvedValueOnce({ charged: false, overLimit: true });

      await expect(mayHostAiring(space, 'did:plc:cohost1')).resolves.toMatchObject({
        allowed: false,
      });
    });
  });
});
