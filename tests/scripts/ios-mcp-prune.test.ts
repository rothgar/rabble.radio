// @vitest-environment node
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// scripts/ios-mcp/checkout-server.mjs: pruning of closed issues' checkouts and
// their MobileBuildMCP build caches (#628). A local bare repository stands in
// for GitHub, so no network is needed. Tests run in sequence against one
// server instance, each building on the state the previous test left.

const SERVER = join(__dirname, '../../scripts/ios-mcp/checkout-server.mjs');
const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000;

const git = (args: string[], cwd: string) => execFileSync('git', args, { cwd, stdio: 'pipe' });

let child: ChildProcessWithoutNullStreams;
let root: string; // scratch root
let home: string; // fake $HOME for the server
let origin: string; // the stand-in for GitHub (bare repo)
let mcpRoot: string; // RABBLE_MCP_ROOT
let workspaces: string; // ~/Library/Developer/MobileBuildMCP/workspaces
const pending = new Map<number, (msg: Record<string, unknown>) => void>();
let nextId = 1;

function call(method: string, params?: unknown): Promise<Record<string, unknown>> {
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

async function checkout(branch: string) {
  const res = (await call('tools/call', { name: 'checkout', arguments: { branch } })) as {
    result: { isError?: boolean; content: { text: string }[] };
  };
  expect(res.result.isError).toBeUndefined();
  return JSON.parse(res.result.content[0].text) as Record<string, unknown>;
}

function derivedDataFor(name: string, workspacePath: string | undefined) {
  const ws = join(workspaces, `rabble-mcp-${name}`, 'DerivedData', `Rabble-${name}`);
  mkdirSync(ws, { recursive: true });
  if (workspacePath !== undefined) {
    writeFileSync(
      join(ws, 'info.plist'),
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
        '<plist version="1.0"><dict>',
        `<key>WorkspacePath</key><string>${workspacePath}</string>`,
        '</dict></plist>',
      ].join('\n'),
    );
  }
  return ws;
}

function ageFile(path: string, ageMs: number) {
  const t = (Date.now() - ageMs) / 1000;
  utimesSync(path, t, t);
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'ios-mcp-prune-'));
  origin = join(root, 'origin.git');
  const seed = join(root, 'seed');

  // A stand-in for GitHub with `main` and two open-issue branches.
  execFileSync('git', ['init', '-q', '--bare', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', seed]);
  execFileSync('git', ['config', 'user.email', 't@example.com'], { cwd: seed });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: seed });
  writeFileSync(join(seed, 'f.txt'), 'hi\n');
  git(['add', 'f.txt'], seed);
  git(['commit', '-qm', 'seed'], seed);
  git(['branch', 'discobox/issue-123'], seed);
  git(['branch', 'discobox/issue-456'], seed);
  git(['remote', 'add', 'origin', origin], seed);
  git(['push', '-q', 'origin', 'main', 'discobox/issue-123', 'discobox/issue-456'], seed);

  // The server's base repo: a bare clone, so ensureBase() skips cloning.
  mcpRoot = join(root, 'mcp');
  execFileSync('git', ['clone', '-q', '--bare', origin, join(mcpRoot, 'repo')]);

  home = join(root, 'home');
  workspaces = join(home, 'Library/Developer/MobileBuildMCP/workspaces');
  mkdirSync(workspaces, { recursive: true });

  child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, HOME: home, RABBLE_MCP_ROOT: mcpRoot },
  });
  createInterface({ input: child.stdout }).on('line', (line) => {
    const msg = JSON.parse(line) as Record<string, unknown>;
    pending.get(msg.id as number)?.(msg);
    pending.delete(msg.id as number);
  });
});

afterAll(() => {
  child.kill();
  rmSync(root, { recursive: true, force: true });
});

