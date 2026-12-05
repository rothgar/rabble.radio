'use client';

// src/components/LanguageSwitcher.tsx
//
// English / 日本語. No URL change: picking a language sets the NEXT_LOCALE
// cookie (src/lib/locale.ts) and refreshes, so src/i18n/request.ts picks it
// up on the next render.

import { useTransition } from 'react';
import type { ReactElement } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { LOCALE_COOKIE, SUPPORTED_LOCALES, type Locale } from '@/lib/locale';

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

/** Not a hook or a component, so outside the React Compiler's reach — it can write to `document` directly. */
function writeLocaleCookie(next: Locale): void {
  document.cookie = `${LOCALE_COOKIE}=${next}; path=/; max-age=${ONE_YEAR_SECONDS}; SameSite=Lax`;
}

/**
 * Best-effort: persists the pick as this account's stored locale (issue
 * #500) for server-written text sent outside a page — push, the Bluesky
 * live status. A signed-out visitor gets a 401, which this silently drops;
 * they only ever get the cookie above.
 */
function persistLocale(next: Locale): void {
  fetch('/api/me/locale', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ locale: next }),
  }).catch(() => undefined);
}

export function LanguageSwitcher({ className = '' }: { className?: string }): ReactElement {
  const locale = useLocale() as Locale;
  const t = useTranslations('LanguageSwitcher');
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const setLocale = (next: Locale): void => {
    if (next === locale || pending) return;
    writeLocaleCookie(next);
    persistLocale(next);
    startTransition(() => {
      router.refresh();
    });
  };

  return (
    <div
      role="group"
      aria-label={t('label')}
      className={`inline-flex items-center gap-1 ${className}`}
      data-testid="language-switcher"
    >
      {SUPPORTED_LOCALES.map((loc) => (
        <button
          key={loc}
          type="button"
          onClick={() => setLocale(loc)}
          aria-pressed={locale === loc}
          disabled={pending}
          className={`inline-flex min-h-touch items-center rounded-sm px-2 text-caption transition-colors hover:bg-[var(--color-ink-muted)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent-2)] ${
            locale === loc ? 'text-[var(--color-text)]' : 'text-[var(--color-text-tertiary)]'
          }`}
          data-testid={`language-switcher-${loc}`}
        >
          {loc === 'en' ? t('english') : t('japanese')}
        </button>
      ))}
    </div>
  );
}

export default LanguageSwitcher;
