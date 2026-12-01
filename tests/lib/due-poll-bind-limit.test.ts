// tests/lib/due-poll-bind-limit.test.ts
//
// The once-a-minute `?due=1` poll (src/app/api/me/reminders/route.ts,
// REMINDER_POLL_MS in src/components/ReminderToasts.tsx) used to fan out
// over every HostFollow and ShowFollow row a viewer has and spread each list
// straight into a Prisma `in:` filter on the live-space lookup.
// @prisma/adapter-d1 reports `maxBindValues: 98` (D1's own limit), and
// Prisma refused an over-wide query with P2029 — "The query parameter limit
// supported by your database is exceeded" — compiling the SQL, before it
// ever reached D1 (issue #325, #326). Host follows broke first, at 48 of
// them, because that one query spread the same list twice (`hostId: { in }`
// OR `speakers.some.identity.in`, src/lib/host-follows.ts). Bluesky follows
// are imported automatically (src/lib/follow-import.ts, issue #240), so an
// ordinary active account passes 48 without trying.
//
// show-follows.ts now filters through the follow row's own relation to its
// Space (a SQL join, no `in:` list at all). host-follows.ts has no such
// relation to join through, so it instead reads the live spaces first
// (bounded by who is on air right now, not by the viewer's follow count)
// and chunks whatever `in:` filters remain under D1's limit (BIND_CHUNK_SIZE).
//
// These run the real Prisma client through the real D1 adapter against a
// stub binding, so what's being checked is the limit prod hit, not a
// hand-counted parameter list.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaD1 } from '@prisma/adapter-d1';

const h = vi.hoisted(() => {
  const state = {
    ctx: {} as object,
    statements: [] as { sql: string; args: unknown[] }[],
    // Answers for the queries, in call order. Each entry is the row objects a
    // `findMany` should hand back; anything after the queue runs out is empty.
    results: [] as Record<string, unknown>[][],
  };
  // The slice of the D1 binding @prisma/adapter-d1 actually calls
  // (`prepare(sql).bind(...args)`, then `run()` / `raw({ columnNames: true })`).
  const stubDb = () => ({
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          state.statements.push({ sql, args });
          return {
            async run() {
              return { meta: { changes: 0 } };
            },
            async raw() {
              const rows = state.results.shift();
              if (!rows) return [[]];
              const columnNames = Object.keys(rows[0] ?? {});
              return [columnNames, ...rows.map((row) => columnNames.map((c) => row[c]))];
            },
          };
        },
      };
    },
    async exec() {},
  });
  return { state, stubDb };
});

vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => ({ env: { DB: h.stubDb() }, ctx: h.state.ctx }),
}));
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { takeDueHostFollows } from '@/lib/host-follows';
import { takeDueShowFollows } from '@/lib/show-follows';

/** The limit Prisma enforces for this adapter, read from the adapter itself. */
async function maxBindValues(): Promise<number> {
  const queryable = await new PrismaD1(h.stubDb() as never).connect();
  return queryable.getConnectionInfo?.().maxBindValues ?? Number.POSITIVE_INFINITY;
}

/** A fresh client (src/lib/db.ts caches one per request context) and seeded rows. */
function start(resultQueue: Record<string, unknown>[][]): void {
  vi.resetModules();
  h.state.ctx = {};
  h.state.statements.length = 0;
  h.state.results = resultQueue;
}

describe('the due poll stays inside D1 bind-parameter limit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('resolves a live followed host through the real client and adapter', async () => {
    start([
      [{ id: 'sp1', title: 'Live now', hostId: 'did:h' }], // Space.findMany
      [{ id: 1, did: 'did:h', handle: 'h.test', displayName: null, avatarUrl: null }], // host relation
      [], // speakers relation
      [{ hostDid: 'did:h' }], // HostFollow.findMany
    ]);
    await expect(takeDueHostFollows('did:a')).resolves.toEqual([
      { spaceId: 'sp1', title: 'Live now', host: { did: 'did:h', handle: 'h.test', displayName: null, avatarUrl: null } },
    ]);
  });

  it('resolves a live followed show through the real client and adapter', async () => {
    start([
      [{ spaceId: 'sp1', did: 'did:a' }], // ShowFollow.findMany, joined to Space.isLive
      [{ id: 'sp1', title: 'The Weekly Show', hostId: 'did:h' }], // space relation
      [{ id: 1, did: 'did:h', handle: 'h.test', displayName: null, avatarUrl: null }], // host relation
    ]);
    await expect(takeDueShowFollows('did:a')).resolves.toEqual([
      { spaceId: 'sp1', title: 'The Weekly Show', host: { did: 'did:h', handle: 'h.test', displayName: null, avatarUrl: null } },
    ]);
  });

  it('stays under the limit when hundreds of people are on air at once', async () => {
    // Not reproducible by follow count any more (that's the whole fix), so
    // this pushes on the axis host-follows.ts is now bound by instead: how
    // many distinct people are on stage across the live spaces right now.
    const speakers = Array.from({ length: 150 }, (_, i) => ({ spaceId: 'sp1', identity: `did:s${i}` }));
    start([
      [{ id: 'sp1', title: 'Live now', hostId: 'did:host0' }], // Space.findMany
      [{ id: 1, did: 'did:host0', handle: 'host0.test', displayName: null, avatarUrl: null }], // host relation
      speakers, // speakers relation: 150 on-air guests on one space
    ]);
    await expect(takeDueHostFollows('did:a')).resolves.toEqual([]);
    const limit = await maxBindValues();
    const widest = Math.max(0, ...h.state.statements.map((s) => s.args.length));
    expect(widest).toBeLessThanOrEqual(limit);
    // Confirms the chunking actually ran (one statement per 151 on-air dids
    // would itself have crossed the limit) rather than the scenario
    // trivially returning before ever querying HostFollow.
    const hostFollowQueries = h.state.statements.filter((s) => s.sql.includes('`HostFollow`'));
    expect(hostFollowQueries.length).toBeGreaterThan(1);
  });

  it('still works for a viewer under the limit', async () => {
    start([[]]);
    await expect(takeDueHostFollows('did:viewer')).resolves.toEqual([]);
    start([[]]);
    await expect(takeDueShowFollows('did:viewer')).resolves.toEqual([]);
  });
});
