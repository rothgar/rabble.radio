// src/app/api/spaces/[id]/cohosts/route.ts
//
// Co-host management for a show (issue #682).
//
// GET  /api/spaces/[id]/cohosts
//   The show's co-hosts. The owner, an accepted co-host, and any viewer who
//   clears the show's audience/block gate (the same gate as GET
//   /api/spaces/[id]) see the accepted co-hosts; the owner sees every invite
//   with its status so they can manage pending and declined ones. Viewers who
//   fail the gate get 404, as if the show did not exist (issue #761).
//
// POST /api/spaces/[id]/cohosts
//   { action: 'invite',  did, handle? }  owner only, paid plan; invite a co-host
//   { action: 'accept' }                 the invitee accepts their own invite
//   { action: 'decline' }                the invitee declines their own invite
//   { action: 'remove',  did }           owner removes any co-host
//   { action: 'leave' }                  a co-host leaves the show
//
// Returns the refreshed list so the client can re-render without a second
// round trip: { ok: true, coHosts: [...] }.

import { NextResponse, type NextRequest } from 'next/server';
import {
  CoHostError,
  getCoHostRow,
  inviteCoHost,
  leaveCoHost,
  listCoHosts,
  removeCoHost,
  respondToCoHostInvite,
  type CoHostRow,
} from '@/lib/cohosts';
import { resolveSpace } from '@/lib/spaces';
import { canAccessSpace, canAccessSpaceOrHost } from '@/lib/space-access';
import { getCurrentUser } from '@/lib/session';
import { jsonError, readJson, requireUser } from '@/lib/api';
import { canUsePaidFeatures, PAID_FEATURE_MESSAGES, PLAN_REQUIRED } from '@/lib/paid-features';
import { isValidDidString } from '@/lib/audience';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface CoHostView {
  did: string;
  handle: string | null;
  status: string;
  invitedBy?: string;
  createdAt?: string;
}

function toView(row: CoHostRow, detailed: boolean): CoHostView {
  return {
    did: row.did,
    handle: row.handle,
    status: row.status,
    ...(detailed
      ? { invitedBy: row.invitedBy, createdAt: row.createdAt.toISOString() }
      : {}),
  };
}

/** The list a given viewer may see: the owner sees every row with its full
 *  status; everyone else sees only the accepted co-hosts (public). */
function viewFor(rows: CoHostRow[], isOwner: boolean): CoHostView[] {
  if (isOwner) return rows.map((r) => toView(r, true));
  return rows
    .filter((r) => r.status === 'accepted')
    .map((r) => toView(r, false));
}

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id } = await context.params;
  if (!id) return jsonError(404, 'not_found');

  const space = await resolveSpace(id);
  if (!space) return jsonError(404, 'not_found');

  let viewerDid: string | null = null;
  try {
    viewerDid = (await getCurrentUser())?.did ?? null;
  } catch {
    viewerDid = null;
  }
  // The same audience/block gate as GET /api/spaces/[id] (issue #761): a
  // restricted show's co-host list must not confirm the show exists, or name
  // its co-hosts, to anyone who cannot see the show itself. The gate is the
  // shared canAccessSpace plus the co-host case, kept in one place in
  // src/lib/space-access.ts so it cannot drift from the rest of the app
  // (issue #797). An accepted co-host sees the roster even on a restricted
  // show (issue #682); a blocked viewer is refused even if a co-host.
  if (!(await canAccessSpaceOrHost(space, viewerDid))) {
    return jsonError(404, 'not_found');
  }
  const isOwner = viewerDid !== null && viewerDid === space.hostId;

  const rows = await listCoHosts(space.id);
  return NextResponse.json({ coHosts: viewFor(rows, isOwner) }, { status: 200 });
}

interface CoHostsBody {
  action?: unknown;
  did?: unknown;
  handle?: unknown;
}

