// tests/lib/metrics.test.ts
//
// Show metrics: sessions, presence, reactions, likes and the roll-up into
// host/topic leaderboard rows. Prisma is mocked; every mocked write returns a
// marker so transactions can be inspected.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => {
  const marker = (op: string) => vi.fn((args: unknown) => ({ op, args }));
  return {
    sessionFindFirst: vi.fn(),
    sessionCreate: marker('showSession.create'),
    sessionUpdate: marker('showSession.update'),
    sessionUpdateMany: vi.fn(async () => ({ count: 1 })),
    sessionDelete: vi.fn(async () => undefined),
    sessionFindMany: vi.fn(),
    sessionTagCreateMany: vi.fn(async () => ({ count: 0 })),
    partFindUnique: vi.fn(),
    partCreate: marker('showParticipation.create'),
    partUpdate: marker('showParticipation.update'),
    partFindMany: vi.fn(),
    partGroupBy: vi.fn(),
    partCount: vi.fn(),
    reactionCreate: marker('showReaction.create'),
    likeCreate: vi.fn(),
    likeDeleteMany: vi.fn(),
    likeFindUnique: vi.fn(),
    spaceUpdate: marker('space.update'),
    spaceFindUnique: vi.fn(),
    hostUpsert: marker('hostTopicStats.upsert'),
    hostUpdateMany: marker('hostTopicStats.updateMany'),
    hostFindMany: vi.fn(),
    topicUpsert: marker('topicStats.upsert'),
    topicUpdateMany: marker('topicStats.updateMany'),
    topicFindMany: vi.fn(),
    userFindMany: vi.fn(),
    showHostFindMany: vi.fn(),
    transaction: vi.fn(async (ops: unknown[]) => ops),
    executeRaw: vi.fn(),
    warn: vi.fn(),
    flushSpaceReactions: vi.fn(async () => undefined),
  };
});

vi.mock('@/lib/reaction-buffer', () => ({
  flushSpaceReactions: m.flushSpaceReactions,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    showSession: {
      findFirst: m.sessionFindFirst,
      create: m.sessionCreate,
      update: m.sessionUpdate,
      updateMany: m.sessionUpdateMany,
      delete: m.sessionDelete,
      findMany: m.sessionFindMany,
    },
    showSessionTag: { createMany: m.sessionTagCreateMany },
    showParticipation: {
      findUnique: m.partFindUnique,
      create: m.partCreate,
      update: m.partUpdate,
      findMany: m.partFindMany,
      groupBy: m.partGroupBy,
      count: m.partCount,
    },
    showReaction: { create: m.reactionCreate },
    showLike: {
      create: m.likeCreate,
      deleteMany: m.likeDeleteMany,
      findUnique: m.likeFindUnique,
    },
    space: { update: m.spaceUpdate, findUnique: m.spaceFindUnique },
    hostTopicStats: {
      upsert: m.hostUpsert,
      updateMany: m.hostUpdateMany,
      findMany: m.hostFindMany,
    },
    topicStats: {
      upsert: m.topicUpsert,
      updateMany: m.topicUpdateMany,
      findMany: m.topicFindMany,
    },
    user: { findMany: m.userFindMany },
    showHost: { findMany: m.showHostFindMany },
    $transaction: m.transaction,
    $executeRaw: m.executeRaw,
  },
  toSqliteIso: (d: Date) => d.toISOString().replace('Z', '+00:00'),
}));

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: m.warn, error: vi.fn() },
}));

import {
  ALL_TOPICS,
  discardShowSession,
  endShowSession,
  getCumulativeCounts,
  getHostLeaderboard,
  getTunedInCounts,
  likeShow,
  markSessionClaimed,
  recordJoin,
  recordLeave,
  recordStageChange,
  startShowSession,
  unlikeShow,
} from '@/lib/metrics';

const T0 = new Date('2026-11-01T10:00:00Z');
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sess1',
    spaceId: 'sp1',
    hostDid: 'did:plc:host',
    tags: ['Music', 'Comedy'],
    startedAt: T0,
    endedAt: null,
    durationSeconds: 0,
    peakListeners: 0,
    uniqueListeners: 0,
    guestCount: 0,
    reactionCount: 0,
    likeCount: 0,
    claimed: true,
    // getLiveSession (issue #576: fail-closed on a missing join) joins this
    // row with the Space's isLive; a plain open session here is on a live
    // Space unless a test says otherwise (line below, `isLive: false`).
    space: { isLive: true },
    ...overrides,
  };
}

function participation(overrides: Record<string, unknown> = {}) {
  return {
    id: 'p1',
    sessionId: 'sess1',
    spaceId: 'sp1',
    identity: 'did:plc:bob',
    anonymous: false,
    role: 'listener',
    joinedAt: T0,
    leftAt: null,
    stageSeconds: 0,
    stageSince: null,
    listenSeconds: 0,
    listenSince: T0,
    ...overrides,
  };
}

const ops = (calls: { mock: { results: { value: unknown }[] } }) =>
  calls.mock.results.map((r) => r.value);

beforeEach(() => {
  vi.clearAllMocks();
  m.partCount.mockResolvedValue(0);
  m.showHostFindMany.mockResolvedValue([]);
});

