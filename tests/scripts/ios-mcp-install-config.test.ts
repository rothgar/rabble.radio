// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// scripts/ios-mcp/install.sh writes ~/rabble-mcp/config.json by piping an
// inline Node script to `node -`. Running install.sh itself needs npm/curl
// network access, so this extracts just that script and runs it in a scratch
// HOME, the way install.sh does (#642: mcp-proxy never respawned a dead
// stdio child because the generated config never set autoReconnect).

const INSTALL_SH = join(__dirname, '../../scripts/ios-mcp/install.sh');

function extractConfigScript(): string {
  const source = readFileSync(INSTALL_SH, 'utf8');
  const match = source.match(/node - <<'NODE'\n([\s\S]*?)\nNODE\n/);
  if (!match) throw new Error('could not find the node heredoc in install.sh');
  return match[1];
}

interface GeneratedConfig {
  mcpProxy: { options: { autoReconnect: boolean; authTokens: string[] } };
  mcpServers: { xcode: { options: { toolFilter: { list: string[] } } } };
}

let root: string;
let config: GeneratedConfig;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'ios-mcp-install-'));
  writeFileSync(join(root, 'token'), 'deadbeef');
  execFileSync(process.execPath, ['-'], {
    cwd: root,
    input: extractConfigScript(),
    env: { ...process.env, HOME: root },
  });
  config = JSON.parse(readFileSync(join(root, 'config.json'), 'utf8')) as GeneratedConfig;
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('ios-mcp install.sh generated config (#642)', () => {
  it('turns on autoReconnect at the mcpProxy level, so every backend inherits it', () => {
    expect(config.mcpProxy.options.autoReconnect).toBe(true);
  });

  it('still carries the auth token and the xcode tool filter', () => {
    expect(config.mcpProxy.options.authTokens).toEqual(['deadbeef']);
    expect(config.mcpServers.xcode.options.toolFilter.list).toContain('session_set_defaults');
  });
});
