// src/app/api/hosts/[did]/tip/route.ts
//
// POST /api/hosts/[did]/tip
//   body { amountCents, spaceId?, returnPath? } -> { url }
// Starts a Stripe Checkout session for a one-off tip to a host and returns
// its URL for the browser to redirect to (Apple Pay/Google Pay ride along
// automatically — no bespoke wallet code, src/lib/payments.ts). Works
// signed in or anonymous, like listening itself; 503 while Stripe isn't
// configured yet (tipsEnabled).

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError, readJson } from '@/lib/api';
import { getUserByDid } from '@/lib/users';
import { startTip, TipValidationError } from '@/lib/tips';
import { tipsEnabled, PaymentsConfigError } from '@/lib/payments';
import { originFromRequest } from '@/lib/spaces';
import { getCurrentUser, isSafeRedirectPath } from '@/lib/session';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ did: string }> }
): Promise<NextResponse> {
  if (!tipsEnabled()) {
    return jsonError(503, 'tips_disabled', 'Tipping is not set up yet.');
  }

  const { did } = await context.params;
  const host = did ? await getUserByDid(did) : null;
  if (!host) return jsonError(404, 'not_found');

  const viewer = await getCurrentUser();
  if (viewer && viewer.did === host.did) {
    return jsonError(400, 'validation_error', 'You cannot tip yourself.');
  }

  const body = await readJson<{ amountCents?: unknown; spaceId?: unknown; returnPath?: unknown }>(
    request,
    'Body must be JSON.'
  );
  if (body instanceof NextResponse) return body;

  const returnPath =
    typeof body.returnPath === 'string' && isSafeRedirectPath(body.returnPath) ? body.returnPath : '/hosts';
  const origin = originFromRequest(request);
  const join = returnPath.includes('?') ? '&' : '?';
  const hostName = host.displayName?.trim() || `@${host.handle}`;

  try {
    const { url } = await startTip({
      hostDid: host.did,
      hostName,
      spaceId: typeof body.spaceId === 'string' ? body.spaceId : null,
      amountCents: body.amountCents,
      successUrl: `${origin}${returnPath}${join}tip=success`,
      cancelUrl: `${origin}${returnPath}${join}tip=cancelled`,
    });
    return NextResponse.json({ url }, { status: 200 });
  } catch (err) {
    if (err instanceof TipValidationError) {
      return jsonError(400, 'validation_error', err.message);
    }
    if (err instanceof PaymentsConfigError) {
      return jsonError(503, 'tips_disabled', 'Tipping is not set up yet.');
    }
    throw err;
  }
}