describe('startShowSession', () => {
  it('returns the already-open session instead of opening another, and reports it was not created', async () => {
    m.sessionFindFirst.mockResolvedValueOnce(session());
    const { session: s, created } = await startShowSession({
      spaceId: 'sp1',
      hostDid: 'did:plc:host',
      tags: ['Music'],
    });
    expect(s?.id).toBe('sess1');
    expect(created).toBe(false);
    expect(m.sessionCreate).not.toHaveBeenCalled();
  });

  // A non-live Space with an open session is not this function's call to
  // make (issue #588 follow-up, caught in review): `startShowSession` uses
  // the raw `getOpenSession`, not the `isLive`-guarded `getLiveSession`, so
  // a concurrent "start" that already created and claimed a session here
  // converges on it rather than opening -- and paying for -- a second one,
  // even in the window before that session's own `setSpaceLive(true)`
  // lands. Reuse is gated on `claimed` alone (#555, tested above and in
  // tests/api/live-orphaned-session.test.ts), not on `isLive`.

  it('creates a session with a snapshot of the tags, and reports it was created', async () => {
    // Fast-path read finds no open session; the conditional insert then writes
    // the row (issue #682 re-audit) and the tags are snapshotted alongside it.
    m.sessionFindFirst.mockResolvedValueOnce(null);
    m.executeRaw.mockResolvedValueOnce(1);
    const { created } = await startShowSession({
      spaceId: 'sp1',
      hostDid: 'did:plc:host',
      tags: ['Music'],
      claimed: true,
      now: T0,
    });
    expect(created).toBe(true);
    // Opened by one atomic conditional insert, not a plain create…
    expect(m.executeRaw).toHaveBeenCalledTimes(1);
    // …and the tag snapshot is written as its own rows.
    expect(m.sessionTagCreateMany).toHaveBeenCalledWith({
      data: [{ sessionId: expect.any(String), tag: 'Music' }],
    });
  });

  it('creates a session unclaimed by default', async () => {
    m.sessionFindFirst.mockResolvedValueOnce(null);
    m.executeRaw.mockResolvedValueOnce(1);
    await startShowSession({ spaceId: 'sp1', hostDid: 'did:plc:host', tags: [], now: T0 });
    // The session is still opened by the conditional insert; with no tags there
    // is nothing to snapshot, so no tag rows are written.
    expect(m.executeRaw).toHaveBeenCalledTimes(1);
    expect(m.sessionTagCreateMany).not.toHaveBeenCalled();
  });

  it('converges on an open unclaimed orphan instead of opening a second session beside it (#555, #682 re-audit)', async () => {
    // The fast-path read sees an unclaimed orphan; the conditional insert is a
    // no-op because an open session already exists, so we converge on the
    // orphan rather than open a second session beside it. The caller (route.ts)
    // then claims a slot and marks it claimed, so it is never a free show.
    m.sessionFindFirst
      .mockResolvedValueOnce(session({ claimed: false })) // fast-path read
      .mockResolvedValueOnce(session({ claimed: false })); // re-fetch after the no-op insert
    m.executeRaw.mockResolvedValueOnce(0); // no-op: an open session already exists
    const { session: s, created } = await startShowSession({
      spaceId: 'sp1',
      hostDid: 'did:plc:host',
      tags: ['Music'],
      claimed: true,
      now: T0,
    });
    expect(created).toBe(false);
    expect(s?.id).toBe('sess1'); // converged on the orphan, not a fresh session
    expect(m.executeRaw).toHaveBeenCalledTimes(1);
    expect(m.sessionTagCreateMany).not.toHaveBeenCalled();
  });

  it('never throws when the database is down, and reports it was not created', async () => {
    m.sessionFindFirst.mockRejectedValueOnce(new Error('db down'));
    await expect(
      startShowSession({ spaceId: 'sp1', hostDid: 'did:plc:host', tags: [] })
    ).resolves.toEqual({ session: undefined, created: false });
    expect(m.warn).toHaveBeenCalledWith('metrics.session.start_failed', expect.anything());
  });
});

describe('discardShowSession', () => {
  it('deletes the session row and reports it happened', async () => {
    await expect(discardShowSession('sess1')).resolves.toBe(true);
    expect(m.sessionDelete).toHaveBeenCalledWith({ where: { id: 'sess1' } });
  });

  it('never throws when the database is down, and reports the delete did not happen (issue #607)', async () => {
    m.sessionDelete.mockRejectedValueOnce(new Error('db down'));
    await expect(discardShowSession('sess1')).resolves.toBe(false);
    expect(m.warn).toHaveBeenCalledWith('metrics.session.discard_failed', expect.anything());
  });
});

describe('markSessionClaimed', () => {
  it('marks the session claimed and reports the win when a row flips', async () => {
    m.sessionUpdateMany.mockResolvedValueOnce({ count: 1 });
    await expect(markSessionClaimed('sess1')).resolves.toBe(true);
    expect(m.sessionUpdateMany).toHaveBeenCalledWith({
      where: { id: 'sess1', claimed: false },
      data: { claimed: true },
    });
  });

  it('reports the loss when the row was already claimed (issue #772)', async () => {
    m.sessionUpdateMany.mockResolvedValueOnce({ count: 0 });
    await expect(markSessionClaimed('sess1')).resolves.toBe(false);
  });

  it('throws when the database is down, unlike the rest of this file (issue #603)', async () => {
    m.sessionUpdateMany.mockImplementationOnce(() => {
      throw new Error('db down');
    });
    await expect(markSessionClaimed('sess1')).rejects.toThrow('db down');
  });
});

