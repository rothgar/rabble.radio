// tests/scripts/android-version.test.ts
//
// defaultVersionCode() from scripts/lib/android-version.mjs: Play refuses a
// repeat versionCode and warns when one jumps far above the last, so the code
// must increase on every workflow run and on every retry of the same run,
// stay small, and let an optional base lift it past a code Play has already
// seen (after a workflow rename resets GitHub's run number).

import { describe, expect, it } from 'vitest';
import { defaultVersionCode } from '../../scripts/lib/android-version.mjs';

describe('defaultVersionCode', () => {
  it('increases with each workflow run', () => {
    expect(defaultVersionCode(8)).toBe(801);
    expect(defaultVersionCode(9)).toBeGreaterThan(defaultVersionCode(8));
  });

  it('increases on a same-run retry, and the next run still outranks any retry', () => {
    expect(defaultVersionCode(8, 2)).toBeGreaterThan(defaultVersionCode(8, 1));
    expect(defaultVersionCode(9, 1)).toBeGreaterThan(defaultVersionCode(8, 99));
  });

  it('accepts the env strings GitHub provides', () => {
    expect(defaultVersionCode('12' as unknown as number, '3' as unknown as number)).toBe(1203);
  });

  it('adds a base to lift the code past one Play already accepted', () => {
    expect(defaultVersionCode(1, 1, 5000)).toBe(500101);
  });

  it('stays far under the Play ceiling', () => {
    expect(defaultVersionCode(20_000_000, 99)).toBeLessThan(2_100_000_000);
  });
});
