// src/app/api/subscriptions/app-store/token/route.ts
//
// POST /api/subscriptions/app-store/token -> { token }
//
// Issues a fresh UUID for the iOS app to set as a StoreKit 2 purchase's
// `appAccountToken` (issue #483), so the verify and notifications routes
// (src/lib/app-store.ts#resolveAppStoreDid) can map Apple's signed
// payloads — which carry the token but never a did — back to this
// signed-in user. Insert-only
// (prisma/schema.prisma#AppStoreAccountToken): a fresh token per purchase
// attempt, never reused or rotated out, so a late notification for an old
// attempt still resolves.

import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/api';
import { prisma } from '@/lib/db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function newToken(): string {
  // randomUUID is available in Node 19+ and the runtime we target
  // (src/lib/anonymous.ts#newAnonymousIdentity does the same fallback).
  return (
    globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
  );
}

export async function POST(): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;

  const token = newToken();
  await prisma.appStoreAccountToken.create({ data: { token, did: user.did } });
  return NextResponse.json({ token }, { status: 200 });
}
