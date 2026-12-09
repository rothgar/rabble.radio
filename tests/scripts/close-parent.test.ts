// tests/scripts/close-parent.test.ts
//
// Runs scripts/close-parent.mjs as a black box against a stubbed GitHub API,
// the same way the other script tests drive their fixtures: a small runner
// installs a `globalThis.fetch` stub that records every request and answers
// with fixture JSON, then imports the script. We assert on the recorded calls,
// which is how "closing the last sub-issue closes the parent" is shown without
// touching the real API.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = path.resolve(__dirname, '../../scripts/close-parent.mjs');
const REPO = 'rothgar/rabble.radio';

const createdDirs: string[] = [];
afterEach(() => {
  for (const dir of createdDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type RunOpts = {
  /** The parent issue object, or the string '404' to make the parent lookup miss. */
  parent: Record<string, unknown> | '404';
  /** The parent's sub-issues, as the /sub_issues endpoint would return them. */
  subs?: Array<Record<string, unknown>>;
  issue?: number;
  extraArgs?: string[];
};

/**
 * Run the script in a child process with a stubbed fetch, and return the list
 * of GitHub requests it made (method, path, body).
 */
function run({ parent, subs = [], issue = 42, extraArgs = [] }: RunOpts): Array<{ method: string; path: string; body: unknown }> {
  const dir = mkdtempSync(path.join(tmpdir(), 'close-parent-'));
  createdDirs.push(dir);
  const parentFile = path.join(dir, 'parent.json');
  const subsFile = path.join(dir, 'subs.json');
  const callsFile = path.join(dir, 'calls.jsonl');
  const runner = path.join(dir, 'runner.mjs');

  writeFileSync(parentFile, JSON.stringify(parent === '404' ? { __notFound: true } : parent));
  writeFileSync(subsFile, JSON.stringify(subs));

  const runnerSrc = [
    `import { readFileSync, appendFileSync } from 'node:fs';`,
    `const parentRaw = JSON.parse(readFileSync(${JSON.stringify(parentFile)}, 'utf8'));`,
    `const subs = JSON.parse(readFileSync(${JSON.stringify(subsFile)}, 'utf8'));`,
    `const CALLS = ${JSON.stringify(callsFile)};`,
    `const is404 = parentRaw && parentRaw.__notFound === true;`,
    `const parent = is404 ? null : parentRaw;`,
    `const record = (method, url, body) => appendFileSync(CALLS, JSON.stringify({ method, path: url, body }) + '\\n');`,
    `globalThis.fetch = async (url, init = {}) => {`,
    `  const u = new URL(url);`,
    `  const method = (init.method ?? 'GET').toUpperCase();`,
    `  const body = init.body ? JSON.parse(init.body) : null;`,
    `  record(method, u.pathname, body);`,
    `  const resp = (b) => ({ ok: true, status: 200, json: async () => b, text: async () => JSON.stringify(b) });`,
    `  if (u.pathname.endsWith('/parent')) {`,
    `    if (is404) return { ok: false, status: 404, json: async () => ({}), text: async () => 'not found' };`,
    `    return resp(parent);`,
    `  }`,
    `  if (u.pathname.endsWith('/sub_issues')) return resp(subs);`,
    `  if (method === 'PATCH') return resp({});`,
    `  if (method === 'POST') return resp({});`,
    `  throw new Error('unstubbed route: ' + u.pathname);`,
    `};`,
    `await import(${JSON.stringify(SCRIPT)});`,
  ].join('\n');
  writeFileSync(runner, runnerSrc);

  execFileSync(process.execPath, [runner, `--issue=${issue}`, `--repo=${REPO}`, ...extraArgs], {
    encoding: 'utf8',
    env: { ...process.env, GH_TOKEN: 'stub-token', GITHUB_REPOSITORY: REPO },
  });

  if (!existsSync(callsFile)) return [];
  return readFileSync(callsFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

const parentFixture = (over: Record<string, unknown> = {}) => ({
  number: 500,
  state: 'open',
  labels: [{ name: 'feedback' }],
  sub_issues_summary: { total_count: 2, completed_count: 2, percent_completed: 100 },
  ...over,
});

describe('close-parent', () => {
  it('closes the parent and comments when its last sub-issue is done', () => {
    const calls = run({
      parent: parentFixture(),
      subs: [
        { number: 501, title: 'first' },
        { number: 502, title: 'second' },
      ],
    });

    const patch = calls.find((c) => c.method === 'PATCH');
    const post = calls.find((c) => c.method === 'POST');

    expect(patch).toBeTruthy();
    expect(patch?.path).toBe('/repos/rothgar/rabble.radio/issues/500');
    expect(patch?.body).toEqual({ state: 'closed', state_reason: 'completed' });

    expect(post).toBeTruthy();
    expect(post?.path).toBe('/repos/rothgar/rabble.radio/issues/500/comments');
    expect(post?.body).toMatchObject({ body: expect.stringContaining('#501') });
    expect(post?.body).toMatchObject({ body: expect.stringContaining('#502') });
  });

  it('does nothing when the closed issue has no parent', () => {
    const calls = run({ parent: '404' });

    // Only the (failing) parent lookup happens; nothing is patched or posted.
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
    expect(calls.some((c) => c.method === 'PATCH' || c.method === 'POST')).toBe(false);
  });

  it('does nothing when the parent is not a feedback run or idea', () => {
    const calls = run({
      parent: parentFixture({ labels: [{ name: 'bug' }] }),
      subs: [{ number: 501 }],
    });

    expect(calls.some((c) => c.method === 'PATCH' || c.method === 'POST')).toBe(false);
  });

  it('does nothing while sub-issues remain open', () => {
    const calls = run({
      parent: parentFixture({ sub_issues_summary: { total_count: 3, completed_count: 2, percent_completed: 66 } }),
      subs: [{ number: 501 }, { number: 502 }, { number: 503 }],
    });

    expect(calls.some((c) => c.method === 'PATCH' || c.method === 'POST')).toBe(false);
  });

  it('never reopens or re-closes an already-closed parent', () => {
    const calls = run({
      parent: parentFixture({ state: 'closed' }),
      subs: [{ number: 501 }],
    });

    expect(calls.some((c) => c.method === 'PATCH' || c.method === 'POST')).toBe(false);
  });

  it('reports the decision without writing in --dry-run', () => {
    const calls = run({
      parent: parentFixture(),
      subs: [{ number: 501 }, { number: 502 }],
      extraArgs: ['--dry-run'],
    });

    // Only the two read-only lookups; no PATCH or POST.
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
  });
});
