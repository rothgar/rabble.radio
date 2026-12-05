// src/lib/session.ts
//
// iron-session wrapper for the Bluesky Spaces MVP. Stores the authenticated
// DID and handle in a sealed cookie. The cookie name is `bs_spaces_session`
// and the encryption key is derived from SESSION_SECRET.

import { cookies } from 'next/headers';
import { getIronSession, type SessionOptions } from 'iron-session';
import { prisma } from '@/lib/db';
import { DEFAULT_LOCALE, isLocale, type Locale } from '@/lib/locale';

export interface BlueskySession {
  did?: string;
  handle?: string;
}

export interface AppSessionData {
  bluesky?: BlueskySession;
  loginRedirect?: string;
  /** When this cookie was last sealed for a signed-in user (epoch ms); see renewSessionIfStale. */
  issuedAt?: number;
}

const COOKIE_NAME = 'bs_spaces_session';

/**
 * How long a session lasts without use. Both the cookie's maxAge and the seal's
 * own expiry: iron-session's seal defaults to 14 days, which used to sign
 * people out halfway through the cookie's 30.
 */
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;

/** A signed-in session older than this is resealed on its next /api/me call. */
export const SESSION_RENEW_AFTER_MS = 24 * 60 * 60 * 1000;

function sessionOptions(): SessionOptions {
  const secret = process.env.SESSION_SECRET;
  if (!secret) {
    throw new Error(
      'SESSION_SECRET environment variable is required for signed session cookies.'
    );
  }
  if (secret.length < 32) {
    throw new Error(
      'SESSION_SECRET must be at least 32 characters long.'
    );
  }
  return {
    password: secret,
    cookieName: COOKIE_NAME,
    ttl: SESSION_TTL_SECONDS,
    cookieOptions: {
      secure: process.env.NODE_ENV === 'production',
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: SESSION_TTL_SECONDS,
    },
  };
}

/**
 * Read the current session from request cookies (server components / route
 * handlers). Always returns an object; properties are undefined until
 * `setSession` is called.
 */
export async function getSession(): Promise<AppSessionData> {
  const cookieStore = await cookies();
  const session = await getIronSession<AppSessionData>(
    cookieStore,
    sessionOptions()
  );
  return session;
}

/**
 * Persist session data. Mutates the cookie store so subsequent calls to
 * `getSession` reflect the new values.
 */
export async function setSession(data: BlueskySession): Promise<void> {
  const cookieStore = await cookies();
  const session = await getIronSession<AppSessionData>(
    cookieStore,
    sessionOptions()
  );
  session.bluesky = data;
  session.issuedAt = Date.now();
  await session.save();
}

/**
 * Rolling sessions: reseal a signed-in session that is more than a day old,
 * so the 30-day limit counts from the last visit rather than the sign-in.
 * Only from a route handler (cookies can't be set while rendering); /api/me
 * calls it once it has checked the user exists and isn't banned. Sessions
 * from before issuedAt existed count as stale. Returns whether it resealed.
 */
export async function renewSessionIfStale(now: number = Date.now()): Promise<boolean> {
  const cookieStore = await cookies();
  const session = await getIronSession<AppSessionData>(cookieStore, sessionOptions());
  if (!session.bluesky?.did) return false;
  if (typeof session.issuedAt === 'number' && now - session.issuedAt < SESSION_RENEW_AFTER_MS) return false;
  session.issuedAt = now;
  await session.save();
  return true;
}

/**
 * True for a same-origin path: starts with one "/", and contains no "\\"
 * (the URL parser treats a backslash as a slash, so "/\\evil.com" would
 * resolve to https://evil.com/) and no control characters.
 */
export function isSafeRedirectPath(next: string): boolean {
  if (!next.startsWith('/') || next.startsWith('//')) return false;
  if (/[\\\u0000-\u001f]/.test(next)) return false;
  return true;
}

/**
 * Store a post-login redirect path in the session so the OAuth callback can
 * pick it up. Only accepts same-origin paths (see isSafeRedirectPath).
 */
export async function saveLoginRedirect(next: string): Promise<void> {
  if (!isSafeRedirectPath(next)) return;
  const cookieStore = await cookies();
  const session = await getIronSession<AppSessionData>(cookieStore, sessionOptions());
  session.loginRedirect = next;
  await session.save();
}

/**
 * Read and clear the stored post-login redirect path. Returns null if none.
 */
export async function getAndClearLoginRedirect(): Promise<string | null> {
  const cookieStore = await cookies();
  const session = await getIronSession<AppSessionData>(cookieStore, sessionOptions());
  const next = session.loginRedirect ?? null;
  if (next) {
    session.loginRedirect = undefined;
    await session.save();
  }
  return next;
}

/**
 * Clear the session cookie.
 */
export async function destroySession(): Promise<void> {
  const cookieStore = await cookies();
  const session = await getIronSession<AppSessionData>(
    cookieStore,
    sessionOptions()
  );
  session.destroy();
}

/**
 * Returns the public subset of the authenticated user (if any). A platform
 * admin ban (src/lib/admin.ts) takes effect immediately: a banned DID reads
 * back as signed out here so every caller treats them as an anonymous
 * visitor rather than re-checking ban status itself.
 */
export async function getCurrentUser(): Promise<{
  did: string;
  handle: string;
  displayName: string | null;
  locale: Locale;
} | null> {
  const session = await getSession();
  if (!session.bluesky?.did || !session.bluesky?.handle) {
    return null;
  }
  const row = await prisma.user.findUnique({
    where: { did: session.bluesky.did },
    select: { bannedAt: true, displayName: true, locale: true },
  });
  if (row?.bannedAt) {
    return null;
  }
  return {
    did: session.bluesky.did,
    handle: session.bluesky.handle,
    displayName: row?.displayName ?? null,
    locale: isLocale(row?.locale) ? row.locale : DEFAULT_LOCALE,
  };
}
