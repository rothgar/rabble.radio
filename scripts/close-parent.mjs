#!/usr/bin/env node
// scripts/close-parent.mjs — close a parent issue when its last sub-issue closes.
//
//   node scripts/close-parent.mjs --issue=<n> [--repo=OWNER/REPO] [--dry-run] [--json]
//
// Run by .github/workflows/close-parent.yml on every `issues: closed` event.
// Given the issue that just closed, it looks up that issue's parent
// (GET /repos/…/issues/{n}/parent). If the parent is a feedback run or an idea
// (labelled `feedback` or `idea`) and every one of its sub-issues is now done
// (sub_issues_summary.percent_completed is 100), it closes the parent as
// `completed` and posts a one-line comment naming its sub-issues.
//
// It only ever moves an open parent to closed: it never reopens anything, and
// it leaves a parent alone when it is not a feedback/idea parent, is not fully
// complete, or is already closed.
//
// --dry-run prints the decision and makes no changes; --json prints it as JSON.

const arg = (name, dflt) =>
  (process.argv.find((a) => a.startsWith(`--${name}=`)) ?? `--${name}=${dflt}`).split('=').slice(1).join('=');
const has = (flag) => process.argv.includes(`--${flag}`);

const repo = arg('repo', process.env.GITHUB_REPOSITORY ?? 'rothgar/rabble.radio');
const issueNumber = Number(arg('issue', process.env.CLOSED_ISSUE_NUMBER ?? ''));
const dryRun = has('dry-run');
const asJson = has('json');

const GH = 'https://api.github.com';
const TOKEN = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? '';

async function gh(path, init = {}) {
  const res = await fetch(GH + path, {
    ...init,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
  if (res.status === 404) return { __notFound: true };
  if (!res.ok) throw new Error(`GitHub ${init.method ?? 'GET'} ${path} -> ${res.status} ${await res.text()}`);
  return res.json();
}

// The whole decision, isolated from the I/O so it is easy to reason about.
// `parent` is the closed issue's parent issue object (or null/undefined when
// the closed issue has no parent); `subIssues` is the parent's list of
// sub-issues (for naming them in the closing comment).
function decide({ parent, subIssues }) {
  if (!parent || parent.__notFound) return { action: 'skip', why: 'no parent' };
  const labels = new Set((parent.labels ?? []).map((l) => (typeof l === 'string' ? l : l.name)));
  if (!labels.has('feedback') && !labels.has('idea'))
    return { action: 'skip', why: `parent is not a feedback run or idea (labels: ${(parent.labels ?? []).map((l) => (typeof l === 'string' ? l : l.name)).join(', ') || 'none'})` };
  const pct = parent.sub_issues_summary?.percent_completed;
  if (pct !== 100) return { action: 'skip', why: `sub-issues only ${pct ?? 0}% complete` };
  if (parent.state !== 'open') return { action: 'skip', why: `parent is already ${parent.state}` };
  const nums = (subIssues ?? []).map((i) => i?.number).filter(Boolean);
  const list = nums.length ? nums.map((n) => `#${n}`).join(', ') : '(none listed)';
  return { action: 'close', comment: `All sub-issues are complete, closing this parent. Sub-issues: ${list}.` };
}

// ----------------------------------------------------------------------- main
if (!Number.isFinite(issueNumber) || issueNumber <= 0) {
  console.error('close-parent: no issue number given (use --issue=<n>)');
  process.exit(1);
}

const parent = await gh(`/repos/${repo}/issues/${issueNumber}/parent`);
if (parent?.__notFound) {
  console.log(`close-parent: #${issueNumber} has no parent; nothing to do`);
  process.exit(0);
}

const subRes = await gh(`/repos/${repo}/issues/${parent.number}/sub_issues`);
const subIssues = Array.isArray(subRes) ? subRes : [];
const decision = decide({ parent, subIssues });

if (decision.action !== 'close') {
  console.log(`close-parent: #${issueNumber} -> skip (${decision.why})`);
  process.exit(0);
}

if (dryRun) {
  if (asJson) console.log(JSON.stringify({ ...decision, parent: parent.number }, null, 2));
  else console.log(`close-parent: (dry run) would close #${parent.number}: ${decision.comment}`);
  process.exit(0);
}

await gh(`/repos/${repo}/issues/${parent.number}`, {
  method: 'PATCH',
  body: JSON.stringify({ state: 'closed', state_reason: 'completed' }),
});
await gh(`/repos/${repo}/issues/${parent.number}/comments`, {
  method: 'POST',
  body: JSON.stringify({ body: decision.comment }),
});
console.log(`close-parent: closed #${parent.number} and commented`);
