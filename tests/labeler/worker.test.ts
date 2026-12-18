// @vitest-environment node
// Uses node:sqlite below; the node (not happy-dom) environment is what lets
// Vite externalise that built-in instead of trying to bundle it.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { Secp256k1Keypair } from '@atproto/crypto';
import worker, { RateLimiterDO } from '../../labeler/src/index.js';
import { verifyLabel } from '../../labeler/src/label.js';
import type { D1Like } from '../../labeler/src/store.js';

// Adapt node:sqlite's DatabaseSync to the D1Like interface the Worker uses, so
// the real SQL is exercised against a real (in-memory) SQLite database.
function makeD1(db: DatabaseSync): D1Like {
  return {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      const make = (bound: unknown[]) => ({
        bind: (...more: unknown[]) => make([...bound, ...more]),
        all: <T = unknown>() =>
          Promise.resolve({
            results: stmt.all(...(bound as never[])) as unknown as T[],
          }),
        first: <T = unknown>() =>
          Promise.resolve(stmt.get(...(bound as never[])) as unknown as T | null),
        run: async () => {
          stmt.run(...(bound as never[]));
        },
      });
      return make([]);
    },
  };
}

const SCHEMA = `
  CREATE TABLE labels (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    src TEXT NOT NULL,
    val TEXT NOT NULL,
    cts TEXT NOT NULL,
    sig TEXT NOT NULL
  );
`;

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

// A Durable-Object-namespace-shaped fake: just enough of the DO namespace for
// the worker's rateLimitOk() to drive, with the allow/deny decision fixed.
function rateLimiterNs(allowed: boolean) {
  return {
    idFromName: (name: string) => ({ toString: () => name }),
    get: () => ({
      fetch: async () =>
        new Response(JSON.stringify({ allowed }), {
          headers: { 'content-type': 'application/json' },
        }),
    }),
  };
}

const AT_URI = 'at://did:plc:rabble/app.bsky.feed.post/3abc';
// The labeler's identity is a dedicated Bluesky account (a did:plc DID).
const LABELER_DID = 'did:plc:rabblelabeler0000000000000000000000000000000000000000';

