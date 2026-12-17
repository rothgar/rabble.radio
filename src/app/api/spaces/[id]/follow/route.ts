// src/app/api/spaces/[id]/follow/route.ts
//
// "Follow this show" — notified only when this exact show goes live as its
// host, unlike /api/hosts/[did]/follow which fires for any of the host's
// shows.
//   GET  -> { following: boolean }                (401 signed out)
//   POST -> body { on: boolean } -> { following }  (401 signed out)
// Delivered by polling GET /api/me/reminders?due=1 and by web push the
// moment the host goes on air (src/lib/push.ts#pushShowFollowersOnAir).

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError, readJson, requireUser } from '@/lib/api';
import { resolveGatedSpace } from '@/lib/space-access';
import { hasShowFollow, setShowFollow } from '@/lib/show-follows';
import {
  deleteShowSubscription,
  showRecordAtUri,
  writeShowSubscription,
} from '@/lib/show-records';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;
  const { id } = await context.params;
  const { space, allowed } = id
    ? await resolveGatedSpace(id, user.did)
    : { space: null, allowed: false };
  if (!space || !allowed) return jsonError(404, 'not_found');
  return NextResponse.json({ following: await hasShowFollow(space.id, user.did) }, { status: 200 });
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
  const { space, allowed } = id
    ? await resolveGatedSpace(id, user.did)
    : { space: null, allowed: false };
  if (!space) return jsonError(404, 'not_found');
  // The AT-URI of this show's `radio.rabble.show` record, in the host's repo:
  // the target of the follower's `radio.rabble.show.subscription` record.
  const showAtUri = showRecordAtUri(space.host.did, space.id);
  // The access gate runs before any body validation (issue #758): a viewer
  // who fails it gets the same 404 as a missing show whatever the body says,
  // so the request can never confirm the show exists.
  if (!allowed) {
    // Turning a follow OFF only deletes the caller's own row, so it stays
    // allowed even for a viewer the host has since blocked (issue #722) —
    // otherwise they could never clear a pre-block follow. The answer is the
    // same 404 as a missing show, never a 200 that would confirm the show
    // exists (issue #758).
    if (body && body.on === false) {
      await deleteShowSubscription(user.did, showAtUri).catch(() => {});
      await setShowFollow(space.id, user.did, false).catch(() => {});
    }
    return jsonError(404, 'not_found');
  }
  // A JSON body of `null` parses to null: treat it as any other non-object
  // body (400) rather than throwing on `body.on` (which would 500 and, for a
  // gated viewer, leak the show's existence via the status code).
  if (!body || typeof body.on !== 'boolean') {
    return jsonError(400, 'validation_error', "'on' must be a boolean.");
  }
  if (body.on && space.host.did === user.did) {
    return jsonError(400, 'validation_error', 'You cannot follow your own show.');
  }
  // The PDS record is written/deleted before the index row (issue #978): the
  // `ShowFollow` row stays rabble's source of truth, the PDS record is the
  // public copy. Both are best-effort — a PDS hiccup never blocks the follow.
  if (body.on) {
    await writeShowSubscription(user.did, showAtUri);
  } else {
    await deleteShowSubscription(user.did, showAtUri);
  }
  const following = await setShowFollow(space.id, user.did, body.on);
  return NextResponse.json({ following }, { status: 200 });
}