describe('recordJoin', () => {
  it('does nothing when the space is not live', async () => {
    m.sessionFindFirst.mockResolvedValueOnce(null);
    await recordJoin({ spaceId: 'sp1', identity: 'did:plc:bob', role: 'listener' });
    expect(m.partCreate).not.toHaveBeenCalled();
    expect(m.partFindUnique).not.toHaveBeenCalled();
  });

  it('does not accrue a join on an orphan session left open on a non-live Space (issue #588)', async () => {
    m.sessionFindFirst.mockResolvedValueOnce(session({ space: { isLive: false } }));
    await recordJoin({ spaceId: 'sp1', identity: 'anon:abc', role: 'listener', now: T0 });
    expect(m.partCreate).not.toHaveBeenCalled();
    expect(m.partFindUnique).not.toHaveBeenCalled();
  });

  it('creates a participation and raises the peak', async () => {
    m.sessionFindFirst.mockResolvedValueOnce(session({ peakListeners: 1 }));
    m.partFindUnique.mockResolvedValueOnce(null);
    m.partCount.mockResolvedValueOnce(2);
    await recordJoin({ spaceId: 'sp1', identity: 'anon:abc', role: 'listener', now: T0 });
    expect(m.partCreate).toHaveBeenCalledWith({
      data: {
        sessionId: 'sess1',
        spaceId: 'sp1',
        identity: 'anon:abc',
        anonymous: true,
        role: 'listener',
        joinedAt: T0,
        stageSince: null,
        listenSince: T0,
      },
    });
    // Every host (owner plus co-hosts) is left out of the peak count.
    expect(m.partCount).toHaveBeenCalledWith({
      where: { sessionId: 'sess1', leftAt: null, NOT: { identity: { in: ['did:plc:host'] } } },
    });
    expect(m.sessionUpdate).toHaveBeenCalledWith({
      where: { id: 'sess1' },
      data: { peakListeners: 2 },
    });
  });

  it('leaves co-hosts out of the peak listener count (issue #864)', async () => {
    m.sessionFindFirst.mockResolvedValueOnce(session({ peakListeners: 1 }));
    m.partFindUnique.mockResolvedValueOnce(null);
    m.partCount.mockResolvedValueOnce(2);
    m.showHostFindMany.mockResolvedValueOnce([{ did: 'did:plc:cohost' }]);
    await recordJoin({ spaceId: 'sp1', identity: 'anon:abc', role: 'listener', now: T0 });
    // The owner and the accepted co-host are both excluded from the peak.
    expect(m.partCount).toHaveBeenCalledWith({
      where: {
        sessionId: 'sess1',
        leftAt: null,
        NOT: { identity: { in: ['did:plc:host', 'did:plc:cohost'] } },
      },
    });
  });

  it('starts the stage clock for the host and keeps the peak when not exceeded', async () => {
    m.sessionFindFirst.mockResolvedValueOnce(session({ peakListeners: 3 }));
    m.partFindUnique.mockResolvedValueOnce(null);
    m.partCount.mockResolvedValueOnce(1);
    await recordJoin({ spaceId: 'sp1', identity: 'did:plc:host', role: 'host', now: T0 });
    expect(m.partCreate.mock.calls[0][0]).toMatchObject({
      data: { role: 'host', anonymous: false, stageSince: T0, listenSince: null },
    });
    expect(m.sessionUpdate).not.toHaveBeenCalled();
  });

  it('reopens a returning participant and keeps the highest role', async () => {
    m.sessionFindFirst.mockResolvedValueOnce(session());
    m.partFindUnique.mockResolvedValueOnce(
      participation({ role: 'speaker', leftAt: at(60), stageSince: null, listenSince: null })
    );
    await recordJoin({ spaceId: 'sp1', identity: 'did:plc:bob', role: 'listener', now: at(120) });
    expect(m.partUpdate).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { leftAt: null, role: 'speaker', stageSince: null, listenSeconds: 0, listenSince: at(120) },
    });
  });
});

describe('getTunedInCounts', () => {
  it('returns an empty map without querying for an empty list', async () => {
    expect(await getTunedInCounts([])).toEqual(new Map());
    expect(m.sessionFindMany).not.toHaveBeenCalled();
  });

  it('counts participants other than the host, per space, only for open sessions', async () => {
    m.sessionFindMany.mockResolvedValueOnce([
      { id: 'sess1', spaceId: 'sp1', hostDid: 'did:plc:host1' },
      { id: 'sess2', spaceId: 'sp2', hostDid: 'did:plc:host2' },
    ]);
    m.partCount.mockResolvedValueOnce(5).mockResolvedValueOnce(0);
    const out = await getTunedInCounts(['sp1', 'sp2', 'sp3']);
    expect(m.sessionFindMany).toHaveBeenCalledWith({
      where: { spaceId: { in: ['sp1', 'sp2', 'sp3'] }, endedAt: null },
      select: { id: true, spaceId: true, hostDid: true },
    });
    expect(m.partCount).toHaveBeenCalledWith({
      where: { sessionId: 'sess1', NOT: { identity: 'did:plc:host1' } },
    });
    expect(m.partCount).toHaveBeenCalledWith({
      where: { sessionId: 'sess2', NOT: { identity: 'did:plc:host2' } },
    });
    expect(out.get('sp1')).toBe(5);
    expect(out.get('sp2')).toBe(0);
    expect(out.has('sp3')).toBe(false);
  });

  it('counts a participant who already left (cumulative, not live occupancy)', async () => {
    m.sessionFindMany.mockResolvedValueOnce([{ id: 'sess1', spaceId: 'sp1', hostDid: 'did:plc:host' }]);
    m.partCount.mockResolvedValueOnce(3);
    const out = await getTunedInCounts(['sp1']);
    expect(m.partCount).toHaveBeenCalledWith({
      where: { sessionId: 'sess1', NOT: { identity: 'did:plc:host' } },
    });
    expect(out.get('sp1')).toBe(3);
  });
});

