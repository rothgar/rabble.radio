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
//
// A checkout also prunes (#628): a worktree whose branch is gone from GitHub,
// or that hasn't been checked out in 2 days (tracked in ROOT/state, not the
// directory's mtime), is removed; `main` never is. Afterwards, every
// MobileBuildMCP DerivedData folder whose WorkspacePath names a checkout that
// no longer exists (or that has no info.plist) is removed too, along with
// test-products and result-bundles entries older than 2 days. What was
// removed, and how much space it freed, is logged to ROOT/logs.

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const run = promisify(execFile);
const REPO_URL = 'https://github.com/rothgar/rabble.radio.git';
const ROOT = process.env.RABBLE_MCP_ROOT || join(homedir(), 'rabble-mcp');
const BASE = join(ROOT, 'repo');
const WT = join(ROOT, 'wt');
const STATE_FILE = join(ROOT, 'state', 'checkouts.json');
const LOG_FILE = join(ROOT, 'logs', 'prune.log');
const MOBILEBUILDMCP_WORKSPACES = join(homedir(), 'Library/Developer/MobileBuildMCP/workspaces');
const BRANCH = /^(main|discobox\/issue-[0-9]{1,6})$/;
const STALE_MS = 2 * 24 * 60 * 60 * 1000;

const git = (args, cwd = BASE) => run('git', args, { cwd, maxBuffer: 16 << 20, timeout: 600_000 });

let queue = Promise.resolve();
const serial = (fn) => (queue = queue.then(fn, fn));

async function ensureBase() {
  if (!existsSync(join(BASE, '.git')) && !existsSync(join(BASE, 'HEAD'))) {
    mkdirSync(ROOT, { recursive: true });
    await run('git', ['clone', '--bare', '--filter=blob:none', REPO_URL, BASE], { timeout: 600_000 });
  }
}

