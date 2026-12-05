// src/app/api/push/device/route.ts
//
// POST   { token, platform, appVersion, locale? } -> { id, count }   register this device for the user
// DELETE { token }                                -> { removed }    forget it
// All require a session.
//
// `locale` (issue #500) is the app's explicit alternative to the
// Accept-Language header it already sends, for the user's stored locale
// (server-written text sent outside a page: push, the Bluesky live
// status). An explicit `locale` always wins and pins the stored value
// (issue #562); with none, the header only bootstraps it while nobody has
// chosen one yet. An unrecognized or missing value leaves the stored
// locale alone either way.

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError, readJson, requireUser } from '@/lib/api';
import {
  countDeviceTokens,
  parseDeviceToken,
  PushValidationError,
  removeDeviceToken,
  saveDeviceToken,
} from '@/lib/push';
import { isLocale, negotiateLocale } from '@/lib/locale';
import { observeUserLocale, setUserLocale } from '@/lib/users';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;
  const body = await readJson<{ token?: unknown; platform?: unknown; appVersion?: unknown; locale?: unknown }>(
    request,
    'Body must be JSON.'
  );
  if (body instanceof NextResponse) return body;
  try {
    const input = parseDeviceToken(body);
    const { id } = await saveDeviceToken(user.did, input);
    const explicitLocale = typeof body.locale === 'string' && isLocale(body.locale) ? body.locale : undefined;
    if (explicitLocale) {
      await setUserLocale(user.did, explicitLocale);
    } else {
      const observed = negotiateLocale(request.headers.get('accept-language'));
      if (observed) await observeUserLocale(user.did, observed);
    }
    return NextResponse.json({ id, count: await countDeviceTokens(user.did) }, { status: 200 });
  } catch (err) {
    if (err instanceof PushValidationError) {
      return jsonError(400, 'validation_error', err.message);
    }
    throw err;
  }
}

export async function DELETE(request: NextRequest): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;
  const body = await readJson<{ token?: unknown }>(request, 'Body must be JSON.');
  if (body instanceof NextResponse) return body;
  if (typeof body.token !== 'string') {
    return jsonError(400, 'validation_error', 'token is required.');
  }
  const removed = await removeDeviceToken(user.did, body.token);
  return NextResponse.json({ removed }, { status: 200 });
}
