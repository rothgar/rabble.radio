#!/usr/bin/env node
// scripts/qa-session-refresh.mjs — keep the QA account signed in on rabble.rodeo.
//
//   node scripts/qa-session-refresh.mjs [--cookie-file=PATH] [--secret=rabble-qa-session] [--dry-run]
//
// Run daily by rabble-qa-session.timer on the owner's machine
// (docs/discobox.md, "QA account"). Reads the stored bs_spaces_session value
// (default ~/.config/rabble-qa/session-cookie), calls GET /api/me on
// rabble.rodeo with it, and when the app answers as rabble-qa with a renewed
// cookie (rolling sessions, renewSessionIfStale in src/lib/session.ts) writes
// it back to the file and into the discobox secret, through a mode-600 temp
// file (`discobox secret update --value-json @file`), never argv. Exits 1
// once the session no longer signs in, so the unit fails visibly. Never
// prints the value: its output lands in the journal.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

export const COOKIE_NAME = 'bs_spaces_session';
export const QA_HANDLE = 'rabble-qa.bsky.social';

/**
 * The bs_spaces_session value among a response's Set-Cookie headers, or null (none, or a deletion).
 * @param {string[] | undefined} setCookies
 * @returns {string | null}
 */
export function renewedCookie(setCookies) {
  for (const header of setCookies ?? []) {
    const [pair, ...attrs] = String(header).split(';');
    const eq = pair.indexOf('=');
    if (eq < 0 || pair.slice(0, eq).trim() !== COOKIE_NAME) continue;
    const value = pair.slice(eq + 1).trim();
    const deleted = attrs.some((a) => /^\s*max-age\s*=\s*0\s*$/i.test(a));
    return value && !deleted ? value : null;
  }
  return null;
}

const run = promisify(execFile);
const arg = (name, dflt) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=') ?? dflt;

async function main() {
  const file = arg('cookie-file', path.join(homedir(), '.config/rabble-qa/session-cookie'));
  const secret = arg('secret', 'rabble-qa-session');
  const dryRun = process.argv.includes('--dry-run');
  const base = (process.env.RABBLE_QA_BASE ?? 'https://rabble.rodeo').replace(/\/$/, '');
  const current = (await readFile(file, 'utf8')).trim();
  const res = await fetch(`${base}/api/me`, {
    headers: { cookie: `${COOKIE_NAME}=${current}` },
    redirect: 'manual',
    signal: AbortSignal.timeout(20000),
  });
  const handle = res.status === 200 ? (await res.json()).handle : null;
  if (handle !== QA_HANDLE) {
    console.error(`GET ${base}/api/me -> ${res.status}${handle ? ` (${handle})` : ''}: the QA session no longer signs in; sign in again (docs/discobox.md, "QA account")`);
    process.exit(1);
  }
  const next = renewedCookie(res.headers.getSetCookie());
  const value = next ?? current;
  // The secret gets the value whenever it differs from the last one pushed: a
  // renewal, or a fresh sign-in saved to the file by hand.
  const pushedFile = `${file}.pushed`;
  const digest = createHash('sha256').update(value).digest('hex');
  const pushed = (await readFile(pushedFile, 'utf8').catch(() => '')).trim();
  const renewed = Boolean(next && next !== current);
  if (!renewed && digest === pushed) {
    console.log(`signed in as ${handle}; no renewal due`);
    return;
  }
  if (dryRun) {
    console.log(`signed in as ${handle}; would ${renewed ? 'store the renewed session and ' : ''}update the ${secret} secret`);
    return;
  }
  const tmp = `${file}.tmp`;
  const json = `${file}.json`;
  try {
    if (renewed) {
      await writeFile(tmp, value, { mode: 0o600 });
      await rename(tmp, file);
    }
    await writeFile(json, JSON.stringify({ token: value }), { mode: 0o600 });
    await run(process.env.DISCOBOX ?? 'discobox', ['secret', 'update', secret, '--value-json', `@${json}`], { timeout: 60000 });
    await writeFile(pushedFile, digest, { mode: 0o600 });
  } finally {
    await rm(json, { force: true });
    await rm(tmp, { force: true });
  }
  console.log(`signed in as ${handle}; ${renewed ? 'renewed the session and ' : ''}updated the ${secret} secret`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
