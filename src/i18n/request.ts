import { cookies, headers } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';
import { isLocale, LOCALE_COOKIE, resolveLocale } from '@/lib/locale';

export default getRequestConfig(async ({ locale: override }) => {
  // A caller addressing one specific person outside their own request (a
  // push notification, a Bluesky live status) passes their stored locale
  // explicitly — `getTranslations({ locale, namespace })` — and that wins
  // over this request's own cookie/header, which belongs to whoever is
  // currently browsing, not the recipient.
  if (isLocale(override)) {
    return {
      locale: override,
      messages: (await import(`../../messages/${override}.json`)).default,
    };
  }

  const [cookieStore, headerStore] = await Promise.all([cookies(), headers()]);
  const locale = resolveLocale(
    cookieStore.get(LOCALE_COOKIE)?.value,
    headerStore.get('accept-language')
  );

  return {
    locale,
    messages: (await import(`../../messages/${locale}.json`)).default,
  };
});
