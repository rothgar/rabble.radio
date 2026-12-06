// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// #656: with CDPATH set, bash's `cd` prints the directory it resolved, so
// `here="$(cd "$(dirname "$0")" && pwd)"` in scripts/ios-mcp/install.sh
// captured two lines, and scp received two-line "filenames".

const REPO_ROOT = join(__dirname, '../..');

describe('ios-mcp install.sh with CDPATH set (#656)', () => {
  let root: string;
  let scpArgs: string[];

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'ios-mcp-cdpath-'));
    const bin = join(root, 'bin');
    mkdirSync(bin, { recursive: true });
    // Stub uname: always take install.sh's non-Darwin (scp-to-m1) branch,
    // so this test exercises the same path on every platform it runs on.
    writeFileSync(join(bin, 'uname'), '#!/bin/bash\necho Linux\n');
    // Stub ssh: succeed silently.
    writeFileSync(join(bin, 'ssh'), '#!/bin/bash\nexit 0\n');
    // Stub scp: record each argument verbatim in its own file.
    writeFileSync(
      join(bin, 'scp'),
      [
        '#!/bin/bash',
        'i=0',
        'for a in "$@"; do',
        '  i=$((i+1))',
        `  printf '%s' "$a" > "${root}/arg.\$i"`,
        'done',
        `echo "$i" > "${root}/argc"`,
        'exit 0',
        '',
      ].join('\n'),
    );
    chmodSync(join(bin, 'uname'), 0o755);
    chmodSync(join(bin, 'ssh'), 0o755);
    chmodSync(join(bin, 'scp'), 0o755);

    // Run the way a user would: from the repo root, relative path, CDPATH set.
    execFileSync('bash', ['scripts/ios-mcp/install.sh'], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        CDPATH: '.',
        IOS_MCP_HOST: 'm1-ai',
      },
    });

    const argc = Number(readFileSync(join(root, 'argc'), 'utf8').trim());
    scpArgs = Array.from({ length: argc }, (_, i) => readFileSync(join(root, `arg.${i + 1}`), 'utf8'));
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('passes scp single-line paths that exist on disk', () => {
    expect(scpArgs[0]).toBe('-q');
    expect(scpArgs).toHaveLength(5);
    const files = scpArgs.slice(1, 4);
    for (const file of files) {
      expect(file, `filename contains a newline: ${JSON.stringify(file)}`).not.toContain('\n');
      expect(existsSync(file), `scp target does not exist: ${JSON.stringify(file)}`).toBe(true);
    }
    expect(scpArgs[4]).toBe('m1-ai:rabble-mcp/');
  });
});
