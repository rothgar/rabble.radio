// src/lib/locale.ts
//
// Pure locale resolution shared by the server request config (src/i18n/request.ts,
// which has the cookie and the header) and its tests. No URL change: the
// locale never lives in the path, only in a cookie the language switcher sets.

export const SUPPORTED_LOCALES = ['en', 'ja'] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: Locale = 'en';

/** Cookie the language switcher writes; next-intl's own convention for a non-routed setup. */
export const LOCALE_COOKIE = 'NEXT_LOCALE';

export function isLocale(value: string | undefined | null): value is Locale {
  return value != null && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/**
 * One `Accept-Language` entry's tag, lowercased and stripped to its primary
 * subtag (`ja-JP` → `ja`), paired with its `q` weight (default 1).
 */
function parseAcceptLanguage(header: string): Array<{ tag: string; q: number }> {
  return header
    .split(',')
    .map((part) => {
      const [tagPart, ...params] = part.trim().split(';');
      const tag = tagPart.trim().toLowerCase().split('-')[0];
      const qParam = params.find((p) => p.trim().startsWith('q='));
      const q = qParam ? Number.parseFloat(qParam.trim().slice(2)) : 1;
      return { tag, q: Number.isFinite(q) ? q : 1 };
    })
    .filter((entry) => entry.tag.length > 0);
}

/** First supported locale in `Accept-Language`, highest `q` first; `null` if none matches. */
export function negotiateLocale(acceptLanguage: string | null | undefined): Locale | null {
  if (!acceptLanguage) return null;
  // RFC 7231 7.1.4: q=0 means "not acceptable", not "least preferred".
  const entries = parseAcceptLanguage(acceptLanguage)
    .filter((entry) => entry.q > 0)
    .sort((a, b) => b.q - a.q);
  for (const { tag } of entries) {
    if (isLocale(tag)) return tag;
  }
  return null;
}

/** Cookie, else `Accept-Language`, else {@link DEFAULT_LOCALE}. */
export function resolveLocale(
  cookieValue: string | null | undefined,
  acceptLanguage: string | null | undefined
): Locale {
  if (isLocale(cookieValue)) return cookieValue;
  return negotiateLocale(acceptLanguage) ?? DEFAULT_LOCALE;
}
