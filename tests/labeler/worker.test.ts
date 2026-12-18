// @vitest-environment node
// Uses node:sqlite below; the node (not happy-dom) environment is what lets
// Vite externalise that built-in instead of trying to bundle it.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import worker from '../../labeler/src/index.js';
import {
  generateKeyPair,
  exportPrivateKeyPkcs8,
  exportPublicKeyRaw,
  importPublicKey,
} from '../../labeler/src/ed25519.js';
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

// Decode a `z`-prefixed multibase (base64url) string back to raw bytes.
function decodeMultibase(s: string): Uint8Array {
  expect(s[0]).toBe('z');
  const b64 = s.slice(1).replace(/-/g, '+').replace(/_/g, '/');
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

const AT_URI = 'at://did:plc:rabble/app.bsky.feed.post/3abc';

describe('labeler Worker (end-to-end)', () => {
  let db: DatabaseSync;
  let env: Record<string, unknown>;
  let ctx: { waitUntil: () => void; passThroughOnException: () => void };

  beforeAll(async () => {
    db = new DatabaseSync(':memory:');
    db.exec(SCHEMA);
    const { privateKey, publicKey } = await generateKeyPair();
    const pkcs8 = await exportPrivateKeyPkcs8(privateKey);
    const pubRaw = await exportPublicKeyRaw(publicKey);
    env = {
      DB: makeD1(db),
      LABELER_PRIVATE_KEY: b64(pkcs8),
      LABELER_PUBLIC_KEY: b64(pubRaw),
      LABELER_ADMIN_TOKEN: 'test-admin-token',
    };
    ctx = { waitUntil: () => {}, passThroughOnException: () => {} };
  });

  afterAll(() => db.close());

  it('serves a DID document exposing the Ed25519 key and a labeler service', async () => {
    const res = await worker.fetch(
      new Request('http://labeler.test/.well-known/did.json'),
      env as never,
      ctx,
    );
    expect(res.status).toBe(200);
    const doc = (await res.json()) as Record<string, unknown>;
    expect(doc.id).toBe('did:web:labeler.test');
    const vm = (doc.verificationMethod as Array<Record<string, string>>)[0];
    expect(vm.type).toBe('Ed25519VerificationKey2022');
    expect(vm.publicKeyMultibase).toMatch(/^z/);
    const service = (doc.service as Array<Record<string, string>>)[0];
    expect(service.type).toBe('AtprotoLabelService');
  });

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
    expect(createdBody.src).toMatch(/^did:web:/);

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
      labels: Array<{ uri: string; val: string; cts: string; sig: string }>;
    };
    expect(qBody.labels).toHaveLength(1);
    const label = qBody.labels[0];
    expect(label.uri).toBe(AT_URI);
    expect(label.val).toBe('rabble:moderated');

    // 3. The signature verifies against the public key published in the DID doc.
    const didRes = await worker.fetch(
      new Request('http://labeler.test/.well-known/did.json'),
      env as never,
      ctx,
    );
    const doc = (await didRes.json()) as {
      verificationMethod: Array<{ publicKeyMultibase: string }>;
    };
    const mb = doc.verificationMethod[0].publicKeyMultibase;
    const rawPub = decodeMultibase(mb).slice(-32); // drop the 2-byte varint prefix
    const pubKey = await importPublicKey(rawPub);
    const ok = await verifyLabel(
      pubKey,
      { src: AT_URI, cts: label.cts, val: label.val },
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
