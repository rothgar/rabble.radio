// @vitest-environment node
// Uses node:sqlite below; the node (not happy-dom) environment is what lets
// Vite externalise that built-in instead of trying to bundle it.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { Secp256k1Keypair } from '@atproto/crypto';
import worker from '../../labeler/src/index.js';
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
        body: JSON.stringify({ src: AT_URI, val: 'rabble:moderated' }),
      }),
      env as never,
      ctx,
    );
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as Record<string, unknown>;
    expect(createdBody.uri).toBe(AT_URI);
    expect(createdBody.val).toBe('rabble:moderated');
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
      labels: Array<{ uri: string; val: string; cts: string; sig: string; src: string }>;
    };
    expect(qBody.labels).toHaveLength(1);
    const label = qBody.labels[0];
    expect(label.uri).toBe(AT_URI);
    expect(label.val).toBe('rabble:moderated');
    expect(label.src).toBe(LABELER_DID);

    // 3. The signature verifies against the labeler's public key. The signed
    //    content is the canonical label object (src = the labeler's DID, uri =
    //    the AT URI), so verification must reconstruct the same object.
    const ok = await verifyLabel(
      keypair.publicKeyBytes(),
      { did: LABELER_DID, uri: AT_URI, cts: label.cts, val: label.val },
      label.sig,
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

  it('streams previously-emitted labels over subscribeLabels (SSE)', async () => {
    const res = await worker.fetch(
      new Request('http://labeler.test/xrpc/com.atproto.label.subscribeLabels'),
      env as never,
      ctx,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);
    const reader = res.body!.getReader();
    try {
      const { value } = await reader.read();
      const text = new TextDecoder().decode(value!);
      // The backfill must carry the label we emitted, as an SSE data frame.
      expect(text).toContain('data:');
      expect(text).toContain('rabble:moderated');
    } finally {
      await reader.cancel();
    }
  });
});
