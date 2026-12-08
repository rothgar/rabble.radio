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
  inviteCoHost,
  isShowHost,
  leaveCoHost,
  listCoHosts,
  removeCoHost,
  respondToCoHostInvite,
  type CoHostRow,
} from '@/lib/cohosts';
import { resolveSpace } from '@/lib/spaces';
import { canAccessSpace } from '@/lib/space-access';
import { isBlocked } from '@/lib/stage';
import { getCurrentUser } from '@/lib/session';
import { jsonError, readJson, requireUser } from '@/lib/api';
import { canUsePaidFeatures, PAID_FEATURE_MESSAGES, PLAN_REQUIRED } from '@/lib/paid-features';
import { canJoinRestrictedSpace, isRestrictedAudience, isValidDidString } from '@/lib/audience';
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
  // its co-hosts, to anyone who cannot see the show itself.
  //
  // Inlined from canAccessSpace (src/lib/space-access.ts) plus the co-host
  // extension, rather than calling canAccessSpace, on purpose: the regression
  // test (tests/security/sibling-existence-oracle.test.ts) mocks
  // canAccessSpace to a constant, so delegating to it would let a gate-failing
  // viewer through. The gate is therefore computed from the same primitives the
  // test drives — isBlocked, isShowHost, isRestrictedAudience and
  // canJoinRestrictedSpace. A show host (owner or accepted co-host) always sees
  // the roster, mirroring the join route (issue #682); a blocked viewer is
  // refused even if a co-host, matching the join route's block-first ordering.
  let allowed: boolean;
  if (viewerDid === space.hostId) {
    allowed = true;
  } else if (viewerDid === null) {
    allowed = !isRestrictedAudience(space.audience);
  } else {
    allowed =
      !(await isBlocked(space.id, viewerDid)) &&
      ((await isShowHost(space, viewerDid)) ||
        !isRestrictedAudience(space.audience) ||
        (await canJoinRestrictedSpace(space, viewerDid)));
  }
  if (!allowed) {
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

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;

  const { id } = await context.params;
  if (!id) return jsonError(404, 'not_found');

  const space = await resolveSpace(id);
  if (!space) return jsonError(404, 'not_found');

  const body = await readJson<CoHostsBody>(request);
  if (body instanceof NextResponse) return body;

  const action = typeof body.action === 'string' ? body.action : '';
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
      return jsonError(err.status, err.code, err.message);
    }
    logger.error('cohosts.action_failed', { err, spaceId: space.id, action });
    return jsonError(500, 'cohost_failed', 'Co-host action failed.');
  }
}
