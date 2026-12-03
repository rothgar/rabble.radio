// @vitest-environment node
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// scripts/ios-mcp/checkout-server.mjs: the stdio MCP server that puts a pushed
// branch on the Mac mini. Only the protocol and the branch guard are tested;
// a valid branch would clone from GitHub.

const SERVER = join(__dirname, '../../scripts/ios-mcp/checkout-server.mjs');

let child: ChildProcessWithoutNullStreams;
let root: string;
const pending = new Map<number, (msg: Record<string, unknown>) => void>();
let nextId = 1;

function call(method: string, params?: unknown): Promise<Record<string, unknown>> {
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'ios-mcp-'));
  child = spawn(process.execPath, [SERVER], { env: { ...process.env, RABBLE_MCP_ROOT: join(root, 'mcp') } });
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

describe('ios-mcp checkout server', () => {
  it('answers initialize and lists the checkout tool', async () => {
    const init = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
    expect(init.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'rabble-checkout' } });
    const list = (await call('tools/list')) as { result: { tools: { name: string; inputSchema: { required: string[] } }[] } };
    expect(list.result.tools.map((t) => t.name)).toEqual(['checkout']);
    expect(list.result.tools[0].inputSchema.required).toEqual(['branch']);
  });

  it.each(['feature/x', 'discobox/issue-12; rm -rf ~', '../main', 'discobox/issue-', 'refs/heads/main', ''])(
    'refuses branch %j without touching git',
    async (branch) => {
      const res = (await call('tools/call', { name: 'checkout', arguments: { branch } })) as {
        result: { isError: boolean; content: { text: string }[] };
      };
      expect(res.result.isError).toBe(true);
      expect(res.result.content[0].text).toContain('discobox/issue-<N>');
      expect(existsSync(join(root, 'mcp'))).toBe(false);
    },
  );

  it('rejects unknown tools and methods', async () => {
    const tool = (await call('tools/call', { name: 'shell', arguments: {} })) as { error: { code: number } };
    expect(tool.error.code).toBe(-32602);
    const method = (await call('resources/list')) as { error: { code: number } };
    expect(method.error.code).toBe(-32601);
  });
});
