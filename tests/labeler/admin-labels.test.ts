// @vitest-environment node
// Exercises the POST /admin/labels endpoint: malformed or out-of-policy bodies
// must be rejected with 400 and must not write a row (the store has no delete
// path), while well-formed labels for a published category are accepted.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { Secp256k1Keypair } from '@atproto/crypto';
import worker from '../../labeler/src/index.js';
import { ALLOWED_LABEL_VALUES } from '../../labeler/src/validation.js';
import { YOUTUBE_CATEGORIES } from '../../src/lib/tags.js';
import { categoryToSlug } from '../../src/lib/show-topics.js';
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
    neg INTEGER NOT NULL DEFAULT 0,
    sig TEXT NOT NULL
  );
`;

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

const AT_URI = 'at://did:plc:rabble/app.bsky.feed.post/3abc';
// A real published category, used as a valid `val` in the tests below.
const VALID_VAL = 'music';

describe('POST /admin/labels', () => {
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

  // --- acceptance -----------------------------------------------------------

  it('accepts a well-formed label (with and without cts)', async () => {
    const res = await post({ src: AT_URI, val: VALID_VAL, cts: '2024-01-15T10:30:00Z' });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { cts: string };
    expect(body.cts).toBe('2024-01-15T10:30:00Z');

    const res2 = await post({ src: AT_URI, val: VALID_VAL });
    expect(res2.status).toBe(201);
  });

  it('accepts every published category as a val', async () => {
    for (const cat of YOUTUBE_CATEGORIES.map(categoryToSlug)) {
      const before = rowCount();
      const res = await post({ src: AT_URI, val: cat });
      expect(res.status, `expected "${cat}" to be accepted`).toBe(201);
      expect(rowCount()).toBe(before + 1);
    }
  });

  it('accepts a src at the 256-character limit', async () => {
    const src = `at://${'a'.repeat(251)}`; // 5 + 251 = 256 characters
    expect(src.length).toBe(256);
    expect((await post({ src, val: VALID_VAL })).status).toBe(201);
  });

  // --- the allowlist is exactly the published categories ---------------------

  it('labeler allowlist is the slugs of the published YOUTUBE_CATEGORIES', () => {
    expect([...ALLOWED_LABEL_VALUES].sort()).toEqual(YOUTUBE_CATEGORIES.map(categoryToSlug).sort());
  });

  it.each([
    ['a category display name instead of its slug', { src: AT_URI, val: 'Science & Technology' }],
    ['an unknown value', { src: AT_URI, val: 'x' }],
    ['a global Bluesky value', { src: AT_URI, val: '!hide' }],
    ['a namespaced non-category value', { src: AT_URI, val: 'rabble:moderated' }],
    ['an empty val', { src: AT_URI, val: '' }],
    ['a non-string val', { src: AT_URI, val: 7 }],
    ['a 129-byte val', { src: AT_URI, val: 'a'.repeat(129) }],
    ['a multibyte val over 128 bytes', { src: AT_URI, val: 'é'.repeat(129) }],
  ])('rejects %s with 400 and writes no row', async (_name, body) => {
    const before = rowCount();
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(rowCount()).toBe(before);
  });

  // --- src validation ---------------------------------------------------------

  it.each([
    ['a numeric src', { src: 5, val: VALID_VAL }],
    ['a non-AT-URI src', { src: 'javascript:alert(1)', val: VALID_VAL }],
    ['an object src', { src: { a: 1 }, val: VALID_VAL }],
    ['an empty AT URI authority', { src: 'at://', val: VALID_VAL }],
    ['an over-long src', { src: `at://${'a'.repeat(300)}`, val: VALID_VAL }],
    ['an https src', { src: 'https://example.com/x', val: VALID_VAL }],
  ])('rejects %s with 400 and writes no row', async (_name, body) => {
    const before = rowCount();
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(rowCount()).toBe(before);
  });

  // --- cts validation ---------------------------------------------------------

  it.each([
    ['a garbage cts', { src: AT_URI, val: VALID_VAL, cts: 'not-a-date' }],
    ['an impossible cts date', { src: AT_URI, val: VALID_VAL, cts: '2024-02-30T00:00:00Z' }],
    ['a numeric cts', { src: AT_URI, val: VALID_VAL, cts: 12345 }],
    ['a null cts', { src: AT_URI, val: VALID_VAL, cts: null }],
    ['a malformed cts offset', { src: AT_URI, val: VALID_VAL, cts: '2024-01-15T10:30:00+99:99' }],
  ])('rejects %s with 400 and writes no row', async (_name, body) => {
    const before = rowCount();
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(rowCount()).toBe(before);
  });

  it('accepts an explicit neg: false as a positive label', async () => {
    const before = rowCount();
    const res = await post({ src: AT_URI, val: VALID_VAL, neg: false });
    expect(res.status).toBe(201);
    expect(rowCount()).toBe(before + 1);
  });

  it('accepts a boolean retraction (neg: true) and stores it as a negation', async () => {
    const before = rowCount();
    const res = await post({ src: AT_URI, val: VALID_VAL, neg: true });
    expect(res.status).toBe(201);
    expect(rowCount()).toBe(before + 1);
    const body = (await res.json()) as { neg: boolean };
    expect(body.neg).toBe(true);
  });

  // --- non-boolean retractions and expiries are rejected ----------------------
  // A real boolean retraction (neg: true) is a first-class label (accepted
  // above); only non-boolean neg values and an expiry are rejected.

  it.each([
    ['a truthy-string retraction (neg: "true")', { src: AT_URI, val: VALID_VAL, neg: 'true' }],
    ['a numeric retraction (neg: 1)', { src: AT_URI, val: VALID_VAL, neg: 1 }],
    ['an expiry (exp) timestamp', { src: AT_URI, val: VALID_VAL, exp: '2030-01-01T00:00:00Z' }],
  ])('rejects %s with 400 and writes no row', async (_name, body) => {
    const before = rowCount();
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(rowCount()).toBe(before);
  });

  // --- malformed bodies -------------------------------------------------------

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
});