describe('ios-mcp checkout server pruning (#628)', () => {
  it('checks out two open issues and main', async () => {
    // An orphan DerivedData folder with no info.plist at all, and a stale
    // test-products / result-bundles entry, sit there from the start: they
    // don't depend on any checkout and should be gone after the very first
    // checkout call.
    derivedDataFor('orphan', undefined);
    const staleProducts = join(workspaces, 'rabble-mcp-wt', 'test-products', 'old-build');
    mkdirSync(staleProducts, { recursive: true });
    ageFile(staleProducts, TWO_DAYS_MS + 60_000);
    const freshProducts = join(workspaces, 'rabble-mcp-wt', 'test-products', 'new-build');
    mkdirSync(freshProducts, { recursive: true });
    const staleBundle = join(workspaces, 'rabble-mcp-wt', 'result-bundles', 'old.xcresult');
    mkdirSync(join(workspaces, 'rabble-mcp-wt', 'result-bundles'), { recursive: true });
    writeFileSync(staleBundle, 'x');
    ageFile(staleBundle, TWO_DAYS_MS + 60_000);

    await checkout('discobox/issue-123');
    await checkout('discobox/issue-456');
    await checkout('main');

    expect(existsSync(join(mcpRoot, 'wt/discobox-issue-123'))).toBe(true);
    expect(existsSync(join(mcpRoot, 'wt/discobox-issue-456'))).toBe(true);
    expect(existsSync(join(mcpRoot, 'wt/main'))).toBe(true);
    expect(existsSync(join(workspaces, 'rabble-mcp-orphan/DerivedData/Rabble-orphan'))).toBe(false);
    expect(existsSync(staleProducts)).toBe(false);
    expect(existsSync(freshProducts)).toBe(true);
    expect(existsSync(staleBundle)).toBe(false);
  });

  it('prunes the checkout and DerivedData of a branch deleted from origin', async () => {
    const derivedData = derivedDataFor('456', join(mcpRoot, 'wt/discobox-issue-456'));
    git(['branch', '-D', 'discobox/issue-456'], origin);

    await checkout('main');

    expect(existsSync(join(mcpRoot, 'wt/discobox-issue-456'))).toBe(false);
    expect(existsSync(derivedData)).toBe(false);
    // The still-open issue and main are untouched.
    expect(existsSync(join(mcpRoot, 'wt/discobox-issue-123'))).toBe(true);
    expect(existsSync(join(mcpRoot, 'wt/main'))).toBe(true);
  });

  it('prunes a checkout nothing has touched in 2 days, even if its branch still exists', async () => {
    const stateFile = join(mcpRoot, 'state/checkouts.json');
    const state = JSON.parse(readFileSync(stateFile, 'utf8')) as Record<string, number>;
    state['discobox/issue-123'] = Date.now() - (TWO_DAYS_MS + 60_000);
    writeFileSync(stateFile, JSON.stringify(state));

    await checkout('main');

    expect(existsSync(join(mcpRoot, 'wt/discobox-issue-123'))).toBe(false);
    expect(existsSync(join(mcpRoot, 'wt/main'))).toBe(true);
  });

  it('logs what it removed and how much space it freed', () => {
    const log = readFileSync(join(mcpRoot, 'logs/prune.log'), 'utf8');
    expect(log).toContain('discobox/issue-456');
    expect(log).toContain('branch deleted');
    expect(log).toContain('discobox/issue-123');
    expect(log).toContain('idle');
    expect(log).toMatch(/freed \d+ bytes/);
  });

  it('leaves a DerivedData folder alone when its info.plist has no recognisable WorkspacePath', async () => {
    // A format MobileBuildMCP might write that our regex doesn't match (a
    // binary plist, a renamed key, …): skip it rather than treat it as gone
    // and silently empty every DerivedData folder.
    const ws = join(workspaces, 'rabble-mcp-weird', 'DerivedData', 'Rabble-weird');
    mkdirSync(ws, { recursive: true });
    writeFileSync(join(ws, 'info.plist'), 'not a plist our regex understands');

    await checkout('main');

    expect(existsSync(ws)).toBe(true);
    const log = readFileSync(join(mcpRoot, 'logs/prune.log'), 'utf8');
    expect(log).toContain('format mismatch');
  });
});
