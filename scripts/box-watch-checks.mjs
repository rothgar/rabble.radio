// scripts/box-watch-checks.mjs — the factory health checks box-watch runs
// every tick besides usage limits: what a box's screen says it is stuck on,
// and which findings are new enough to tell the owner's watcher about.
//
// Pure functions, so tests/scripts/box-watch-checks.test.ts can feed them
// screens and state without a discobox.

/** The bottom of a screen: where Claude Code prints an error or opens a dialog. */
function bottom(text, lines) {
  return String(text ?? '').trimEnd().split('\n').slice(-lines);
}

const AUTH_RE = /OAuth token (?:revoked|has expired)|Please run \/login|Invalid API key|authentication_error/i;

/**
 * A screen line without the manager's side pane (`left text   │right text`).
 * A question's own text starts with `│`, so a bar first on the line is kept
 * and only a later one cuts.
 */
function leftPane(line) {
  const start = line.search(/\S/);
  const from = start >= 0 && line[start] === '│' ? start + 1 : 0;
  const bar = line.indexOf('│', from);
  return bar > 0 ? line.slice(0, bar) : line;
}

/**
 * Whether the box stopped on a Claude credential error (the subscription
 * token behind the gateway was revoked or replaced). A box still working
 * ("esc to interrupt") is not stopped, whatever it printed above.
 * @param {string} text
 */
export function authError(text, tail = 15) {
  const lines = bottom(text, tail).map(leftPane);
  if (lines.some((l) => /\besc to interrupt\b/i.test(l))) return false;
  return lines.some((l) => AUTH_RE.test(l));
}

/**
 * The question a box is waiting on, when Claude Code's question picker
 * (AskUserQuestion) is open at the bottom of the screen: its text and the
 * options' labels. Null when no picker is open.
 * @param {string} text
 * @returns {{ question: string, options: string[] } | null}
 */
export function openQuestion(text, tail = 40) {
  const lines = bottom(text, tail).map(leftPane);
  const footer = lines.findIndex((l) => /Enter to select\b.*Esc to cancel/i.test(l) || /^\s*❯?\s*1\.\s+Submit answers/.test(l));
  if (footer < 0) return null;
  const above = lines.slice(0, footer + 1);
  const question = above
    .filter((l) => /^\s*│\s?\S/.test(l))
    .map((l) => l.replace(/^\s*│\s?/, '').trim())
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  const options = above
    .map((l) => l.match(/^\s*❯?\s*\d+\.\s+(.+?)\s*$/)?.[1])
    .filter((o) => o && !/^(Type something|Chat about this)\.?$/i.test(o));
  return { question: question || '(question text not on screen)', options };
}

/**
 * Track findings across ticks and say which to report now. `active` lists
 * this tick's findings, each with how long it must persist before it is
 * worth reporting (a question a box answers itself within minutes is not).
 * A finding is reported once; one that clears is forgotten, so it is
 * reported again if it comes back later.
 * @param {Record<string, { since: number, reported: boolean }>} memo
 * @param {{ key: string, delayMs?: number }[]} active
 * @param {number} now
 * @returns {string[]} the keys to report this tick
 */
export function dueFindings(memo, active, now) {
  const due = [];
  const keys = new Set(active.map((f) => f.key));
  for (const { key, delayMs = 0 } of active) {
    memo[key] ??= { since: now, reported: false };
    if (!memo[key].reported && now - memo[key].since >= delayMs) {
      memo[key].reported = true;
      due.push(key);
    }
  }
  for (const k of Object.keys(memo)) if (!keys.has(k)) delete memo[k];
  return due;
}

/**
 * Whether the factory looks stalled: no PR opened, updated or merged for
 * `quietMs`, ready work waiting, and fewer than `minWorkers` worker boxes
 * working on it.
 * @param {{ lastActivityAt: number | null, readyIssues: number, workingWorkers: number, now: number }} s
 */
export function stalled({ lastActivityAt, readyIssues, workingWorkers, now }, quietMs = 2 * 3600000, minWorkers = 2) {
  if (lastActivityAt === null || readyIssues === 0 || workingWorkers >= minWorkers) return false;
  return now - lastActivityAt > quietMs;
}

const AUDIT_RE = /^\*\*Security audit:\*\*\s*findings\s*·\s*([0-9a-f]{7,40})\s*·\s*(\d+)\s+blocking/m;

/**
 * Open PRs with no worker box behind them (any branch but `discobox/…`, e.g.
 * the watcher's own) whose latest security audit of the current head found
 * blocking issues. A worker PR's findings go to its box; these have nobody
 * to hand them to unless box-watch says so.
 * @param {{ number: number, title: string, headRefName: string, headRefOid: string, comments: { body: string }[] }[]} prs
 * @returns {{ number: number, title: string, sha: string, blocking: number }[]}
 */
export function unownedBlockingAudits(prs) {
  const out = [];
  for (const pr of prs) {
    if (pr.headRefName.startsWith('discobox/')) continue;
    const audits = pr.comments.filter((c) => /^\*\*Security audit:\*\*/m.test(c.body ?? ''));
    const latest = audits.at(-1);
    const m = latest?.body.match(AUDIT_RE);
    if (!m || Number(m[2]) === 0) continue;
    const sha = m[1];
    if (!pr.headRefOid.startsWith(sha)) continue;
    out.push({ number: pr.number, title: pr.title, sha, blocking: Number(m[2]) });
  }
  return out;
}
