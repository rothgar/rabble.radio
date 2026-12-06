// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseReset } from '../../scripts/box-watch-reset.mjs';

// scripts/box-watch-reset.mjs: box-watch read a date-bearing reset time
// ("Dec 7, 5pm (UTC)") a day early (#668) — it dropped the month and day,
// and "(UTC)" alone (no slash) was not read as a zone at all.

describe('parseReset', () => {
  const now = new Date('2026-12-06T12:00:00Z'); // a Sunday

  it.each([
    ['Dec 7, 5pm (UTC)', '2026-12-07T17:00:00.000Z'],
    ['10:50pm (UTC)', '2026-12-06T22:50:00.000Z'],
    ['Mon 12:00am (America/Los_Angeles)', '2026-12-07T08:00:00.000Z'],
  ])('reads %j against a fixed now', (text, want) => {
    expect(new Date(parseReset(text, now)!).toISOString()).toBe(want);
  });

  it('reads a bare time in the box\'s own timezone', () => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const got = new Date(parseReset('3pm', now)!);
    expect(got.toLocaleString('en-US', { timeZone: zone, hour12: false })).toContain('15:00');
    expect(got.getTime()).toBeGreaterThan(now.getTime());
  });

  it('rolls a time that has already passed today to the next day', () => {
    const afterThreePm = new Date('2026-12-06T16:00:00Z'); // past 3pm UTC
    expect(new Date(parseReset('3pm (UTC)', afterThreePm)!).toISOString()).toBe('2026-12-07T15:00:00.000Z');
  });

  it('keeps a date that is still ahead in the current year', () => {
    const nextMarch = new Date('2027-03-01T00:00:00Z');
    expect(new Date(parseReset('Dec 7, 5pm (UTC)', nextMarch)!).toISOString()).toBe('2027-12-07T17:00:00.000Z');
  });

  it('rolls a date that has already passed this year to next year', () => {
    const nextMarch = new Date('2027-03-01T00:00:00Z');
    expect(new Date(parseReset('Jan 1, 5pm (UTC)', nextMarch)!).toISOString()).toBe('2028-01-01T17:00:00.000Z');
  });

  it('tolerates empty text', () => {
    expect(parseReset(null)).toBeNull();
    expect(parseReset(undefined)).toBeNull();
  });
});
