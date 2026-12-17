// src/lib/system-host.ts
//
// The reserved account that owns a hostless placeholder show (issue #265):
// a real `User` row, so `Space.hostId` stays the required column it always
// was and every `space.host.*` read in src/, android/ and ios/ keeps
// working untouched. Nobody signs in as it — no OAuth session ever
// resolves to this DID — so it never goes through the Bluesky publish
// paths (calendar events, on-air status, popular-show announcements) that
// a real host's `did`/`handle` would.

import { prisma } from '@/lib/db';

export const SYSTEM_HOST_DID = 'did:rabble:system';
export const SYSTEM_HOST_HANDLE = 'system.rabble.radio';
export const SYSTEM_HOST_DISPLAY_NAME = 'rabble radio';
/** The R logo (src/app/icon.svg, served at /icon.svg) stands in for the system host's avatar. */
export const SYSTEM_HOST_AVATAR_URL = '/icon.svg';

export function isSystemHost(did: string): boolean {
  return did === SYSTEM_HOST_DID;
}

/** Idempotent: creates the system host's `User` row the first time it's needed. */
export async function ensureSystemHostUser(): Promise<void> {
  await prisma.user.upsert({
    where: { did: SYSTEM_HOST_DID },
    create: {
      did: SYSTEM_HOST_DID,
      handle: SYSTEM_HOST_HANDLE,
      displayName: SYSTEM_HOST_DISPLAY_NAME,
    },
    update: {},
  });
}
