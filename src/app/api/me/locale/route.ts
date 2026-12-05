// src/app/api/me/locale/route.ts
//
// POST { locale: 'en' | 'ja' } -> { locale }
//
// Persists the signed-in user's preferred locale (src/lib/locale.ts), so
// server-written text sent outside a page — push notifications, the
// Bluesky live status (issue #500) — can address them in it even outside
// any request of theirs. Called by the language switcher
// (src/components/LanguageSwitcher.tsx) whenever a signed-in person picks a
// language; it's a no-op (401) for a signed-out visitor, who only gets the
// NEXT_LOCALE cookie that drives their own browser's rendering.

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError, readJson, requireUser } from '@/lib/api';
import { isLocale } from '@/lib/locale';
import { setUserLocale } from '@/lib/users';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;
  const body = await readJson<{ locale?: unknown }>(request, 'Body must be JSON.');
  if (body instanceof NextResponse) return body;
  const { locale } = body ?? {};
  if (typeof locale !== 'string' || !isLocale(locale)) {
    return jsonError(400, 'validation_error', 'locale must be "en" or "ja".');
  }
  await setUserLocale(user.did, locale);
  return NextResponse.json({ locale }, { status: 200 });
}