describe('getCumulativeCounts', () => {
  it('returns an empty map without querying for an empty list', async () => {
    expect(await getCumulativeCounts([])).toEqual(new Map());
    expect(m.partGroupBy).not.toHaveBeenCalled();
  });

  it('groups by identity in the database instead of pulling every row into memory', async () => {
    // Bob and Carol, not the host: audience is 2. Bob reached the stage: hosts is 1.
    m.partGroupBy
      .mockResolvedValueOnce([{ identity: 'did:plc:bob' }, { identity: 'did:plc:carol' }])
      .mockResolvedValueOnce([{ identity: 'did:plc:bob' }]);
    const out = await getCumulativeCounts([{ id: 'sp1', hostDid: 'did:plc:host' }]);
    expect(m.partGroupBy).toHaveBeenCalledWith({
      by: ['identity'],
      where: { spaceId: 'sp1', NOT: { identity: 'did:plc:host' } },
    });
    expect(m.partGroupBy).toHaveBeenCalledWith({
      by: ['identity'],
      where: { spaceId: 'sp1', role: { in: ['speaker', 'host'] } },
    });
    expect(out.get('sp1')).toEqual({ hostsCount: 1, audienceCount: 2 });
  });

  it('counts a listener as a host once they ever reached the stage in any session', async () => {
    // Bob only reached speaker in one of two sessions; groupBy still returns
    // him once for the hosts query since the filter matches at least one row.
    m.partGroupBy
      .mockResolvedValueOnce([{ identity: 'did:plc:bob' }])
      .mockResolvedValueOnce([{ identity: 'did:plc:host' }, { identity: 'did:plc:bob' }]);
    const out = await getCumulativeCounts([{ id: 'sp1', hostDid: 'did:plc:host' }]);
    expect(out.get('sp1')).toEqual({ hostsCount: 2, audienceCount: 1 });
  });

  it('queries each space independently', async () => {
    m.partGroupBy
      .mockResolvedValueOnce([{ identity: 'did:plc:bob' }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const out = await getCumulativeCounts([
      { id: 'sp1', hostDid: 'did:plc:host1' },
      { id: 'sp2', hostDid: 'did:plc:host2' },
    ]);
    expect(out.get('sp1')).toEqual({ hostsCount: 0, audienceCount: 1 });
    expect(out.get('sp2')).toEqual({ hostsCount: 0, audienceCount: 0 });
  });
});

describe('recordLeave', () => {
  it('closes the participation and banks stage time', async () => {
    m.sessionFindFirst.mockResolvedValueOnce(session());
    m.partFindUnique.mockResolvedValueOnce(
      participation({ role: 'speaker', stageSeconds: 10, stageSince: at(100), listenSince: null })
    );
    await recordLeave({ spaceId: 'sp1', identity: 'did:plc:bob', now: at(160) });
    expect(m.partUpdate).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { leftAt: at(160), stageSeconds: 70, stageSince: null, listenSeconds: 0, listenSince: null },
    });
  });

  it('banks listening time for a plain listener leaving the room', async () => {
    m.sessionFindFirst.mockResolvedValueOnce(session());
    m.partFindUnique.mockResolvedValueOnce(participation({ listenSince: at(100) }));
    await recordLeave({ spaceId: 'sp1', identity: 'did:plc:bob', now: at(160) });
    expect(m.partUpdate).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { leftAt: at(160), stageSeconds: 0, stageSince: null, listenSeconds: 60, listenSince: null },
    });
  });

  it('ignores unknown or already-departed participants', async () => {
    m.sessionFindFirst.mockResolvedValue(session());
    m.partFindUnique.mockResolvedValueOnce(null);
    await recordLeave({ spaceId: 'sp1', identity: 'did:plc:nobody' });
    m.partFindUnique.mockResolvedValueOnce(participation({ leftAt: at(5) }));
    await recordLeave({ spaceId: 'sp1', identity: 'did:plc:bob' });
    expect(m.partUpdate).not.toHaveBeenCalled();
  });

  it('a leave-and-rejoin never counts the away gap as listening', async () => {
    // Listens from T0, leaves at 100s (banks 100s), is away for 1000s, then
    // rejoins at 1100s and listens another 50s: total listening is 150s, not
    // the 1150s that `leftAt - joinedAt` on the single row would give.
    m.sessionFindFirst.mockResolvedValue(session());
    m.partFindUnique.mockResolvedValueOnce(participation({ listenSince: T0 }));
    await recordLeave({ spaceId: 'sp1', identity: 'did:plc:bob', now: at(100) });
    expect(m.partUpdate).toHaveBeenNthCalledWith(1, {
      where: { id: 'p1' },
      data: { leftAt: at(100), stageSeconds: 0, stageSince: null, listenSeconds: 100, listenSince: null },
    });

    m.partFindUnique.mockResolvedValueOnce(
      participation({ leftAt: at(100), listenSeconds: 100, listenSince: null })
    );
    m.partCount.mockResolvedValueOnce(1);
    await recordJoin({ spaceId: 'sp1', identity: 'did:plc:bob', role: 'listener', now: at(1100) });
    expect(m.partUpdate).toHaveBeenNthCalledWith(2, {
      where: { id: 'p1' },
      data: { leftAt: null, role: 'listener', stageSince: null, listenSeconds: 100, listenSince: at(1100) },
    });

    m.partFindUnique.mockResolvedValueOnce(
      participation({ leftAt: null, listenSeconds: 100, listenSince: at(1100) })
    );
    await recordLeave({ spaceId: 'sp1', identity: 'did:plc:bob', now: at(1150) });
    expect(m.partUpdate).toHaveBeenNthCalledWith(3, {
      where: { id: 'p1' },
      data: { leftAt: at(1150), stageSeconds: 0, stageSince: null, listenSeconds: 150, listenSince: null },
    });
  });
});

describe('recordStageChange', () => {
  it('promotes a listener and starts the clock', async () => {
    m.sessionFindFirst.mockResolvedValueOnce(session());
    m.partFindUnique.mockResolvedValueOnce(participation());
    await recordStageChange({ spaceId: 'sp1', identity: 'did:plc:bob', onStage: true, now: at(30) });
    expect(m.partUpdate).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { role: 'speaker', stageSince: at(30), listenSeconds: 30, listenSince: null },
    });
  });

  it('banks stage time when stepping down but keeps the speaker role', async () => {
    m.sessionFindFirst.mockResolvedValueOnce(session());
    m.partFindUnique.mockResolvedValueOnce(
      participation({ role: 'speaker', stageSeconds: 5, stageSince: at(30), listenSince: null })
    );
    await recordStageChange({ spaceId: 'sp1', identity: 'did:plc:bob', onStage: false, now: at(90) });
    expect(m.partUpdate).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { stageSeconds: 65, stageSince: null, listenSince: at(90) },
    });
  });

  it('creates a speaker row for someone the join path never saw', async () => {
    m.sessionFindFirst.mockResolvedValueOnce(session());
    m.partFindUnique.mockResolvedValueOnce(null);
    await recordStageChange({ spaceId: 'sp1', identity: 'did:plc:guest', onStage: true, now: at(30) });
    expect(m.partCreate.mock.calls[0][0]).toMatchObject({
      data: { identity: 'did:plc:guest', role: 'speaker', stageSince: at(30), listenSince: null },
    });
  });
});

