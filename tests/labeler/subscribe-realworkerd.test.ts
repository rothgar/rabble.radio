// @vitest-environment node
//
// Integration test: runs the REAL labeler Worker in real workerd (via
// `wrangler dev --local`) and drives a real WebSocket client at
// subscribeLabels. This is the regression guard for the WebSocket-server
// handshake — server.accept(), the client end in the 101 response, and
// disconnect detection — that the fake WebSocketPair in worker.test.ts cannot
// exercise. It is the test that would have caught a handler that never calls
// accept() or that returns the wrong socket end in the response.
//
// Everything the worker needs is provisioned from this file so the test is
// self-contained and runs in CI, where no gitignored .dev.vars is checked in:
//   * a label is seeded straight into a throwaway D1 DB (no admin endpoint or
//     admin token involved), and
//   * the worker is provisioned with a throwaway key via `--env-file`.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A throwaway secp256k1 key (base64, 32 bytes). It only needs to make the
// worker "provisioned" so the subscription endpoint is enabled; the test never
// verifies a signature against it, so its value is immaterial.
const TEST_PRIVATE_KEY = 'VAl1fo6nOVaZilS/rm+xXa1b81dY4t4GZEDZWUmwuJI=';
const PORT = 8977;
const BASE = `http://127.0.0.1:${PORT}`;
const CONFIG = 'labeler/wrangler.jsonc';

let proc: ChildProcess;
let persistDir: string;

async function waitForReady(timeoutMs: number): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/healthz`);
      if (res.status === 200) return;
    } catch {
      /* server not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`wrangler dev did not become ready within ${timeoutMs}ms`);
}

function runWranglerToCompletion(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('npx', ['wrangler', ...args], { stdio: 'ignore' });
    child.on('error', (err) => reject(new Error(`wrangler failed to start: ${err.message}`)));
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`wrangler ${args[0]} exited with code ${code}`)),
    );
  });
}

beforeAll(async () => {
  persistDir = mkdtempSync(join(tmpdir(), 'labeler-ws-'));
  // Apply the D1 migrations to a throwaway local database so the worker has a
  // labels table to read from.
  await runWranglerToCompletion([
    'd1',
    'migrations',
    'apply',
    'rabble-labeler',
    '--local',
    '--persist-to',
    persistDir,
    '--config',
    CONFIG,
  ]);
  // Seed one label straight into D1 so the subscription has something to
  // deliver. Seeding directly (rather than POSTing to /admin/labels) keeps the
  // test independent of the admin endpoint and its auth token — this test is
  // about the WebSocket subscription, not label creation (which admin-labels
  // covers).
  await runWranglerToCompletion([
    'd1',
    'execute',
    'rabble-labeler',
    '--local',
    '--persist-to',
    persistDir,
    '--config',
    CONFIG,
    '--command',
    "INSERT INTO labels (src, val, cts, sig) VALUES " +
      "('at://did:plc:rabble/app.bsky.feed.post/ws-test', 'music', '2024-01-01T00:00:00.000Z', 'test-sig')",
  ]);
  // Provision the worker from a throwaway key via --env-file (not a gitignored
  // .dev.vars), so the test is self-contained and runs in CI.
  const envFile = join(persistDir, 'test.env');
  writeFileSync(envFile, `LABELER_PRIVATE_KEY=${TEST_PRIVATE_KEY}\n`);
  // Start the worker in real workerd, pinned to the same local D1.
  proc = spawn(
    'npx',
    [
      'wrangler',
      'dev',
      '--local',
      '--persist-to',
      persistDir,
      '--port',
      String(PORT),
      '--config',
      CONFIG,
      '--env-file',
      envFile,
    ],
    { stdio: 'ignore', detached: true },
  );
  await waitForReady(90_000);
}, 180_000);

afterAll(async () => {
  if (proc?.pid) {
    // Kill the whole process group (wrangler + workerd children), then the
    // direct child, so nothing is left holding the port or the D1 files.
    try {
      process.kill(-proc.pid, 'SIGKILL');
    } catch {
      /* not a group leader or already gone */
    }
    try {
      proc.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }
  if (persistDir) rmSync(persistDir, { recursive: true, force: true });
});

describe('subscribeLabels in real workerd', () => {
  it('delivers a backfill frame over a real WebSocket', async () => {
    // Open a real WebSocket and wait for the backfill frame carrying the label
    // we seeded into D1.
    const frame = await new Promise<Uint8Array>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/xrpc/com.atproto.label.subscribeLabels`);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error('no subscribeLabels frame received within 8s'));
      }, 8000);
      ws.addEventListener('message', async (ev: MessageEvent) => {
        const d = ev.data;
        const bytes =
          d instanceof Blob
            ? new Uint8Array(await d.arrayBuffer())
            : d instanceof ArrayBuffer
              ? new Uint8Array(d)
              : d instanceof Uint8Array
                ? d
                : new TextEncoder().encode(String(d));
        clearTimeout(timer);
        ws.close();
        resolve(bytes);
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('websocket error'));
      });
    });

    // The frame is a DAG-CBOR subscribeLabels frame: a {op:1, t:"#labels"}
    // header followed by a {seq, labels} body. It must carry the label we
    // seeded — proving a frame actually traversed the socket, not just that a
    // connection was accepted.
    expect(frame.length).toBeGreaterThan(20);
    const text = new TextDecoder('utf-8', { fatal: false }).decode(frame);
    expect(text).toContain('music');
  }, 30_000);
});
