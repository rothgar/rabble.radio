// D1-backed label store.
//
// The labeler keeps every label it has issued in a single D1 table. `seq` is a
// monotonically increasing sequence that doubles as (a) the cursor for
// `queryLabels` pagination and (b) the sequence number of the `subscribeLabels`
// stream, so one table serves both the pull and the push paths.

export interface StoredLabel {
  /** Monotonic sequence number (also the subscribe cursor). */
  seq: number;
  /** AT URI (or DID) the label applies to. */
  src: string;
  /** Label value. */
  val: string;
  /** Creation time, ISO-8601. */
  cts: string;
  /** True when this is a negation (retraction) label. */
  neg: boolean;
  /** base64url secp256k1 signature over the label's DRISL encoding. */
  sig: string;
}

/**
 * A freshly-read row before its `neg` column is coerced to a boolean. D1
 * returns the INTEGER column as a 0/1 number, which the read paths normalize
 * to a real boolean.
 */
type RowWithIntNeg = Omit<StoredLabel, 'neg'> & { neg: number | boolean };

/**
 * The slice of the Cloudflare D1 API the store uses. Declared structurally so
 * the store is testable against an in-memory fake without a live D1 binding.
 */
export interface D1Like {
  prepare(sql: string): D1Statement;
}

interface D1Statement {
  bind(...params: unknown[]): D1Statement;
  all<T = unknown>(): Promise<{ results: T[] }>;
  first<T = unknown>(): Promise<T | null>;
  run(): Promise<unknown>;
}

export interface NewLabel {
  src: string;
  val: string;
  cts: string;
  /** True when this is a negation (retraction) label; defaults to false. */
  neg?: boolean;
  sig: string;
}

export class LabelStore {
  constructor(private readonly db: D1Like) {}

  /** Insert a label and return its assigned sequence number. */
  async add(label: NewLabel): Promise<number> {
    const res = await this.db
      .prepare(
        `INSERT INTO labels (src, val, cts, neg, sig)
         VALUES (?1, ?2, ?3, ?4, ?5)
         RETURNING seq`,
      )
      .bind(label.src, label.val, label.cts, label.neg ? 1 : 0, label.sig)
      .first<{ seq: number }>();
    return res?.seq ?? -1;
  }

  /**
   * Query labels whose `src` matches any of the given URI patterns. A pattern
   * ending in `*` is a prefix match; otherwise it must match exactly. Results
   * are newest-first (highest seq first), paginated by `cursor` (a seq).
   */
  async query(
    uriPatterns: string[],
    limit: number,
    cursor?: number,
  ): Promise<{ labels: StoredLabel[]; cursor?: number }> {
    if (uriPatterns.length === 0) {
      return { labels: [] };
    }

    // Build a WHERE clause: (src = ? OR src LIKE ? OR ...). The OR group is
    // parenthesised so the cursor predicate below binds to the whole group
    // rather than only the last pattern (AND binds tighter than OR).
    const clauses: string[] = [];
    const params: unknown[] = [];
    for (const pattern of uriPatterns) {
      if (pattern.endsWith('*')) {
        // ESCAPE '\' lets escapeLike() neutralise %/_ in the prefix.
        clauses.push(`src LIKE ? ESCAPE '\\'`);
        params.push(escapeLike(pattern.slice(0, -1)) + '%');
      } else {
        clauses.push('src = ?');
        params.push(pattern);
      }
    }
    const where = clauses.join(' OR ');
    if (cursor !== undefined) {
      params.push(cursor);
    }

    const sql = `
      SELECT seq, src, val, cts, neg, sig FROM labels
      WHERE (${where})${cursor !== undefined ? ' AND seq < ?' : ''}
      ORDER BY seq DESC
      LIMIT ?
    `;
    params.push(limit);

    const { results } = await this.db
      .prepare(sql)
      .bind(...params)
      .all<RowWithIntNeg>();

    // D1 returns the INTEGER `neg` column as 0/1; coerce to a real boolean so
    // the wire form (toAtprotoLabel) sees a genuine boolean.
    const labels = results.map((r) => ({ ...r, neg: r.neg === 1 || r.neg === true }));
    const nextCursor =
      labels.length > 0 ? labels[labels.length - 1].seq : undefined;
    return { labels, cursor: nextCursor };
  }

  /**
   * Labels with `seq` greater than `afterSeq`, oldest first. Used by the
   * subscribe stream to backfill and then follow new labels.
   */
  async since(afterSeq: number, limit: number): Promise<StoredLabel[]> {
    const { results } = await this.db
      .prepare(
        `SELECT seq, src, val, cts, neg, sig FROM labels
         WHERE seq > ? ORDER BY seq ASC LIMIT ?`,
      )
      .bind(afterSeq, limit)
      .all<RowWithIntNeg>();
    return results.map((r) => ({ ...r, neg: r.neg === 1 || r.neg === true }));
  }

  /** The highest sequence number currently stored, or 0 if empty. */
  async latestSeq(): Promise<number> {
    const row = await this.db
      .prepare(`SELECT COALESCE(MAX(seq), 0) AS max_seq FROM labels`)
      .bind()
      .first<{ max_seq: number }>();
    return row?.max_seq ?? 0;
  }
}

/** Escape LIKE wildcards in a user-supplied prefix so only our trailing % matches. */
function escapeLike(s: string): string {
  return s.replace(/([%_\\])/g, '\\$1');
}