describe('likeShow / unlikeShow', () => {
  const spaceRow = { id: 'sp1', hostId: 'did:plc:host', tags: [{ tag: 'Music' }], likeCount: 4 };

  it('creates the like and increments the space and live session', async () => {
    m.spaceFindUnique.mockResolvedValueOnce(spaceRow);
    m.likeCreate.mockResolvedValueOnce({});
    m.sessionFindFirst.mockResolvedValueOnce(session());
    m.transaction.mockImplementationOnce(async (sent: unknown[]) => [{ likeCount: 5 }, ...sent.slice(1)]);
    const result = await likeShow({ spaceId: 'sp1', did: 'did:plc:bob' });
    expect(result).toEqual({ liked: true, likeCount: 5 });
    const sent = m.transaction.mock.calls[0][0] as { op: string }[];
    expect(sent.map((o) => o.op)).toEqual(['space.update', 'showSession.update']);
  });

  it('credits the host and topic directly when no show is live', async () => {
    m.spaceFindUnique.mockResolvedValueOnce(spaceRow);
    m.likeCreate.mockResolvedValueOnce({});
    m.sessionFindFirst.mockResolvedValueOnce(null);
    m.transaction.mockImplementationOnce(async (sent: unknown[]) => [{ likeCount: 5 }, ...sent.slice(1)]);
    await likeShow({ spaceId: 'sp1', did: 'did:plc:bob' });
    const sent = m.transaction.mock.calls[0][0] as { op: string; args: { where: unknown } }[];
    expect(sent.map((o) => o.op)).toEqual([
      'space.update',
      'hostTopicStats.upsert',
      'hostTopicStats.upsert',
      'topicStats.upsert',
    ]);
    expect(sent[1].args.where).toEqual({ hostDid_tag: { hostDid: 'did:plc:host', tag: ALL_TOPICS } });
    expect(sent[2].args.where).toEqual({ hostDid_tag: { hostDid: 'did:plc:host', tag: 'Music' } });
  });

  it('is idempotent on a duplicate like', async () => {
    m.spaceFindUnique.mockResolvedValueOnce(spaceRow);
    m.likeCreate.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'P2002' }));
    const result = await likeShow({ spaceId: 'sp1', did: 'did:plc:bob' });
    expect(result).toEqual({ liked: true, likeCount: 4 });
    expect(m.transaction).not.toHaveBeenCalled();
  });

  it('rethrows other database errors', async () => {
    m.spaceFindUnique.mockResolvedValueOnce(spaceRow);
    m.likeCreate.mockRejectedValueOnce(new Error('boom'));
    await expect(likeShow({ spaceId: 'sp1', did: 'did:plc:bob' })).rejects.toThrow('boom');
  });

  it('unlike is a no-op when there was no like', async () => {
    m.spaceFindUnique.mockResolvedValueOnce(spaceRow);
    m.likeDeleteMany.mockResolvedValueOnce({ count: 0 });
    const result = await unlikeShow({ spaceId: 'sp1', did: 'did:plc:bob' });
    expect(result).toEqual({ liked: false, likeCount: 4 });
    expect(m.transaction).not.toHaveBeenCalled();
  });

  it('unlike decrements the space and the host/topic rows outside a live show', async () => {
    m.spaceFindUnique.mockResolvedValueOnce(spaceRow);
    m.likeDeleteMany.mockResolvedValueOnce({ count: 1 });
    m.sessionFindFirst.mockResolvedValueOnce(null);
    m.transaction.mockImplementationOnce(async (sent: unknown[]) => [{ likeCount: 3 }, ...sent.slice(1)]);
    const result = await unlikeShow({ spaceId: 'sp1', did: 'did:plc:bob' });
    expect(result).toEqual({ liked: false, likeCount: 3 });
    const sent = m.transaction.mock.calls[0][0] as { op: string }[];
    expect(sent.map((o) => o.op)).toEqual([
      'space.update',
      'hostTopicStats.updateMany',
      'hostTopicStats.updateMany',
      'topicStats.updateMany',
    ]);
  });
});

