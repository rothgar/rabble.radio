// src/app/api/push/device/route.ts
//
// POST   { token, platform, appVersion } -> { id, count }   register this device for the user
// DELETE { token }                       -> { removed }     forget it
// All require a session.

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError, readJson, requireUser } from '@/lib/api';
import {
  countDeviceTokens,
  parseDeviceToken,
  PushValidationError,
  removeDeviceToken,
  saveDeviceToken,
} from '@/lib/push';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;
  const body = await readJson<{ token?: unknown; platform?: unknown; appVersion?: unknown }>(
    request,
    'Body must be JSON.'
  );
  if (body instanceof NextResponse) return body;
  try {
    const input = parseDeviceToken(body);
    const { id } = await saveDeviceToken(user.did, input);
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
