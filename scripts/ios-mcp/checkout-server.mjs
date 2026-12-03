#!/usr/bin/env node
// A stdio MCP server with one job: put a pushed branch of rothgar/rabble.radio
// on the Mac mini (m1, user `ai`) so MobileBuildMCP can build it. Discobox
// boxes reach it through mcp-proxy (scripts/ios-mcp/README.md); a box pushes
// its branch, calls `checkout`, then passes the returned paths to the
// MobileBuildMCP simulator tools.
//
// Only `main` and `discobox/issue-<N>` are accepted, each fetched from GitHub
// (the repository is public, so no credential lives here) into its own
// worktree under ~/rabble-mcp/wt. No dependencies: newline-delimited JSON-RPC.

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const run = promisify(execFile);
const REPO_URL = 'https://github.com/rothgar/rabble.radio.git';
const ROOT = process.env.RABBLE_MCP_ROOT || join(homedir(), 'rabble-mcp');
const BASE = join(ROOT, 'repo');
const WT = join(ROOT, 'wt');
const BRANCH = /^(main|discobox\/issue-[0-9]{1,6})$/;
const STALE_MS = 3 * 24 * 60 * 60 * 1000;

const git = (args, cwd = BASE) => run('git', args, { cwd, maxBuffer: 16 << 20, timeout: 600_000 });

let queue = Promise.resolve();
const serial = (fn) => (queue = queue.then(fn, fn));

async function ensureBase() {
  if (!existsSync(join(BASE, '.git')) && !existsSync(join(BASE, 'HEAD'))) {
    mkdirSync(ROOT, { recursive: true });
    await run('git', ['clone', '--bare', '--filter=blob:none', REPO_URL, BASE], { timeout: 600_000 });
  }
}

function pruneStale() {
  if (!existsSync(WT)) return [];
  const removed = [];
  for (const name of readdirSync(WT)) {
    const dir = join(WT, name);
    if (Date.now() - statSync(dir).mtimeMs > STALE_MS) {
      rmSync(dir, { recursive: true, force: true });
      removed.push(name);
    }
  }
  return removed;
}

async function checkout(branch) {
  if (typeof branch !== 'string' || !BRANCH.test(branch)) {
    throw new Error('branch must be "main" or "discobox/issue-<N>" (push it to GitHub first)');
  }
  await ensureBase();
  const pruned = pruneStale();
  await git(['worktree', 'prune']);
  await git(['fetch', '--force', '--no-tags', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
  const { stdout: sha } = await git(['rev-parse', `refs/remotes/origin/${branch}`]);
  const dir = join(WT, branch.replace(/\//g, '-'));
  if (existsSync(join(dir, '.git'))) {
    await git(['checkout', '--force', '--detach', sha.trim()], dir);
    // Keep Xcode's build folders between checkouts of the same branch.
    await git(['clean', '-fdq', '-e', 'build', '-e', '.build', '-e', 'DerivedData'], dir);
  } else {
    mkdirSync(WT, { recursive: true });
    await git(['worktree', 'add', '--force', '--detach', dir, sha.trim()]);
  }
  const ios = join(dir, 'ios');
  return {
    branch,
    commit: sha.trim(),
    worktree: dir,
    projectPath: join(ios, 'Rabble.xcodeproj'),
    scheme: 'Rabble',
    bundleId: 'radio.rabble.ios',
    prunedStaleWorktrees: pruned,
  };
}

const TOOLS = [
  {
    name: 'checkout',
    description:
      'Fetch a pushed branch of rothgar/rabble.radio ("main" or "discobox/issue-<N>") onto the Mac mini and return its ' +
      'Xcode projectPath, scheme and bundleId for the MobileBuildMCP simulator tools (leave derivedDataPath unset: ' +
      'MobileBuildMCP keeps a warm build per project). Push your ' +
      'branch first; call again after every push. Worktrees untouched for 3 days are removed.',
    inputSchema: {
      type: 'object',
      properties: { branch: { type: 'string', description: 'main or discobox/issue-<N>' } },
      required: ['branch'],
      additionalProperties: false,
    },
  },
];

function reply(id, result, error) {
  const msg = error ? { jsonrpc: '2.0', id, error } : { jsonrpc: '2.0', id, result };
  process.stdout.write(JSON.stringify(msg) + '\n');
}

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined || id === null) return; // notifications
  switch (method) {
    case 'initialize':
      return reply(id, {
        protocolVersion: params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'rabble-checkout', version: '1.0.0' },
      });
    case 'ping':
      return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: TOOLS });
    case 'tools/call': {
      if (params?.name !== 'checkout') return reply(id, null, { code: -32602, message: `unknown tool ${params?.name}` });
      try {
        const out = await serial(() => checkout(params?.arguments?.branch));
        return reply(id, { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] });
      } catch (err) {
        const text = String(err?.stderr || err?.message || err).slice(0, 2000);
        return reply(id, { content: [{ type: 'text', text }], isError: true });
      }
    }
    default:
      return reply(id, null, { code: -32601, message: `method not found: ${method}` });
  }
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return reply(null, null, { code: -32700, message: 'parse error' });
  }
  handle(msg);
});
