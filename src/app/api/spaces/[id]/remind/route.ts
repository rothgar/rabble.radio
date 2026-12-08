// src/app/api/spaces/[id]/remind/route.ts
//
// "Notify me" on a scheduled show.
//   GET  -> { reminded: boolean }               (401 signed out)
//   POST -> body { on: boolean } -> { reminded } (401 signed out)
// Reminders are delivered by polling GET /api/me/reminders?due=1.

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError, readJson, requireUser } from '@/lib/api';
import { resolveSpace } from '@/lib/spaces';
import { canAccessSpace } from '@/lib/space-access';
import { hasReminder, setReminder } from '@/lib/reminders';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;
  const { id } = await context.params;
  const space = id ? await resolveSpace(id) : null;
  if (!space) return jsonError(404, 'not_found');
  if (!(await canAccessSpace(space, user.did))) return jsonError(404, 'not_found');
  return NextResponse.json({ reminded: await hasReminder(space.id, user.did) }, { status: 200 });
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;
  // Read the body before resolving the show (#783): whether the body is
  // consumed must not depend on whether the show exists, or a stalled body
  // would confirm the show's existence. Mirrors POST /api/reports.
  const body = await readJson<{ on?: unknown }>(request, 'Body must be JSON.');
  if (body instanceof NextResponse) return body;
  const { id } = await context.params;
  const space = id ? await resolveSpace(id) : null;
  if (!space) return jsonError(404, 'not_found');
  // The access gate runs before any body validation (issue #758): a viewer
  // who fails it gets the same 404 as a missing show whatever the body says,
  // so the request can never confirm the show exists.
  if (!(await canAccessSpace(space, user.did))) {
    // Turning a reminder OFF only deletes the caller's own row, so it stays
    // allowed even for a viewer the host has since blocked (issue #722) —
    // but the answer is the same 404 as a missing show, never a 200 that
    // would confirm the show exists (issue #758).
    if (body && body.on === false) {
      await setReminder(space.id, user.did, false).catch(() => {});
    }
    return jsonError(404, 'not_found');
  }
  // A JSON body of `null` parses to null: treat it as any other non-object
  // body (400) rather than throwing on `body.on` (which would 500 and, for a
  // gated viewer, leak the show's existence via the status code).
  if (!body || typeof body.on !== 'boolean') {
    return jsonError(400, 'validation_error', "'on' must be a boolean.");
  }
  const reminded = await setReminder(space.id, user.did, body.on);
  return NextResponse.json({ reminded }, { status: 200 });
}
