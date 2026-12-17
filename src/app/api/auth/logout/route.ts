// src/app/api/auth/logout/route.ts
//
// POST/GET /api/auth/logout
// Clears the session cookie and redirects to `/`.

import { NextResponse } from 'next/server';
import { destroySession, getSession } from '@/lib/session';
import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Base URL for the post-logout redirect. Prefers the configured public
 * origin (so a deployment behind a TLS-terminating proxy redirects to the
 * https host), falling back to the request's own origin for local dev.
 */
function canonicalBaseUrl(request: Request): string {
  const configured =
    process.env.PUBLIC_URL?.trim() || process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  return new URL(request.url).origin;
}

async function handleLogout(request: Request): Promise<NextResponse> {
  // Read the DID before clearing the cookie so we can flag the user as signed
  // out: the follow-resync cron skips signed-out users rather than making an
  // authenticated read on their behalf (issue #997). The OAuth session itself
  // is left in place on purpose — the PDS recording copy and the end-of-show
  // teardown still need it to act on the user's behalf after they sign out.
  const session = await getSession();
  const did = session.bluesky?.did;
  await destroySession();
  if (did) {
    // Best-effort: a DB failure here must not block clearing the cookie,
    // or a user on a shared device stays signed in (fails open).
    try {
      await prisma.user.updateMany({ where: { did }, data: { signedOutAt: new Date() } });
    } catch (err) {
      logger.warn('logout.signout_flag_failed', {
        errorName: err instanceof Error ? err.name : typeof err,
        errorCode: (err as { code?: unknown })?.code,
      });
    }
  }
  const url = new URL('/', canonicalBaseUrl(request));
  return NextResponse.redirect(url, { status: 302 });
}

// GET exists for the /logout page's meta refresh and plain links. A link on
// another site would also hit it with the SameSite=Lax cookie attached, so
// refuse cross-site navigations (every current browser sends Sec-Fetch-Site).
export async function GET(request: Request): Promise<NextResponse> {
  if (request.headers.get('sec-fetch-site') === 'cross-site') {
    return NextResponse.redirect(new URL('/', request.url), { status: 303 });
  }
  return handleLogout(request);
}

export async function POST(request: Request): Promise<NextResponse> {
  return handleLogout(request);
}
