import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCALE,
  LOCALE_COOKIE,
  SUPPORTED_LOCALES,
  isLocale,
  negotiateLocale,
  resolveLocale,
} from '@/lib/locale';

describe('isLocale', () => {
  it('accepts every supported locale', () => {
    for (const locale of SUPPORTED_LOCALES) expect(isLocale(locale)).toBe(true);
  });

  it('rejects unsupported tags, null and undefined', () => {
    expect(isLocale('fr')).toBe(false);
    expect(isLocale(null)).toBe(false);
    expect(isLocale(undefined)).toBe(false);
    expect(isLocale('')).toBe(false);
  });
});

describe('negotiateLocale', () => {
  it('picks a supported primary subtag from Accept-Language', () => {
    expect(negotiateLocale('ja-JP,ja;q=0.9,en;q=0.8')).toBe('ja');
    expect(negotiateLocale('en-US,en;q=0.9')).toBe('en');
  });

  it('prefers the highest q value', () => {
    expect(negotiateLocale('fr;q=0.9,ja;q=0.95,en;q=0.5')).toBe('ja');
  });

  it('is null when nothing supported is offered', () => {
    expect(negotiateLocale('fr-FR,de;q=0.8')).toBeNull();
    expect(negotiateLocale(null)).toBeNull();
    expect(negotiateLocale(undefined)).toBeNull();
    expect(negotiateLocale('')).toBeNull();
  });

  it('treats q=0 as "not acceptable" (RFC 7231 7.1.4), not "least preferred"', () => {
    expect(negotiateLocale('fr,ja;q=0')).toBeNull();
    expect(negotiateLocale('ja;q=0,en;q=0.5')).toBe('en');
  });
});

describe('resolveLocale', () => {
  it('prefers a valid cookie over everything else', () => {
    expect(resolveLocale('ja', 'en-US')).toBe('ja');
  });

  it('falls back to Accept-Language when the cookie is absent or invalid', () => {
    expect(resolveLocale(undefined, 'ja-JP,ja;q=0.9')).toBe('ja');
    expect(resolveLocale('fr', 'ja-JP')).toBe('ja');
  });

  it('falls back to the default locale when nothing matches', () => {
    expect(resolveLocale(undefined, undefined)).toBe(DEFAULT_LOCALE);
    expect(resolveLocale('fr', 'de-DE')).toBe(DEFAULT_LOCALE);
  });
});

describe('LOCALE_COOKIE', () => {
  it('is a stable name the language switcher and request config both use', () => {
    expect(LOCALE_COOKIE).toBe('NEXT_LOCALE');
  });
});