describe('endShowSession', () => {
  it('is a no-op without an open session', async () => {
    m.sessionFindFirst.mockResolvedValueOnce(null);
    await expect(endShowSession({ spaceId: 'sp1' })).resolves.toBeUndefined();
    expect(m.transaction).not.toHaveBeenCalled();
  });

  it('discards an orphan instead of rolling it up when its weekly show slot was never claimed (issue #588)', async () => {
    m.sessionFindFirst.mockResolvedValueOnce(session({ claimed: false }));
    m.partFindMany.mockResolvedValueOnce([]);
    m.spaceFindUnique.mockResolvedValueOnce({ audience: 'public' });
    await endShowSession({ spaceId: 'sp1', now: at(3600) });
    expect(m.sessionDelete).toHaveBeenCalledWith({ where: { id: 'sess1' } });
    expect(m.transaction).not.toHaveBeenCalled();
  });

  it('flushes buffered reactions before reading the session, so the roll-up sees them', async () => {
    m.sessionFindFirst.mockResolvedValueOnce(null);
    await endShowSession({ spaceId: 'sp1' });
    expect(m.flushSpaceReactions).toHaveBeenCalledWith('sp1');
    const flushOrder = m.flushSpaceReactions.mock.invocationCallOrder[0];
    const readOrder = m.sessionFindFirst.mock.invocationCallOrder[0];
    expect(flushOrder).toBeLessThan(readOrder);
  });

  it('closes stragglers, totals the show and rolls it up per topic', async () => {
    const now = at(3600);
    m.sessionFindFirst.mockResolvedValueOnce(session({ reactionCount: 7, likeCount: 2 }));
    const host = participation({
      id: 'ph',
      identity: 'did:plc:host',
      role: 'host',
      stageSince: T0,
      listenSince: null,
    });
    const guest = participation({
      id: 'pg',
      identity: 'did:plc:guest',
      role: 'speaker',
      stageSeconds: 100,
      stageSince: at(3000),
      listenSeconds: 3000,
      listenSince: null,
    });
    const anon = participation({ id: 'pa', identity: 'anon:1', anonymous: true, leftAt: at(500) });
    const listener = participation({ id: 'pl', identity: 'did:plc:bob' });
    // One read of everyone in the session; stillPresent (host, guest,
    // listener — anon already left) is derived from it in-memory, not a
    // second query (issue #557 review: no mutation before the generation
    // guard below has a chance to run).
    m.partFindMany.mockResolvedValueOnce([host, guest, anon, listener]);

    const result = await endShowSession({ spaceId: 'sp1', now });

    // Stragglers closed with stage and listening time banked.
    expect(m.partUpdate).toHaveBeenCalledWith({
      where: { id: 'pg' },
      data: { leftAt: now, stageSeconds: 700, stageSince: null, listenSeconds: 3000, listenSince: null },
    });
    expect(m.partUpdate).toHaveBeenCalledWith({
      where: { id: 'pl' },
      data: { leftAt: now, stageSeconds: 0, stageSince: null, listenSeconds: 3600, listenSince: null },
    });

    const sent = m.transaction.mock.calls[0][0] as { op: string; args: Record<string, unknown> }[];
    expect(sent[0]).toEqual({
      op: 'showSession.update',
      args: {
        where: { id: 'sess1' },
        data: { endedAt: now, durationSeconds: 3600, uniqueListeners: 3, guestCount: 1 },
      },
    });
    expect(sent[1]).toEqual({
      op: 'space.update',
      args: {
        where: { id: 'sp1' },
        data: {
          sessionCount: { increment: 1 },
          hostedSeconds: { increment: 3600 },
          totalListeners: { increment: 3 },
          lastLiveAt: now,
        },
      },
    });

    // Host rows for "*", Music, Comedy; one guest row per tag; topic rows for both tags.
    const hostRows = sent.filter(
      (o) => o.op === 'hostTopicStats.upsert' && (o.args.create as { hostDid: string }).hostDid === 'did:plc:host'
    );
    expect(hostRows.map((o) => (o.args.create as { tag: string }).tag)).toEqual([ALL_TOPICS, 'Music', 'Comedy']);
    expect(hostRows[0].args.update).toEqual({
      showsHosted: { increment: 1 },
      listeners: { increment: 3 },
      reactions: { increment: 7 },
      likes: { increment: 2 },
      hostedSeconds: { increment: 3600 },
      lastLiveAt: now,
    });
    const guestRows = sent.filter(
      (o) => o.op === 'hostTopicStats.upsert' && (o.args.create as { hostDid: string }).hostDid === 'did:plc:guest'
    );
    expect(guestRows).toHaveLength(3);
    expect(guestRows[0].args.create).toMatchObject({ guestAppearances: 1, guestSeconds: 700 });
    const topicRows = sent.filter((o) => o.op === 'topicStats.upsert');
    expect(topicRows.map((o) => (o.args.where as { tag: string }).tag)).toEqual(['Music', 'Comedy']);
    expect(topicRows[0].args.update).toMatchObject({ shows: { increment: 1 }, listeners: { increment: 3 } });

    expect(result).toEqual({
      ...session({ reactionCount: 7, likeCount: 2 }),
      endedAt: now,
      durationSeconds: 3600,
      uniqueListeners: 3,
      guestCount: 1,
    });
  });

  it('leaves a co-host out of the listener and guest counts (issue #864)', async () => {
    const now = at(3600);
    m.sessionFindFirst.mockResolvedValueOnce(session({ reactionCount: 0, likeCount: 0 }));
    m.spaceFindUnique.mockResolvedValueOnce({ audience: 'public' });
    // did:plc:cohost is an accepted co-host of this space, so it is a host,
    // not a guest or a listener.
    m.showHostFindMany.mockResolvedValueOnce([{ did: 'did:plc:cohost' }]);
    const host = participation({ id: 'ph', identity: 'did:plc:host', role: 'host', stageSince: T0, listenSince: null });
    const cohost = participation({ id: 'pc', identity: 'did:plc:cohost', role: 'speaker', stageSince: T0, listenSince: null });
    const guest = participation({ id: 'pg', identity: 'did:plc:guest', role: 'speaker', stageSince: T0, listenSince: null });
    const listener = participation({ id: 'pl', identity: 'did:plc:bob' });
    m.partFindMany.mockResolvedValueOnce([host, cohost, guest, listener]);

    const result = await endShowSession({ spaceId: 'sp1', now });

    // The co-host and the owner are hosts, not listeners: only the guest and
    // the plain listener count. The co-host is neither a guest nor a listener.
    expect(result).toMatchObject({ uniqueListeners: 2, guestCount: 1 });
    const sent = m.transaction.mock.calls[0][0] as { op: string; args: Record<string, unknown> }[];
    const close = sent.find((o) => o.op === 'showSession.update');
    expect(close).toMatchObject({ args: { data: { uniqueListeners: 2, guestCount: 1 } } });

    // The co-host gets no leaderboard row at all: not a guest row, and not the
    // owner's hosting row either.
    const cohostRows = sent.filter(
      (o) => o.op === 'hostTopicStats.upsert' && (o.args.create as { hostDid: string }).hostDid === 'did:plc:cohost'
    );
    expect(cohostRows).toHaveLength(0);
    // The real guest still gets its guest rows.
    const guestRows = sent.filter(
      (o) => o.op === 'hostTopicStats.upsert' && (o.args.create as { hostDid: string }).hostDid === 'did:plc:guest'
    );
    expect(guestRows.length).toBeGreaterThan(0);
  });

  it('skips the per-host and per-topic leaderboard rows for a restricted show (issue #331)', async () => {
    const now = at(3600);
    m.sessionFindFirst.mockResolvedValueOnce(session({ reactionCount: 7, likeCount: 2 }));
    m.spaceFindUnique.mockResolvedValueOnce({ audience: 'invited' });
    const host = participation({ id: 'ph', identity: 'did:plc:host', role: 'host', stageSince: T0 });
    m.partFindMany.mockResolvedValueOnce([host]);

    await endShowSession({ spaceId: 'sp1', now });

    const sent = m.transaction.mock.calls[0][0] as { op: string }[];
    expect(sent.map((o) => o.op)).toEqual(['showSession.update', 'space.update']);
    expect(m.spaceFindUnique).toHaveBeenCalledWith({
      where: { id: 'sp1' },
      select: { audience: true },
    });
  });

  it('never throws when the roll-up fails', async () => {
    m.sessionFindFirst.mockResolvedValueOnce(session());
    m.partFindMany.mockRejectedValueOnce(new Error('db down'));
    await expect(endShowSession({ spaceId: 'sp1' })).resolves.toBeUndefined();
    expect(m.warn).toHaveBeenCalledWith('metrics.session.end_failed', expect.anything());
  });

  describe('expectedGeneration (issue #557)', () => {
    it('closes the session through one conditional UPDATE when the Space is still at that generation', async () => {
      const now = at(3600);
      m.sessionFindFirst.mockResolvedValueOnce(session({ reactionCount: 7, likeCount: 2 }));
      const host = participation({ id: 'ph', identity: 'did:plc:host', role: 'host', stageSince: T0 });
      m.partFindMany.mockResolvedValueOnce([host]);
      m.executeRaw.mockResolvedValueOnce(1);

      const result = await endShowSession({ spaceId: 'sp1', now, expectedGeneration: 5 });

      expect(m.executeRaw).toHaveBeenCalledTimes(1);
      // The close already happened through $executeRaw, so the transaction
      // never gets its own showSession.update.
      const sent = m.transaction.mock.calls[0][0] as { op: string }[];
      expect(sent.some((o) => o.op === 'showSession.update')).toBe(false);
      expect(sent[0].op).toBe('space.update');
      expect(result).toMatchObject({ id: 'sess1', endedAt: now, durationSeconds: 3600 });
    });

    it('backs off, closing nor rolling anything up, when a concurrent start reused the session', async () => {
      const now = at(3600);
      m.sessionFindFirst.mockResolvedValueOnce(session({ reactionCount: 7, likeCount: 2 }));
      const host = participation({ id: 'ph', identity: 'did:plc:host', role: 'host', stageSince: T0 });
      m.partFindMany.mockResolvedValueOnce([host]);
      m.executeRaw.mockResolvedValueOnce(0);

      const result = await endShowSession({ spaceId: 'sp1', now, expectedGeneration: 5 });

      expect(result).toBeUndefined();
      expect(m.transaction).not.toHaveBeenCalled();
      // Review finding (issue #557): a losing end must not touch
      // ShowParticipation at all — doing so before the guard would freeze
      // the stage/listen clocks of everyone the winning "start" is about to
      // keep metering in this same, still-open session.
      expect(m.partUpdate).not.toHaveBeenCalled();
    });
  });
});