const COHOST_ACTIONS = ['invite', 'accept', 'decline', 'remove', 'leave'] as const;

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;

  const { id } = await context.params;
  if (!id) return jsonError(404, 'not_found');

  // Validate the body before touching the space so a malformed, empty or
  // unknown-action body is answered identically whether or not the show
  // exists: the request body must never be an existence oracle (#787).
  const body = await readJson<CoHostsBody>(request);
  if (body instanceof NextResponse) return body;

  const action = typeof body.action === 'string' ? body.action : '';
  if (!(COHOST_ACTIONS as readonly string[]).includes(action)) {
    return jsonError(
      400,
      'validation_error',
      "action must be one of 'invite', 'accept', 'decline', 'remove', or 'leave'."
    );
  }

  const space = await resolveSpace(id);
  if (!space) return jsonError(404, 'not_found');

  // A caller who fails the access gate and holds no co-host row gets the same
  // bare 404 as a missing show, so a gated show is indistinguishable from a
  // missing one (#787). Callers with a row (pending, accepted or declined)
  // carry on, so an invitee who cannot clear the audience gate can still
  // answer their invite.
  if (!(await canAccessSpace(space, user.did))) {
    const row = await getCoHostRow(space.id, user.did);
    if (!row) return jsonError(404, 'not_found');
  }

  const isOwner = user.did === space.hostId;

  try {
    switch (action) {
      case 'invite': {
        // Same audience/block gate as GET (issue #761): a gate-failing viewer
        // gets 404, not a 403 that would confirm the show exists.
        if (!(await canAccessSpace(space, user.did))) {
          return jsonError(404, 'not_found');
        }
        if (!isOwner) {
          return jsonError(403, 'forbidden', 'Only the show host can invite co-hosts.');
        }
        if (typeof body.did !== 'string' || !isValidDidString(body.did)) {
          return jsonError(400, 'validation_error', 'A valid co-host DID is required.');
        }
        const handle =
          typeof body.handle === 'string' && body.handle.trim().length > 0
            ? body.handle.trim().slice(0, 256)
            : null;
        if (!(await canUsePaidFeatures(user))) {
          return jsonError(403, PLAN_REQUIRED, PAID_FEATURE_MESSAGES.cohost);
        }
        await inviteCoHost({
          spaceId: space.id,
          did: body.did,
          handle,
          invitedBy: user.did,
        });
        break;
      }
      case 'accept':
        await respondToCoHostInvite(space.id, user.did, 'accepted');
        break;
      case 'decline':
        await respondToCoHostInvite(space.id, user.did, 'declined');
        break;
      case 'remove': {
        // Same audience/block gate as GET (issue #761): see the invite case.
        if (!(await canAccessSpace(space, user.did))) {
          return jsonError(404, 'not_found');
        }
        if (!isOwner) {
          return jsonError(403, 'forbidden', 'Only the show host can remove a co-host.');
        }
        if (typeof body.did !== 'string' || !isValidDidString(body.did)) {
          return jsonError(400, 'validation_error', 'A valid co-host DID is required.');
        }
        await removeCoHost(space.id, body.did);
        break;
      }
      case 'leave':
        await leaveCoHost(space.id, user.did);
        break;
      default:
        return jsonError(
          400,
          'validation_error',
          "action must be one of 'invite', 'accept', 'decline', 'remove', or 'leave'."
        );
    }

    const rows = await listCoHosts(space.id);
    return NextResponse.json(
      { ok: true, coHosts: viewFor(rows, isOwner) },
      { status: 200 }
    );
  } catch (err) {
    if (err instanceof CoHostError) {
      // A missing invite/co-host row must be indistinguishable from a missing
      // show (#787): answer the bare 404, never the row-specific message.
      if (err.code === 'not_found') return jsonError(404, 'not_found');
      return jsonError(err.status, err.code, err.message);
    }
    logger.error('cohosts.action_failed', { err, spaceId: space.id, action });
    return jsonError(500, 'cohost_failed', 'Co-host action failed.');
  }
}
