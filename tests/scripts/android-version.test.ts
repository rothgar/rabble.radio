// tests/scripts/android-version.test.ts
//
// defaultVersionCode() from scripts/lib/android-version.mjs: Play refuses a
// repeat versionCode, so this must increase every minute, never approach the
// 32-bit Int / Play 2100000000 ceiling the issue's triage comment found the
// iOS build-number scheme (date -u +%Y%m%d%H%M) already overflows, and —
// reviewer finding t1 — still increase both on a same-run retry (GitHub's
// own "Re-run failed jobs") and on a second, separate run a few minutes
// later (a quick second v* tag), not just recompute the versionCode Play
// already rejected.

import { describe, expect, it } from 'vitest';
import { defaultVersionCode } from '../../scripts/lib/android-version.mjs';

describe('defaultVersionCode', () => {
  it('increases with each minute', () => {
    const now = Date.parse('2026-11-30T00:00:00Z');
    expect(defaultVersionCode(now + 60_000)).toBeGreaterThan(defaultVersionCode(now));
  });

  it('increases on a same-run retry (a later run attempt, same minute)', () => {
    const now = Date.parse('2026-11-30T00:00:00Z');
    const first = defaultVersionCode(now, 1);
    const retry = defaultVersionCode(now, 2);
    expect(retry).toBeGreaterThan(first);
    // The next minute's first attempt still outranks any same-minute retry.
    expect(defaultVersionCode(now + 60_000, 1)).toBeGreaterThan(defaultVersionCode(now, 99));
  });

  it('increases on a second, separate run a few minutes later (t1: a quick second tag)', () => {
    const now = Date.parse('2026-11-30T00:00:00Z');
    // Both are a fresh run's first attempt — GITHUB_RUN_ATTEMPT resets to 1
    // for a new workflow run, so only the minute tells them apart.
    expect(defaultVersionCode(now + 3 * 60_000, 1)).toBeGreaterThan(defaultVersionCode(now, 1));
  });

  it('is a positive integer, under the Play ceiling for decades', () => {
    const now = Date.parse('2026-11-30T00:00:00Z');
    const code = defaultVersionCode(now);
    expect(Number.isInteger(code)).toBe(true);
    expect(code).toBeGreaterThan(0);
    const in30Years = defaultVersionCode(now + 30 * 365 * 24 * 3_600_000, 99);
    expect(in30Years).toBeLessThan(2_100_000_000);
  });
});