describe('getHostLeaderboard', () => {
  it('reads the all-topics rows by default and joins user profiles', async () => {
    m.hostFindMany.mockResolvedValueOnce([
      {
        hostDid: 'did:plc:host',
        tag: ALL_TOPICS,
        showsHosted: 3,
        guestAppearances: 1,
        likes: 2,
        reactions: 7,
        listeners: 40,
        hostedSeconds: 7200,
        guestSeconds: 300,
        lastLiveAt: T0,
      },
    ]);
    m.userFindMany.mockResolvedValueOnce([
      { did: 'did:plc:host', handle: 'alice.bsky.social', displayName: 'Alice', avatarUrl: null },
    ]);
    const board = await getHostLeaderboard();
    expect(m.hostFindMany).toHaveBeenCalledWith({
      where: { tag: ALL_TOPICS },
      orderBy: [{ listeners: 'desc' }, { showsHosted: 'desc' }, { hostDid: 'asc' }],
      take: 20,
    });
    expect(board).toHaveLength(1);
    expect(board[0].host).toEqual({
      did: 'did:plc:host',
      handle: 'alice.bsky.social',
      displayName: 'Alice',
      avatarUrl: null,
    });
    expect(board[0].listeners).toBe(40);
  });

  it('filters by topic, sorts by the requested column and clamps the limit', async () => {
    m.hostFindMany.mockResolvedValueOnce([]);
    await getHostLeaderboard({ tag: 'Music', sort: 'hostedSeconds', limit: 500 });
    expect(m.hostFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tag: 'Music' },
        orderBy: [{ hostedSeconds: 'desc' }, { showsHosted: 'desc' }, { hostDid: 'asc' }],
        take: 100,
      })
    );
    expect(m.userFindMany).not.toHaveBeenCalled();
  });
});

