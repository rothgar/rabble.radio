// src/lib/anonymous.ts
//
// Anonymous (not signed in) listeners join LiveKit rooms with a synthetic
// identity so they are counted as listeners but never rendered as active
// participants and can never be invited to stage. Shared by the join route
// (server) and the room UI (client), so this module must stay free of
// server-only imports.
//
// The rabble_anon_id cookie holds a random *secret*, not the identity: the
// LiveKit identity is a one-way hash of it, so an identity read out of a
// room's participant list can never be turned back into a cookie and claimed
// as someone else's (issue #874).

export const ANONYMOUS_IDENTITY_PREFIX = 'anon:';

export function isAnonymousIdentity(identity: string | null | undefined): boolean {
  return typeof identity === 'string' && identity.startsWith(ANONYMOUS_IDENTITY_PREFIX);
}

/** A rabble_anon_id cookie secret: 128 random bits, hex-encoded. */
const ANON_SECRET_PATTERN = /^[0-9a-f]{32}$/;

/** True when the value is a well-formed rabble_anon_id cookie secret. */
export function isAnonSecret(value: string): boolean {
  return ANON_SECRET_PATTERN.test(value);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Mint a fresh rabble_anon_id cookie secret: 128 random bits, hex-encoded. */
export function newAnonSecret(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return toHex(bytes);
}

/**
 * The LiveKit identity for a cookie secret: `anon:` + SHA-256(secret), hex.
 * One-way, so an identity seen in a room's participant list cannot be turned
 * back into the cookie that mints it.
 */
export async function identityForSecret(secret: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(secret)
  );
  return ANONYMOUS_IDENTITY_PREFIX + toHex(new Uint8Array(digest));
}