function dirName(branch) {
  return branch.replace(/\//g, '-');
}

function branchOfDir(name) {
  return name === 'main' ? 'main' : name.replace(/^discobox-issue-/, 'discobox/issue-');
}

function readState() {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function writeState(state) {
  mkdirSync(join(ROOT, 'state'), { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify(state));
}

function touchCheckout(branch) {
  const state = readState();
  state[branch] = Date.now();
  writeState(state);
}

function log(lines) {
  if (!lines.length) return;
  mkdirSync(join(ROOT, 'logs'), { recursive: true });
  const stamp = new Date().toISOString();
  appendFileSync(LOG_FILE, lines.map((line) => `${stamp} ${line}`).join('\n') + '\n');
}

function dirSize(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    try {
      total += entry.isDirectory() ? dirSize(p) : statSync(p).size;
    } catch {
      // removed or unreadable mid-walk; not worth counting precisely
    }
  }
  return total;
}

async function branchExistsOnOrigin(branch) {
  const { stdout } = await git(['ls-remote', 'origin', `refs/heads/${branch}`]);
  return stdout.trim().length > 0;
}

// Removes a `discobox/issue-<N>` worktree once its branch is gone from
// GitHub, or once it hasn't been checked out in 2 days. Never `main`.
async function pruneCheckouts() {
  if (!existsSync(WT)) return [];
  const state = readState();
  const removed = [];
  for (const name of readdirSync(WT)) {
    if (name === 'main') continue;
    const branch = branchOfDir(name);
    const dir = join(WT, name);
    const exists = await branchExistsOnOrigin(branch);
    const lastSeen = state[branch] ?? Date.now();
    const idle = Date.now() - lastSeen > STALE_MS;
    if (!exists || idle) {
      const bytes = dirSize(dir);
      rmSync(dir, { recursive: true, force: true });
      delete state[branch];
      removed.push(branch);
      log([`removed checkout ${branch} (${exists ? 'idle 2+ days' : 'branch deleted'}), freed ${bytes} bytes from ${dir}`]);
    } else {
      state[branch] = lastSeen;
    }
  }
  writeState(state);
  return removed;
}

// Reads the DerivedData folder's own info.plist. `present: false` means the
// folder has no info.plist at all (prune it); `present: true, path:
// undefined` means it has one but WorkspacePath didn't match our XML regex —
// treated as a format we don't recognise, not as "gone", so a MobileBuildMCP
// change that writes a different shape logs a warning instead of silently
// emptying every DerivedData folder on the next checkout.
function workspacePathOf(derivedDataDir) {
  let plist;
  try {
    plist = readFileSync(join(derivedDataDir, 'info.plist'), 'utf8');
  } catch {
    return { present: false, path: undefined };
  }
  return { present: true, path: plist.match(/<key>WorkspacePath<\/key>\s*<string>([^<]*)<\/string>/)?.[1] };
}

// Removes DerivedData folders whose checkout is gone, and test-products /
// result-bundles entries older than 2 days. Paths come from homedir(), never
// a hard-coded user name, since this runs as whichever user owns the box.
function pruneBuildCaches() {
  if (!existsSync(MOBILEBUILDMCP_WORKSPACES)) return [];
  const removed = [];
  for (const ws of readdirSync(MOBILEBUILDMCP_WORKSPACES)) {
    const wsDir = join(MOBILEBUILDMCP_WORKSPACES, ws);
    const derivedData = join(wsDir, 'DerivedData');
    if (existsSync(derivedData)) {
      for (const name of readdirSync(derivedData)) {
        if (!name.startsWith('Rabble-')) continue;
        const dir = join(derivedData, name);
        const { present, path: workspacePath } = workspacePathOf(dir);
        if (present && workspacePath === undefined) {
          log([`skipped build cache ${dir}: info.plist present but WorkspacePath not found (format mismatch?)`]);
          continue;
        }
        if (workspacePath !== undefined && existsSync(workspacePath)) continue;
        const bytes = dirSize(dir);
        rmSync(dir, { recursive: true, force: true });
        removed.push(dir);
        log([`removed build cache ${dir} (${workspacePath ? `checkout gone: ${workspacePath}` : 'no info.plist'}), freed ${bytes} bytes`]);
      }
    }
    for (const sub of ['test-products', 'result-bundles']) {
      const subDir = join(wsDir, sub);
      if (!existsSync(subDir)) continue;
      for (const name of readdirSync(subDir)) {
        const p = join(subDir, name);
        let st;
        try {
          st = statSync(p);
        } catch {
          continue; // removed mid-walk
        }
        if (Date.now() - st.mtimeMs <= STALE_MS) continue;
        const bytes = st.isDirectory() ? dirSize(p) : st.size;
        rmSync(p, { recursive: true, force: true });
        removed.push(p);
        log([`removed ${sub} entry ${p}, freed ${bytes} bytes`]);
      }
    }
  }
  return removed;
}

async function checkout(branch) {
  if (typeof branch !== 'string' || !BRANCH.test(branch)) {
    throw new Error('branch must be "main" or "discobox/issue-<N>" (push it to GitHub first)');
  }
  await ensureBase();
  const prunedCheckouts = await pruneCheckouts();
  const prunedBuildCaches = pruneBuildCaches();
  await git(['worktree', 'prune']);
  await git(['fetch', '--force', '--no-tags', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
  const { stdout: sha } = await git(['rev-parse', `refs/remotes/origin/${branch}`]);
  const dir = join(WT, dirName(branch));
  if (existsSync(join(dir, '.git'))) {
    await git(['checkout', '--force', '--detach', sha.trim()], dir);
    // Keep Xcode's build folders between checkouts of the same branch.
    await git(['clean', '-fdq', '-e', 'build', '-e', '.build', '-e', 'DerivedData'], dir);
  } else {
    mkdirSync(WT, { recursive: true });
    await git(['worktree', 'add', '--force', '--detach', dir, sha.trim()]);
  }
  touchCheckout(branch);
  const ios = join(dir, 'ios');
  return {
    branch,
    commit: sha.trim(),
    worktree: dir,
    projectPath: join(ios, 'Rabble.xcodeproj'),
    scheme: 'Rabble',
    bundleId: 'radio.rabble.ios',
    prunedCheckouts,
    prunedBuildCaches,
  };
}

const TOOLS = [
  {
    name: 'checkout',
    description:
      'Fetch a pushed branch of rothgar/rabble.radio ("main" or "discobox/issue-<N>") onto the Mac mini and return its ' +
      'Xcode projectPath, scheme and bundleId for the MobileBuildMCP simulator tools (leave derivedDataPath unset: ' +
      'MobileBuildMCP keeps a warm build per project). Push your ' +
      'branch first; call again after every push. A worktree whose branch is gone from GitHub, or untouched for 2 ' +
      'days, is removed, and its build caches with it.',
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