describe('getJoinedShows', () => {
  it('maps participations to the shows a user joined, excluding their own', async () => {
    const { getJoinedShows } = await import('@/lib/metrics');
    m.partFindMany.mockResolvedValueOnce([
      {
        sessionId: 'sess1',
        role: 'speaker',
        joinedAt: new Date('2026-11-01T10:00:00Z'),
        leftAt: new Date('2026-11-01T11:00:00Z'),
        stageSeconds: 600,
        session: {
          startedAt: new Date('2026-11-01T09:55:00Z'),
          endedAt: new Date('2026-11-01T11:00:00Z'),
          durationSeconds: 3900,
          uniqueListeners: 12,
          tags: [{ tag: 'Music' }],
          space: {
            id: 'sp1',
            title: 'Friday jams',
            status: 'expired',
            isLive: false,
            host: { did: 'did:plc:host', handle: 'alice.bsky.social', displayName: 'Alice', avatarUrl: null },
          },
        },
      },
    ]);
    const shows = await getJoinedShows('did:plc:me');
    expect(shows).toHaveLength(1);
    expect(shows[0]).toMatchObject({
      sessionId: 'sess1',
      role: 'speaker',
      stageSeconds: 600,
      space: { id: 'sp1', title: 'Friday jams', tags: ['Music'], host: { handle: 'alice.bsky.social' } },
    });
    expect(m.partFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { identity: 'did:plc:me', anonymous: false, session: { hostDid: { not: 'did:plc:me' } } },
      })
    );
  });
});

describe('getListenWindowUsage (issue #480)', () => {
  it('sums listenSeconds across rows in the window, including an open stretch', async () => {
    const { getListenWindowUsage } = await import('@/lib/metrics');
    m.partFindMany.mockResolvedValueOnce([
      { listenSeconds: 1800, listenSince: null, joinedAt: at(0) },
      { listenSeconds: 600, listenSince: at(1000), joinedAt: at(1000) },
    ]);
    const now = at(1300);
    const out = await getListenWindowUsage('did:plc:listener', T0, now);
    // 1800 + (600 + 300 open seconds)
    expect(out.secondsUsed).toBe(1800 + 600 + 300);
    expect(out.oldestJoinedAt).toEqual(at(0));
  });

  it('never counts stage time: rows carry listenSeconds only, stageSeconds is a different column', async () => {
    const { getListenWindowUsage } = await import('@/lib/metrics');
    m.partFindMany.mockResolvedValueOnce([{ listenSeconds: 120, listenSince: null, joinedAt: at(0) }]);
    const out = await getListenWindowUsage('did:plc:listener', T0, at(500));
    expect(out.secondsUsed).toBe(120);
  });

  it('excludes a session this identity hosts, at the query level', async () => {
    const { getListenWindowUsage } = await import('@/lib/metrics');
    m.partFindMany.mockResolvedValueOnce([]);
    await getListenWindowUsage('did:plc:host', T0, at(0));
    expect(m.partFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          identity: 'did:plc:host',
          OR: [{ leftAt: null }, { leftAt: { gte: T0 } }],
          session: { hostDid: { not: 'did:plc:host' } },
        },
      })
    );
  });

  it('is zero with no rows in the window', async () => {
    const { getListenWindowUsage } = await import('@/lib/metrics');
    m.partFindMany.mockResolvedValueOnce([]);
    const out = await getListenWindowUsage('did:plc:listener', T0, at(0));
    expect(out).toEqual({ secondsUsed: 0, oldestJoinedAt: null });
  });

  it('passes the window edge straight through as the query bound (leftAt gte since)', async () => {
    const { getListenWindowUsage } = await import('@/lib/metrics');
    m.partFindMany.mockResolvedValueOnce([]);
    const since = at(-60);
    await getListenWindowUsage('did:plc:listener', since, at(0));
    expect(m.partFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ OR: [{ leftAt: null }, { leftAt: { gte: since } }] }),
      })
    );
  });

  it('still meters a listener whose session is older than the window but who is listening now (issue #542)', async () => {
    const { getListenWindowUsage } = await import('@/lib/metrics');
    const since = at(-7 * 24 * 3600);
    m.partFindMany.mockResolvedValueOnce([
      { listenSeconds: 0, listenSince: at(-3600), joinedAt: at(-10 * 24 * 3600) },
    ]);
    const out = await getListenWindowUsage('did:plc:bob', since, at(0));
    expect(out.secondsUsed).toBe(3600); // the last hour, not zero
  });

  it('clips an open stretch that started before the window to the window edge (issue #542)', async () => {
    const { getListenWindowUsage } = await import('@/lib/metrics');
    const since = at(-7 * 24 * 3600);
    m.partFindMany.mockResolvedValueOnce([
      { listenSeconds: 0, listenSince: at(-10 * 24 * 3600), joinedAt: at(-10 * 24 * 3600) },
    ]);
    const out = await getListenWindowUsage('did:plc:bob', since, at(0));
    expect(out.secondsUsed).toBe(7 * 24 * 3600); // clipped to the window, not the full 10 days
    expect(out.oldestJoinedAt).toEqual(since); // resetsAt anchors to the window edge, not the real join
  });

  it('caps a pre-window row\'s banked listenSeconds at the wall-clock time the window has been open (issue #547)', async () => {
    const { getListenWindowUsage } = await import('@/lib/metrics');
    // Banked 2h ten days ago, then rejoined; the window itself has only been
    // open 100s, so at most 100s of that banked total could have happened
    // inside it.
    m.partFindMany.mockResolvedValueOnce([
      { listenSeconds: 7200, listenSince: null, joinedAt: at(-10 * 24 * 3600) },
    ]);
    const out = await getListenWindowUsage('did:plc:bob', T0, at(100));
    expect(out.secondsUsed).toBe(100); // not 7200: the old banked time no longer counts in full
  });

  it('does not cap a row that joined inside the window, even with a large banked total', async () => {
    const { getListenWindowUsage } = await import('@/lib/metrics');
    m.partFindMany.mockResolvedValueOnce([
      { listenSeconds: 1800, listenSince: null, joinedAt: at(0), leftAt: at(2000) },
    ]);
    const out = await getListenWindowUsage('did:plc:bob', T0, at(2000));
    expect(out.secondsUsed).toBe(1800);
  });
});
