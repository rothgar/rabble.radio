// @vitest-environment node
// Exercises the POST /admin/labels body validation: malformed bodies must be
// rejected with 400 and must not write a row (the store has no delete path).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { Secp256k1Keypair } from '@atproto/crypto';
import worker from '../../labeler/src/index.js';
import type { D1Like } from '../../labeler/src/store.js';

// Adapt node:sqlite's DatabaseSync to the D1Like interface the Worker uses.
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

describe('POST /admin/labels body validation', () => {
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
      LABELER_DID: 'did:plc:rabblelabeler0000000000000000000000000000000000000000',
      LABELER_ADMIN_TOKEN: 'test-admin-token',
    };
    ctx = { waitUntil: () => {}, passThroughOnException: () => {} };
  });

  afterAll(() => db.close());

  const post = (body: unknown) =>
    worker.fetch(
      new Request('http://labeler.test/admin/labels', {
        method: 'POST',
        headers: {
          authorization: 'Bearer test-admin-token',
          'content-type': 'application/json',
        },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
      env as never,
      ctx,
    );

  const rowCount = () =>
    (db.prepare('SELECT COUNT(*) AS n FROM labels').get() as { n: number }).n;

  it('accepts a well-formed label (with and without cts)', async () => {
    const res = await post({ src: AT_URI, val: 'ok', cts: '2024-01-15T10:30:00Z' });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { cts: string };
    expect(body.cts).toBe('2024-01-15T10:30:00Z');

    const res2 = await post({ src: AT_URI, val: 'ok' });
    expect(res2.status).toBe(201);
  });

  it.each([
    ['numeric src', { src: 5, val: 'x' }],
    ['non-AT-URI src', { src: 'javascript:alert(1)', val: 'x' }],
    ['object src', { src: { a: 1 }, val: 'x' }],
    ['empty AT URI authority', { src: 'at://', val: 'x' }],
    ['over-long src', { src: `at://${'a'.repeat(300)}`, val: 'x' }],
    ['https src', { src: 'https://example.com/x', val: 'x' }],
    ['empty val', { src: AT_URI, val: '' }],
    ['non-string val', { src: AT_URI, val: 7 }],
    ['129-byte val', { src: AT_URI, val: 'a'.repeat(129) }],
    ['multibyte val over 128 bytes', { src: AT_URI, val: 'é'.repeat(129) }],
    ['garbage cts', { src: AT_URI, val: 'x', cts: 'not-a-date' }],
    ['impossible cts date', { src: AT_URI, val: 'x', cts: '2024-02-30T00:00:00Z' }],
    ['numeric cts', { src: AT_URI, val: 'x', cts: 12345 }],
    ['null cts', { src: AT_URI, val: 'x', cts: null }],
    ['malformed cts offset', { src: AT_URI, val: 'x', cts: '2024-01-15T10:30:00+99:99' }],
  ])('rejects %s with 400 and writes no row', async (_name, body) => {
    const before = rowCount();
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(rowCount()).toBe(before);
  });

  it('rejects non-object JSON bodies with 400 and writes no row', async () => {
    const before = rowCount();
    for (const body of ['[1, 2, 3]', '"just a string"', '42', 'true', 'null']) {
      const res = await post(body);
      expect(res.status, `body ${body}`).toBe(400);
    }
    expect(rowCount()).toBe(before);
  });

  it('rejects invalid JSON with 400', async () => {
    const before = rowCount();
    const res = await post('{not json');
    expect(res.status).toBe(400);
    expect(rowCount()).toBe(before);
  });

  it('accepts a 128-byte val and a 128-byte multibyte val at the boundary', async () => {
    const before = rowCount();
    expect((await post({ src: AT_URI, val: 'a'.repeat(128) })).status).toBe(201);
    // 64 × 2 bytes = 128 bytes of UTF-8
    expect((await post({ src: AT_URI, val: 'é'.repeat(64) })).status).toBe(201);
    expect(rowCount()).toBe(before + 2);
  });

  it('accepts a src at the 256-character limit', async () => {
    const src = `at://${'a'.repeat(251)}`; // 5 + 251 = 256 characters
    expect(src.length).toBe(256);
    expect((await post({ src, val: 'x' })).status).toBe(201);
  });
});
