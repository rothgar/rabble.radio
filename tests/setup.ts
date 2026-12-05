import '@testing-library/jest-dom/vitest';
import { expect, vi } from 'vitest';
import { toHaveNoViolations } from 'jest-axe';
import { createTranslator } from 'use-intl/core';
import en from '../messages/en.json';
import ja from '../messages/ja.json';

expect.extend(toHaveNoViolations);

// Component tests render a bare component, not the root layout's
// NextIntlClientProvider — so every test gets real English strings from
// messages/en.json without needing to wrap each render(). Locale-switching
// and Japanese copy are covered at the message/locale level instead
// (tests/lib/locale.test.ts, tests/i18n/*), not by re-rendering every
// component in Japanese.
//
// `createTranslator` is next-intl's own underlying (non-hook) translator —
// real ICU (plurals, select, rich text), not a hand-rolled `{var}` regex —
// so a message using `{count, plural, one {...} other {...}}` behaves
// identically here and in production.
vi.mock('next-intl', () => {
  // The real next-intl memoizes the translator it returns (stable across
  // re-renders as long as locale/messages/namespace don't change), so
  // production code can depend on `t` in a useCallback/useMemo/useEffect
  // dependency array. It also works in async Server Components, which have
  // no live hook dispatcher to call a real `useMemo` from — next-intl's
  // server build isn't backed by React hooks at all, just a plain function.
  // A per-namespace cache mirrors both properties without needing one.
  // `createTranslator`'s generics tie the namespace param to a literal
  // union of the real message tree's keys, which only works for a call site
  // that knows its namespace statically. This mock forwards whatever
  // namespace a component passes at runtime, so it's typed loosely here —
  // `t` is still the real, fully-typed `Translator` everywhere it's used.
  type AnyTranslator = ((key: string, values?: Record<string, unknown>) => string) & {
    rich: (key: string, values?: Record<string, unknown>) => unknown;
    markup: (key: string, values?: Record<string, unknown>) => string;
    raw: (key: string) => unknown;
    has: (key: string) => boolean;
  };
  const createAnyTranslator = createTranslator as unknown as (config: {
    locale: string;
    namespace?: string;
    messages: unknown;
    onError: (error: unknown) => void;
    getMessageFallback: (info: { namespace?: string; key: string }) => string;
  }) => AnyTranslator;
  const translatorCache = new Map<string | undefined, AnyTranslator>();
  const translatorFor = (namespace?: string): AnyTranslator => {
    let t = translatorCache.get(namespace);
    if (!t) {
      t = createAnyTranslator({
        locale: 'en',
        namespace,
        messages: en,
        onError: (error) => {
          throw error;
        },
        getMessageFallback: ({ namespace: ns, key }) => {
          throw new Error(`next-intl mock: no message for "${ns ? `${ns}.${key}` : key}"`);
        },
      });
      translatorCache.set(namespace, t);
    }
    return t;
  };
  return {
    useTranslations: translatorFor,
    useLocale: () => 'en',
    useMessages: () => en,
    useFormatter: () => ({
      dateTime: (date: Date, options?: Intl.DateTimeFormatOptions) =>
        new Intl.DateTimeFormat('en', options).format(date),
      number: (value: number, options?: Intl.NumberFormatOptions) =>
        new Intl.NumberFormat('en', options).format(value),
    }),
    NextIntlClientProvider: ({ children }: { children: unknown }) => children,
    // Exported here too (not just from the 'next-intl/server' mock below) so
    // both mocks can share one translator cache/factory via a single module.
    __translatorFor: translatorFor,
  };
});

// The async Server Component form (`next-intl/server`): `getTranslations`
// must be awaited, unlike the sync `useTranslations` above — real async
// Server Components (no live hook dispatcher) use this one, never the sync
// hook form (see src/app/page.tsx's `HomeBody`, REVIEW.md on this). Shares
// the same per-namespace translator cache as the 'next-intl' mock via a
// dynamic import, so a namespace built through either path is the same
// `Translator` instance.
//
// `getTranslations({ locale, namespace })` (issue #500: server-written text
// addressed to one person's own stored locale, not the request's) is a
// second overload real next-intl supports alongside the plain-namespace
// one above — a caller passing an explicit locale gets that locale's real
// messages (messages/en.json or messages/ja.json), not the component
// mock's English-only cache.
vi.mock('next-intl/server', async () => {
  const nextIntl = (await import('next-intl')) as unknown as {
    __translatorFor: (namespace?: string) => unknown;
  };
  // Same loose cast as the 'next-intl' mock above, for the same reason: a
  // caller here can name any namespace/locale pair at runtime.
  const createAnyTranslator = createTranslator as unknown as (config: {
    locale: string;
    namespace?: string;
    messages: unknown;
    onError: (error: unknown) => void;
    getMessageFallback: (info: { namespace?: string; key: string }) => string;
  }) => unknown;
  const messagesByLocale: Record<string, unknown> = { en, ja };
  const explicitLocaleCache = new Map<string, unknown>();
  const translatorForLocale = (locale: string, namespace?: string): unknown => {
    const cacheKey = `${locale}:${namespace ?? ''}`;
    let t = explicitLocaleCache.get(cacheKey);
    if (!t) {
      t = createAnyTranslator({
        locale,
        namespace,
        messages: messagesByLocale[locale] ?? en,
        onError: (error: unknown) => {
          throw error;
        },
        getMessageFallback: ({ namespace: ns, key }) => {
          throw new Error(`next-intl mock: no message for "${ns ? `${ns}.${key}` : key}" in "${locale}"`);
        },
      });
      explicitLocaleCache.set(cacheKey, t);
    }
    return t;
  };
  return {
    getTranslations: async (arg?: string | { locale?: string; namespace?: string }) => {
      if (typeof arg === 'string' || arg === undefined) {
        return nextIntl.__translatorFor(arg);
      }
      return translatorForLocale(arg.locale ?? 'en', arg.namespace);
    },
    getLocale: async () => 'en',
    getMessages: async () => en,
  };
});

// ActiveRoomProvider (mounted in the root layout, so present under almost
// every component under test) calls next/navigation's useRouter — real in
// the app, but there's no App Router context in happy-dom. A test file that
// drives navigation mocks next/navigation itself, which overrides this.
vi.mock('next/navigation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/navigation')>();
  return { ...actual, useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) };
});
