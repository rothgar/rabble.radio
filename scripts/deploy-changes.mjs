#!/usr/bin/env node
// scripts/deploy-changes.mjs — deploy.yml's "What changed" step for a push
// event. Prints `web=… android=… ios=…` for $GITHUB_OUTPUT.
//
//   BEFORE=<before sha> node scripts/deploy-changes.mjs
//
// Reads GITHUB_SHA (the commit to diff up to), GH_REPO (owner/name),
// GH_BRANCH (the ref this push is on) and GH_TOKEN from the environment, and
// the repo's git history from the current checkout (needs fetch-depth: 0).
// Resolves the diff base with pickDiffBase (scripts/lib/deploy-changes.mjs):
// the last run of this workflow, on this branch, that succeeded, so a run a
// concurrency group cancelled before it deployed never has its changes
// silently skipped by the run that superseded it (#349). `isAncestor` checks
// ancestry (`git merge-base --is-ancestor`), not just that the commit is
// known locally: fetch-depth: 0 pulls every branch's history, and a
// same-repo workflow_dispatch run on another branch is not a valid baseline
// for main even though its commit exists in this checkout. The query is also
// restricted to `event=push`: a workflow_dispatch run succeeds whenever the
// jobs its own, possibly-partial inputs selected succeed, so one run with
// e.g. `web=false` would otherwise look like a fully-deployed baseline and
// let a still-undeployed web change get silently absorbed as "already
// handled" — the same failure #349 reports, reached through a dispatch run
// instead of a cancelled one.

import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { classifyChanges, pickDiffBase } from './lib/deploy-changes.mjs';

const before = process.env.BEFORE || '';
const sha = process.env.GITHUB_SHA;
const repo = process.env.GH_REPO;
const branch = process.env.GH_BRANCH;
const token = process.env.GH_TOKEN;

const isAncestor = (ref) => {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', ref, sha], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

async function lastSuccessfulSha() {
  try {
    const res = await fetch(
      `https://api.github.com/repos/${repo}/actions/workflows/deploy.yml/runs?status=success&event=push&branch=${encodeURIComponent(branch)}&per_page=1`,
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20_000) },
    );
    if (!res.ok) throw new Error(`GitHub API ${res.status} listing deploy.yml runs`);
    const body = await res.json();
    return body.workflow_runs?.[0]?.head_sha ?? null;
  } catch (err) {
    // Falls back to `before` (pickDiffBase): a hang or a transient API
    // hiccup here must not block every deploy — cancel-in-progress: false
    // means a hang here would otherwise queue every later push behind it.
    console.error(`last successful deploy.yml run unavailable, falling back to the push's own parent: ${err.message}`);
    return null;
  }
}

const base = pickDiffBase({ lastSuccessfulSha: await lastSuccessfulSha(), before, isAncestor });

let web, android, ios, labeler;
if (base) {
  const files = execFileSync('git', ['diff', '--name-only', base, sha], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
  ({ web, android, ios, labeler } = classifyChanges(files));
} else {
  // No successful run yet and no usable `before`: first push, or a
  // force-push with no common history. Do everything.
  web = android = ios = labeler = true;
}

console.log(`web=${web} android=${android} ios=${ios} labeler=${labeler}`);
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `web=${web}\nandroid=${android}\nios=${ios}\nlabeler=${labeler}\n`,
  );
}
