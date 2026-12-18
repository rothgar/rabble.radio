// @vitest-environment node
// Uses node:sqlite below; the node (not happy-dom) environment is what lets
// Vite externalise that built-in instead of trying to bundle it.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { LabelStore, type D1Like } from '../../labeler/src/store.js';

// Adapt node:sqlite's DatabaseSync to the D1Like interface the store expects,
// so the real SQL is exercised against a real (in-memory) SQLite database.
function makeD1(db: DatabaseSync): D1Like {
  return {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      // A bound statement exposes all of D1's terminal methods plus a further
      // bind() (which D1 allows, though the store only ever binds once). The
      // all/first methods are generic to satisfy D1Statement's generic
      // signatures; the casts are safe because the store only ever reads the
      // columns it just wrote.
      const make = (bound: unknown[]) => ({
        bind: (...more: unknown[]) => make([...bound, ...more]),
        all: <T = unknown>() =>
          Promise.resolve({
            results: stmt.all(...(bound as never[])) as unknown as T[],
          }),
        first: <T = unknown>() =>
          Promise.resolve(
            stmt.get(...(bound as never[])) as unknown as T | null,
          ),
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

describe('LabelStore (D1-backed)', () => {
  let db: DatabaseSync;
  let store: LabelStore;

  beforeAll(async () => {
    db = new DatabaseSync(':memory:');
    db.exec(SCHEMA);
    store = new LabelStore(makeD1(db));
    // Seed a known set of labels.
    await store.add({ src: 'at://exact', val: 'v-exact', cts: 't0', sig: 's' });
    await store.add({ src: 'at://prefix-one', val: 'v1', cts: 't1', sig: 's' });
    await store.add({ src: 'at://prefix-two', val: 'v2', cts: 't2', sig: 's' });
    await store.add({ src: 'at://other', val: 'v3', cts: 't3', sig: 's' });
  });

  afterAll(() => db.close());

  it('assigns a monotonically increasing sequence number', async () => {
    const s1 = await store.add({ src: 'at://x1', val: 'v', cts: 't', sig: 's' });
    const s2 = await store.add({ src: 'at://x2', val: 'v', cts: 't', sig: 's' });
    expect(s2).toBe(s1 + 1);
  });

  it('matches an exact AT URI', async () => {
    const { labels } = await store.query(['at://exact'], 10);
    expect(labels).toHaveLength(1);
    expect(labels[0].src).toBe('at://exact');
    expect(labels[0].val).toBe('v-exact');
  });

  it('matches a prefix pattern with a trailing *', async () => {
    const { labels } = await store.query(['at://prefix*'], 10);
    expect(labels.length).toBe(2);
    for (const l of labels) {
      expect(l.src.startsWith('at://prefix')).toBe(true);
    }
  });

  it('orders newest-first and honours the limit', async () => {
    const { labels } = await store.query(['at://*'], 2);
    expect(labels.length).toBe(2);
    expect(labels[0].seq).toBeGreaterThan(labels[1].seq);
  });

  it('paginates with a cursor (newest-first)', async () => {
    const page1 = await store.query(['at://*'], 2);
    expect(page1.labels).toHaveLength(2);
    expect(page1.cursor).toBeDefined();
    const page2 = await store.query(['at://*'], 2, page1.cursor as number);
    // Every label on page 2 is older (lower seq) than every label on page 1.
    const minSeqPage1 = Math.min(...page1.labels.map((l) => l.seq));
    for (const l of page2.labels) {
      expect(l.seq).toBeLessThan(minSeqPage1);
    }
  });

  it('applies the cursor to every pattern, not just the last (no re-yielded rows)', async () => {
    // Two families so the OR has more than one arm; the cursor must bound
    // every arm, not just the final one (AND binds tighter than OR).
    await store.add({ src: 'at://fam-a/1', val: 'a1', cts: 't', sig: 's' });
    await store.add({ src: 'at://fam-a/2', val: 'a2', cts: 't', sig: 's' });
    await store.add({ src: 'at://fam-a/3', val: 'a3', cts: 't', sig: 's' });
    await store.add({ src: 'at://fam-b/1', val: 'b1', cts: 't', sig: 's' });

    const page1 = await store.query(['at://fam-a/*', 'at://fam-b/*'], 2);
    expect(page1.labels).toHaveLength(2);
    const cursor = page1.cursor as number;

    const page2 = await store.query(['at://fam-a/*', 'at://fam-b/*'], 2, cursor);
    // Every row on page 2 is strictly older than the cursor: nothing already
    // returned on page 1 may be re-yielded.
    for (const l of page2.labels) {
      expect(l.seq).toBeLessThan(cursor);
    }
  });

  it('since() returns only labels after the given seq, oldest first', async () => {
    const all = await store.since(0, 100);
    expect(all.length).toBeGreaterThanOrEqual(4);
    for (let i = 1; i < all.length; i++) {
      expect(all[i].seq).toBeGreaterThan(all[i - 1].seq);
    }
    const cutoff = all[0].seq;
    const after = await store.since(cutoff, 100);
    for (const l of after) {
      expect(l.seq).toBeGreaterThan(cutoff);
    }
  });

  it('latestSeq reports the highest sequence', async () => {
    const latest = await store.latestSeq();
    const all = await store.since(0, 1000);
    expect(latest).toBe(all[all.length - 1].seq);
  });
});
