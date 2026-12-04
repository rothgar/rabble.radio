// tests/lib/did-allowlist.test.ts
//
// The three admin allowlists (ADMIN_DIDS, FEEDBACK_ADMIN_DIDS,
// REPORT_ADMIN_DIDS) match DIDs only: a Bluesky handle can be released and
// claimed by someone else, so a listed handle grants nothing. The comments
// beside each of them have to say the same thing (#460).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const m = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock('@/lib/logger', () => ({
  logger: { warn: m.warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { didAllowlist, isAllowlisted } from '@/lib/did-allowlist';

const root = join(__dirname, '..', '..');

/** Every place that documents one of the three allowlists. */
const SITES = [
  'src/lib/admin.ts',
  'src/lib/feedback.ts',
  'src/lib/reports.ts',
  'src/app/admin/page.tsx',
  'src/app/admin/feedback/page.tsx',
  'src/app/admin/reports/page.tsx',
];

beforeEach(() => vi.clearAllMocks());

describe('didAllowlist', () => {
  it('keeps only did: entries, so a handle can never grant a role', () => {
    const allow = didAllowlist(' DID:PLC:Admin , alice.test , @bob , did:plc:carol ');
    expect(allow).toEqual(new Set(['did:plc:admin', 'did:plc:carol']));
    expect(isAllowlisted({ did: 'did:plc:admin' }, allow)).toBe(true);
    // A listed handle grants nothing, even to its current holder.
    expect(isAllowlisted({ did: 'did:plc:other' }, allow)).toBe(false);
  });

  it('logs a dropped entry that can never match', () => {
    didAllowlist('alice.test, did:plc:carol');
    expect(m.warn).toHaveBeenCalledWith('did_allowlist.dropped_entry', { entry: 'alice.test' });
    expect(m.warn).toHaveBeenCalledTimes(1);
  });
});

describe('allowlist comments', () => {
  it('never promise that handles can be listed', () => {
    const stale = SITES.flatMap((rel) =>
      readFileSync(join(root, rel), 'utf8')
        .split('\n')
        .map((text, i) => ({ at: `${rel}:${i + 1}`, text }))
        .filter(({ text }) => /DIDs?\s*(?:or|\/)\s*handles?/i.test(text))
        .map(({ at, text }) => `${at}  ${text.trim()}`)
    );
    expect(stale).toEqual([]);
  });
});
