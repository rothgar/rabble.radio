// scripts/box-watch-ledger.mjs: one line per finished box for the weekly
// factory tune-up (scripts/factory-tune-box.sh). Archived boxes drop out of
// `discobox ls`, so without this a week of errors leaves no trace.

const KINDS = [
  ['timeout', /request timed out|no data arrived|stream idle/i],
  ['limit', /hit your .*limit|usage limit|rate limit|\b429\b/i],
  ['overloaded', /overloaded|\b529\b/i],
  ['auth', /oauth|credential|unauthori[sz]ed|\b401\b|\b403\b|token (?:has )?(?:expired|been revoked)/i],
  ['context', /prompt is too long|context (?:window|length)|too many tokens/i],
  ['connection', /connection (?:error|refused|reset)|econn|fetch failed|socket hang up|\b50[234]\b/i],
  ['api', /api error|\b5\d\d\b|\b4\d\d\b/i],
];

/** The kind of a harness error message, for counting. */
export function errorKind(msg) {
  for (const [kind, re] of KINDS) if (re.test(msg)) return kind;
  return 'other';
}

/**
 * @typedef {{ ticks: number, first: number, last?: number, msg: string }} ErrorCount
 * @typedef {{ id: string, name: string, job: string | null, issue: string | null, harnessId: string | null,
 *   firstSeen: number, lastSeen?: number, ticks: number, errorTicks: number, errors: Record<string, ErrorCount> }} LedgerEntry
 * @typedef {{ id: string, name: string, tags?: Record<string, string>, harnessId: string | null,
 *   agent?: { state?: string, msg?: string } | null }} LiveBox
 */

/**
 * Fold one tick into the open ledger. `agent` is the box's programStatus.
 * Returns the new open ledger and the records of boxes that left the list.
 * @param {Record<string, LedgerEntry> | undefined} open
 * @param {LiveBox[]} boxes
 * @param {number} now
 * @returns {{ open: Record<string, LedgerEntry>, closed: LedgerEntry[] }}
 */
export function updateLedger(open = {}, boxes, now) {
  /** @type {Record<string, LedgerEntry>} */
  const next = {};
  for (const b of boxes) {
    const e = open[b.id] ?? {
      id: b.id, name: b.name, job: b.tags?.job ?? null, issue: b.tags?.issue ?? null,
      harnessId: b.harnessId, firstSeen: now, ticks: 0, errorTicks: 0, errors: {},
    };
    e.name = b.name;
    e.lastSeen = now;
    e.ticks += 1;
    if (b.agent?.state === 'error') {
      e.errorTicks += 1;
      const msg = String(b.agent.msg ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
      const kind = errorKind(msg);
      const k = (e.errors[kind] ??= { ticks: 0, first: now, msg });
      k.ticks += 1;
      k.last = now;
      k.msg = msg || k.msg;
    }
    next[b.id] = e;
  }
  const closed = Object.values(open).filter((e) => !next[e.id]);
  return { open: next, closed };
}
