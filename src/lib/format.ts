// src/lib/format.ts
//
// Shared date and size formatters. Each one renders a distinct style, so a
// caller picks the function whose output it needs rather than passing options.

/** `YYYY-MM-DD HH:MM UTC` for admin tables; empty for an invalid date. */
export function formatUtcDateTime(d: Date): string {
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

/**
 * Medium date with short time in `locale` (e.g. `12月4日(木) 21:00` in `ja`);
 * empty for null or an invalid date. `locale` defaults to the viewer's
 * browser/OS locale — pass the app's resolved locale (`useLocale()`) so a
 * show's time follows the language switcher, not just the OS setting.
 */
export function formatLocalDateTime(iso: string | null, locale?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
  }).format(d);
}

/**
 * Medium date, no time of day, in `locale` (e.g. `Nov 1, 2026` in `en`,
 * `2026年11月1日` in `ja`); empty for null or an invalid date.
 */
export function formatLocalDate(iso: string | null, locale?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(d);
}

/** `1,234.5h` — hours with at most one decimal, for admin tables. */
export function formatHours(hours: number): string {
  return `${hours.toLocaleString(undefined, { maximumFractionDigits: 1 })}h`;
}

/** `512 KB` under a megabyte, `1.5 MB` above; empty for null, zero or non-finite. */
export function formatSize(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}