describe('labeler Worker (end-to-end)', () => {
  let db: DatabaseSync;
  let env: Record<string, unknown>;
  let ctx: { waitUntil: () => void; passThroughOnException: () => void };
  let keypair: Awaited<ReturnType<typeof Secp256k1Keypair.create>>;

  beforeAll(async () => {
    db = new DatabaseSync(':memory:');
    db.exec(SCHEMA);
    keypair = await Secp256k1Keypair.create({ exportable: true });
    const priv = await keypair.export();
    env = {
      DB: makeD1(db),
      LABELER_PRIVATE_KEY: b64(priv),
      LABELER_DID: LABELER_DID,
      LABELER_ADMIN_TOKEN: 'test-admin-token',
    };
    ctx = { waitUntil: () => {}, passThroughOnException: () => {} };
  });

  afterAll(() => db.close());

  it('returns 503 for every endpoint until it is provisioned', async () => {
    const unprovisioned = { DB: makeD1(db) };
    const res = await worker.fetch(
      new Request(
        'http://labeler.test/xrpc/com.atproto.label.queryLabels?uriPatterns=at%3A%2F%2Fx',
      ),
      unprovisioned as never,
      ctx,
    );
    expect(res.status).toBe(503);
  });

  it('emits a label, reads it back via queryLabels, and the signature verifies', async () => {
    // 1. Emit a label through the authenticated admin endpoint.
    const created = await worker.fetch(
      new Request('http://labeler.test/admin/labels', {
        method: 'POST',
        headers: { authorization: 'Bearer test-admin-token' },
        body: JSON.stringify({ src: AT_URI, val: 'music' }),
      }),
      env as never,
      ctx,
    );
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as Record<string, unknown>;
    expect(createdBody.uri).toBe(AT_URI);
    expect(createdBody.val).toBe('music');
    // The label is attributed to the labeler's own DID (a did:plc).
    expect(createdBody.src).toBe(LABELER_DID);

    // 2. Read it back through the XRPC queryLabels endpoint.
    const q = await worker.fetch(
      new Request(
        `http://labeler.test/xrpc/com.atproto.label.queryLabels?uriPatterns=${encodeURIComponent(AT_URI)}`,
      ),
      env as never,
      ctx,
    );
    expect(q.status).toBe(200);
    const qBody = (await q.json()) as {
      labels: Array<{
        uri: string;
        val: string;
        cts: string;
        sig: { $bytes: string };
        src: string;
      }>;
    };
    expect(qBody.labels).toHaveLength(1);
    const label = qBody.labels[0];
    expect(label.uri).toBe(AT_URI);
    expect(label.val).toBe('music');
    expect(label.src).toBe(LABELER_DID);

    // 3. The signature verifies against the labeler's public key. The signed
    //    content is the canonical label object (src = the labeler's DID, uri =
    //    the AT URI), so verification must reconstruct the same object.
    //
    // The XRPC JSON form encodes a `bytes` field as {"$bytes": "<base64>"};
    // convert that standard base64 to the base64url form verifyLabel expects.
    const sigB64Url = label.sig.$bytes
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    const ok = await verifyLabel(
      keypair.publicKeyBytes(),
      { did: LABELER_DID, uri: AT_URI, cts: label.cts, val: label.val },
      sigB64Url,
    );
    expect(ok).toBe(true);
  });

  it('rejects label creation without the admin token', async () => {
    const res = await worker.fetch(
      new Request('http://labeler.test/admin/labels', {
        method: 'POST',
        body: JSON.stringify({ src: AT_URI, val: 'x' }),
      }),
      env as never,
      ctx,
    );
    expect(res.status).toBe(401);
  });

  it('pushes the backfill to a new subscriber over subscribeLabels', async () => {
    // The Worker drives the Cloudflare WebSocket-server API (WebSocketPair +
    // the `webSocket` Response option), neither of which exists in Node. Install
    // a fake so the subscription path can be exercised end to end.
    const serverEnd = {
      sent: [] as Uint8Array[],
      closed: false,
      send(data: Uint8Array) {
        this.sent.push(data);
      },
      close() {
        this.closed = true;
      },
    };
    // A client end that "disconnects" immediately: its async iterator ends at
    // once, which is enough to drive the backfill without a live socket.
    const clientEnd = {
      [Symbol.asyncIterator]() {
        return { next: () => Promise.resolve({ done: true, value: undefined }) };
      },
    };
    const RealPair = (globalThis as Record<string, unknown>).WebSocketPair;
    (globalThis as Record<string, unknown>).WebSocketPair = function () {
      return [clientEnd, serverEnd];
    };

    try {
      // The handler finishes by returning a 101 "Switching Protocols" response,
      // which Node's Response constructor rejects (it only allows 200-599). The
      // backfill is pushed *before* that response is built, so we swallow the
      // expected throw and assert on what was pushed to the socket.
      await worker
        .fetch(
          new Request('http://labeler.test/xrpc/com.atproto.label.subscribeLabels', {
            headers: { Upgrade: 'websocket', Connection: 'upgrade' },
          }),
          env as never,
          ctx,
        )
        .catch(() => {
          /* the 101 upgrade response cannot be built in Node; that's expected */
        });

      // The backfill is pushed asynchronously by the push loop; wait for it.
      for (let i = 0; i < 200 && serverEnd.sent.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 5));
      }
      expect(serverEnd.sent.length).toBeGreaterThan(0);

      // The backfill frame is a CBOR header + body; the label value we emitted
      // earlier must appear in the encoded bytes.
      const text = new TextDecoder().decode(serverEnd.sent[0]);
      expect(text).toContain('music');
    } finally {
      (globalThis as Record<string, unknown>).WebSocketPair = RealPair;
    }
  });

  it('rejects a non-upgrade request to subscribeLabels with 400', async () => {
    // A plain GET (no WebSocket upgrade headers) is not a valid subscription,
    // so it is rejected before any socket is created.
    const res = await worker.fetch(
      new Request('http://labeler.test/xrpc/com.atproto.label.subscribeLabels'),
      env as never,
      ctx,
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/websocket upgrade/i);
  });

  it('rejects queryLabels over the pattern cap with 400 and runs no query', async () => {
    let prepared = false;
    // If the cap were bypassed, store.query would call prepare(); flag it so the
    // test fails loudly if a query is ever attempted past the cap.
    const guardedDb: D1Like = {
      prepare() {
        prepared = true;
        throw new Error('no query should run when over the pattern cap');
      },
    };
    // Well over the cap (50 in the worker) so the request is unambiguously
    // over the limit regardless of the exact cap value.
    const patterns = Array.from(
      { length: 1000 },
      (_, i) => `at://did:plc:x/app.bsky.feed.post/${i}`,
    ).join(',');
    const res = await worker.fetch(
      new Request(
        `http://labeler.test/xrpc/com.atproto.label.queryLabels?uriPatterns=${encodeURIComponent(patterns)}`,
      ),
      { ...env, DB: guardedDb } as never,
      ctx,
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/too many uriPatterns/i);
    expect(prepared).toBe(false);
  });

  it('returns a 500 JSON error (not an unhandled throw) when the store query fails', async () => {
    // A D1Like whose every statement throws, standing in for a D1 outage.
    const stmt = {
      bind: (..._args: unknown[]) => stmt,
      all: async () => {
        throw new Error('d1 down');
      },
      first: async () => {
        throw new Error('d1 down');
      },
      run: async () => {
        throw new Error('d1 down');
      },
    };
    const failingDb: D1Like = { prepare: () => stmt };
    const res = await worker.fetch(
      new Request(
        `http://labeler.test/xrpc/com.atproto.label.queryLabels?uriPatterns=${encodeURIComponent(AT_URI)}`,
      ),
      { ...env, DB: failingDb } as never,
      ctx,
    );
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/failed to query labels/i);
  });

  it('returns 429 from queryLabels when the rate limiter denies', async () => {
    const res = await worker.fetch(
      new Request(
        `http://labeler.test/xrpc/com.atproto.label.queryLabels?uriPatterns=${encodeURIComponent(AT_URI)}`,
      ),
      { ...env, RATE_LIMITER: rateLimiterNs(false) } as never,
      ctx,
    );
    expect(res.status).toBe(429);
  });

  it('returns 429 from subscribeLabels when the rate limiter denies', async () => {
    const res = await worker.fetch(
      new Request('http://labeler.test/xrpc/com.atproto.label.subscribeLabels'),
      { ...env, RATE_LIMITER: rateLimiterNs(false) } as never,
      ctx,
    );
    expect(res.status).toBe(429);
  });

  it('serves queryLabels normally when the rate limiter allows', async () => {
    const res = await worker.fetch(
      new Request(
        `http://labeler.test/xrpc/com.atproto.label.queryLabels?uriPatterns=${encodeURIComponent(AT_URI)}`,
      ),
      { ...env, RATE_LIMITER: rateLimiterNs(true) } as never,
      ctx,
    );
    expect(res.status).toBe(200);
  });

  it('RateLimiterDO admits requests until the per-window limit, then denies', async () => {
    const limiter = new RateLimiterDO();
    const results: boolean[] = [];
    for (let i = 0; i < 100; i++) {
      const res = await limiter.fetch(new Request('http://ratelimit/check'));
      results.push(((await res.json()) as { allowed: boolean }).allowed);
    }
    // The first request in a fresh window is admitted, some are admitted, and
    // the window's limit is eventually hit (the limit is well under 100).
    expect(results[0]).toBe(true);
    expect(results).toContain(true);
    expect(results[results.length - 1]).toBe(false);
    // Once it starts denying, it keeps denying for the rest of the window.
    const firstDeny = results.indexOf(false);
    expect(results.slice(firstDeny)).toEqual(
      Array(results.length - firstDeny).fill(false),
    );
  });
});
