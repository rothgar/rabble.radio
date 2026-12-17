// src/app/api/auth/bluesky/callback/route.ts
//
// GET /api/auth/bluesky/callback?code=...&state=...
// Completes the OAuth flow. Fetches the user's profile from the PDS, upserts
// a `User` row, sets the session cookie, and redirects to `/spaces`.

import { NextResponse, type NextRequest } from 'next/server';
import { Agent } from '@atproto/api';
import { prisma } from '@/lib/db';
import { getOAuthClient } from '@/lib/auth';
import { resolveHandleToDid, HANDLE_INVALID } from '@/lib/atproto-runtime';
import { getSession, setSession, getAndClearLoginRedirect } from '@/lib/session';
import { createLogger, correlationIdFromRequest } from '@/lib/logger';
import { warmFollowCache } from '@/lib/follows';
import { warmBlockCache } from '@/lib/blocks';
import { findMigratedHostDid, reassignHostIdentity } from '@/lib/users';
import { importFollowsOnSignup } from '@/lib/follow-import';
import { OAUTH_STATE_TTL_MS } from '@/lib/oauth-session-store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: NextRequest): Promise<NextResponse> {
  const correlationId = correlationIdFromRequest(request);
  const log = createLogger({ correlationId });
  log.info('oauth.callback.received', { path: request.nextUrl.pathname });
  const params = request.nextUrl.searchParams;

  const publicUrl = process.env.PUBLIC_URL || 'https://rabble.invalid';

  // The authorization server answers a cancelled consent screen with
  // ?error=access_denied, which @atproto/oauth-client rethrows as an
  // OAuthCallbackError: the visitor's choice, not a server fault. But that
  // query param is the visitor's own, unverified claim — a forged or
  // replayed `state` throws the same error type and could tack on
  // ?error=access_denied too, so trusting the param alone would let an
  // attacker downgrade their own attempt to a quiet "cancelled" log. Check
  // our own in-flight OAuthState row for this `state` *before* calling
  // callback() (which deletes it on first use), so only a `state` this app
  // actually issued and hasn't consumed yet can count as a genuine
  // cancellation.
  let stateKnownForRejection = false;
  if (params.get('error') === 'access_denied') {
    const stateParam = params.get('state');
    const stateRow = stateParam
      ? await prisma.oAuthState.findUnique({ where: { key: stateParam }, select: { createdAt: true } })
      : null;
    stateKnownForRejection = Boolean(
      stateRow && Date.now() - stateRow.createdAt.getTime() <= OAUTH_STATE_TTL_MS
    );
  }

  let result;
  try {
    result = await (await getOAuthClient()).callback(params);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'OAuth callback failed.';
    if (stateKnownForRejection) {
      log.warn('oauth.callback.rejected', { reason: message });
      return NextResponse.redirect(new URL('/login?cancelled=1', publicUrl), { status: 302 });
    }
    log.error('oauth.callback.failed', { err, message });
    return NextResponse.json(
      { error: 'oauth_callback_failed', message, correlationId },
      { status: 400 }
    );
  }

  if (!result?.session) {
    log.error('oauth.callback.failed', { message: 'No session returned.' });
    return NextResponse.json(
      {
        error: 'oauth_callback_failed',
        message: 'OAuth callback did not return a session.',
        correlationId,
      },
      { status: 400 }
    );
  }

  const oauthSession = result.session;
  log.info('oauth.callback.result', {
    did: oauthSession.sub,
    hasSession: true,
  });
  const did = oauthSession.sub;
  const agent = new Agent(oauthSession as never);

  let handle = '';
  let displayName: string | null = null;
  let avatarUrl: string | null = null;

  try {
    const profile = await agent.getProfile({ actor: did });
    handle = profile.data.handle;
    displayName = profile.data.displayName ?? null;
    avatarUrl = profile.data.avatar ?? null;
  } catch {
    // Fall back to the DID if profile fetch fails; the User row will be filled
    // in later when the user revisits a page that triggers a refresh.
    handle = did;
  }

  let isNewUser = false;
  if (handle) {
    try {
      const existing = await prisma.user.findUnique({ where: { did } });
      isNewUser = !existing;
      if (!existing) {
        const migratedFromDid = await findMigratedHostDid(did, handle);
        if (migratedFromDid) {
          log.info('oauth.callback.did_migrated', { from: migratedFromDid, to: did });
          await reassignHostIdentity(migratedFromDid, did);
        }
      }
    } catch (err) {
      log.error('oauth.callback.did_migration_failed', { err, did });
      return NextResponse.json(
        {
          error: 'did_migration_failed',
          message: 'Failed to migrate host identity.',
          correlationId,
        },
        { status: 500 }
      );
    }

    // The PDS answering `getProfile` is whoever the signed-in DID's own
    // service endpoint points to — a self-hosted PDS can answer anything.
    // Forward-verify the claimed handle resolves back to this same DID
    // before persisting it (issue #714); otherwise don't trust it. A claim
    // that can't be checked is treated the same as a mismatch.
    if (handle !== did) {
      const verifiedDid = await resolveHandleToDid(handle).catch(() => null);
      if (verifiedDid !== did) handle = HANDLE_INVALID;
    }

    let user;
    try {
      user = await prisma.user.upsert({
        where: { did },
        create: {
          did,
          handle,
          displayName,
          avatarUrl,
        },
        update: {
          handle,
          displayName,
          avatarUrl,
          // Signing in means they are no longer signed out: clear the flag the
          // logout route sets so the follow-resync cron acts on them again
          // (issue #997).
          signedOutAt: null,
        },
      });
    } catch (err) {
      log.error('oauth.callback.user_upsert_failed', { err, did });
      return NextResponse.json(
        { error: 'user_upsert_failed', message: 'Failed to persist user.', correlationId },
        { status: 500 }
      );
    }

    if (user.bannedAt) {
      log.info('oauth.callback.banned', { did });
      const supportEmail = process.env.SUPPORT_EMAIL;
      return NextResponse.json(
        {
          error: 'account_banned',
          message: supportEmail
            ? `This account has been banned from rabble.radio. Contact ${supportEmail} to request being unbanned.`
            : 'This account has been banned from rabble.radio.',
          correlationId,
        },
        { status: 403 }
      );
    }
  }

  // Fill the follows and blocks caches while the browser follows the
  // redirect, so the home and hosts pages are ready on the first load.
  warmFollowCache(did);
  warmBlockCache(did);
  // A brand-new account silently imports every Bluesky follow as a
  // HostFollow row (issue #240); re-logins are covered by the daily cron
  // resync instead (src/lib/follow-import.ts).
  if (isNewUser) importFollowsOnSignup(did);

  const loginRedirect = await getAndClearLoginRedirect();
  await setSession({ did, handle });
  log.info('oauth.callback.success', { did, handle });

  // Belt and braces with isSafeRedirectPath: never leave our own origin.
  let redirectTo = new URL(loginRedirect ?? '/', publicUrl);
  if (redirectTo.origin !== new URL(publicUrl).origin) redirectTo = new URL('/', publicUrl);
  return NextResponse.redirect(redirectTo, { status: 302 });
}
