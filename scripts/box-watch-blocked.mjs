// scripts/box-watch-blocked.mjs — the pure part of box-watch's blocked sweep
// (scripts/box-watch.mjs): which issues a `status/blocked` issue waits on, and
// what to do once those are settled.
//
// A worker that cannot start because another issue has not landed labels its
// issue `status/blocked` and says why in a comment ("depends on #418"); a
// mobile-parity follow-up is filed blocked with "Blocked by #N" (CLAUDE.md).
// Nothing used to take the label off again; box-watch now does, here.

// "Blocked by #418", "blocked on #418", "blocking on #418 landing", "blocked until #418",
// "depends on #418", "waiting on #418",
// "waits for #418", "follow-up to #429", "follow up to #429", "needs #429 merged".
const BLOCKER_RE =
  /\b(?:blocked\s+(?:by|on|until)|blocking\s+on|depends\s+on|waiting\s+(?:on|for)|waits\s+(?:on|for)|follow[- ]up\s+(?:to|of)|needs)\s+#(\d+)\b/gi;

/**
 * Issue numbers the text names as blockers, in order of first mention, without `self`.
 * @param {string|null|undefined} text
 * @param {number|null} [self]
 * @returns {number[]}
 */
export function findBlockers(text, self = null) {
  const seen = new Set();
  for (const m of String(text ?? '').matchAll(BLOCKER_RE)) {
    const n = Number(m[1]);
    if (n !== self) seen.add(n);
  }
  return [...seen];
}

/**
 * What to do with one blocked issue.
 * @param {number[]} blockers issue numbers it waits on
 * @param {Record<number, {state: string, stateReason?: string|null}>} states GitHub state of each blocker
 * @returns {{action: 'unblock'|'wait'|'owner', reason: string}}
 */
export function planBlocked(blockers, states) {
  if (blockers.length === 0) {
    return { action: 'owner', reason: 'blocked, but names no issue it waits on (Blocked by #N)' };
  }
  const open = blockers.filter((n) => String(states[n]?.state).toUpperCase() !== 'CLOSED');
  if (open.length) return { action: 'wait', reason: `waiting on ${open.map((n) => `#${n}`).join(', ')}` };
  const dropped = blockers.filter((n) => String(states[n]?.stateReason ?? '').toUpperCase() === 'NOT_PLANNED');
  if (dropped.length) {
    return { action: 'owner', reason: `${dropped.map((n) => `#${n}`).join(', ')} closed as not planned` };
  }
  return { action: 'unblock', reason: `${blockers.map((n) => `#${n}`).join(', ')} closed` };
}
