// src/app/api/spaces/[id]/stage/route.ts
//
// POST /api/spaces/[id]/stage
//
// Stage management endpoint. Accepts the following actions:
//   - invite:   host invites an audience member to the stage; pending until
//               they accept or decline (body.targetIdentity). Refused with
//               409 { error: 'stage_full', limit } once the host, speakers
//               and pending invites already fill the host's plan's stage
//               cap (issue #485).
//   - accept:   target accepts a pending invite, muted (returns speaker
//               token); also refused with 409 stage_full if the stage
//               filled up while the invite was pending
//   - decline:  target declines a pending invite
//   - leave:    speaker leaves stage (returns audience token)
//   - remove:   host removes a speaker (body.targetIdentity, returns audience token)
//   - claim:    claim a hostless placeholder show (issue #265), first come
//               first served; the caller re-joins afterward to pick up the
//               host role
//
// Requires authentication. Returns:
//   { token, wsUrl, role, roomName, identity } on accept/leave/remove
//   { ok: true } on invite/decline
//
// GET /api/spaces/[id]/stage
//
// The caller's own stage status: whether they currently hold a speaker
// slot, whether the show is on air, and a pending stage invite waiting for
// them. Clients that cannot rely on LiveKit data messages (the mobile apps,
// and the web room as a fallback) poll this while in the room.

import { NextResponse, type NextRequest } from 'next/server';
import {
  acceptStageInvite,
  blockFromSpace,
  claimHost,
  declineStageInvite,
  getPendingInvite,
  inviteToStage,
  kickFromSpace,
  leaveStage,
  listActiveSpeakers,
  muteSpeaker,
  removeFromStage,
  StageError,
} from '@/lib/stage';
import { defaultPublicOrigin, resolveSpace } from '@/lib/spaces';
import { canAccessSpace } from '@/lib/space-access';
import { jsonError, readJson, requireUser, type CurrentUser } from '@/lib/api';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface StageBody {
  action?: unknown;
  targetIdentity?: unknown;
  /** Block scope for the `block` action (issue #748): 'show' or 'network'. */
  scope?: unknown;
}

interface SuccessTokenBody {
  token: string;
  wsUrl: string;
  role: string;
  roomName: string;
  identity: string;
}

interface OkBody {
  ok: true;
}

export interface StageStatusBody {
  onAir: boolean;
  onStage: boolean;
  pendingInvite: { hostDid: string; createdAt: number } | null;
}

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;
  const { id } = await context.params;
  if (!id) {
    return jsonError(404, 'not_found');
  }
  const space = await resolveSpace(id);
  if (!space) {
    return jsonError(404, 'not_found');
  }
  if (!(await canAccessSpace(space, user.did))) {
    return jsonError(404, 'not_found');
  }
  const [invite, speakers] = await Promise.all([
    getPendingInvite(space.id, user.did),
    listActiveSpeakers(space.id),
  ]);
  return NextResponse.json(
    {
      onAir: space.isLive,
      onStage: space.hostId === user.did || speakers.includes(user.did),
      pendingInvite: invite ? { hostDid: invite.hostDid, createdAt: invite.createdAt } : null,
    },
    { status: 200 }
  );
}

interface ActionContext {
  user: CurrentUser;
  id: string;
  targetIdentity?: string;
  /** Block scope for the `block` action (issue #748). */
  scope?: 'show' | 'network';
}

interface ActionDef {
  needsTarget: boolean;
  run: (ctx: ActionContext) => Promise<SuccessTokenBody | OkBody>;
}

const ACTIONS: Record<string, ActionDef> = {
  invite: {
    needsTarget: true,
    run: async ({ user, id, targetIdentity }) => {
      await inviteToStage({
        spaceId: id,
        hostDid: user.did,
        targetIdentity: targetIdentity as string,
      });
      return { ok: true };
    },
  },
  accept: {
    needsTarget: false,
    run: ({ user, id }) =>
      acceptStageInvite({
        spaceId: id,
        userDid: user.did,
        displayName: user.handle,
        handle: user.handle,
        profileDisplayName: user.displayName,
        origin: defaultPublicOrigin(),
      }),
  },
  decline: {
    needsTarget: false,
    run: async ({ user, id }) => {
      await declineStageInvite({ spaceId: id, userDid: user.did });
      return { ok: true };
    },
  },
  leave: {
    needsTarget: false,
    run: ({ user, id }) =>
      leaveStage({ spaceId: id, userDid: user.did, displayName: user.handle }),
  },
  remove: {
    needsTarget: true,
    run: ({ user, id, targetIdentity }) =>
      removeFromStage({ spaceId: id, hostDid: user.did, targetIdentity: targetIdentity as string }),
  },
  kick: {
    needsTarget: true,
    run: async ({ user, id, targetIdentity }) => {
      await kickFromSpace({ spaceId: id, hostDid: user.did, targetIdentity: targetIdentity as string });
      return { ok: true };
    },
  },
  block: {
    needsTarget: true,
    run: async ({ user, id, targetIdentity, scope }) => {
      await blockFromSpace({
        spaceId: id,
        hostDid: user.did,
        targetIdentity: targetIdentity as string,
        scope,
      });
      return { ok: true };
    },
  },
  mute: {
    needsTarget: true,
    run: async ({ user, id, targetIdentity }) => {
      await muteSpeaker({ spaceId: id, hostDid: user.did, targetIdentity: targetIdentity as string, muted: true });
      return { ok: true };
    },
  },
  unmute: {
    needsTarget: true,
    run: async ({ user, id, targetIdentity }) => {
      await muteSpeaker({ spaceId: id, hostDid: user.did, targetIdentity: targetIdentity as string, muted: false });
      return { ok: true };
    },
  },
  claim: {
    needsTarget: false,
    run: ({ user, id }) => claimHost({ spaceId: id, userDid: user.did }),
  },
};

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;

  const { id } = await context.params;
  if (!id) {
    return jsonError(404, 'not_found');
  }

  const space = await resolveSpace(id);
  if (!space) {
    return jsonError(404, 'not_found');
  }
  if (!(await canAccessSpace(space, user.did))) {
    return jsonError(404, 'not_found');
  }

  const body = await readJson<StageBody>(request);
  if (body instanceof NextResponse) return body;

  const action = typeof body.action === 'string' ? body.action : '';
  const targetIdentity =
    typeof body.targetIdentity === 'string' && body.targetIdentity.length > 0
      ? body.targetIdentity
      : undefined;
  // Block scope (issue #748): only the `block` action sends one, but a
  // malformed value is a client bug wherever it appears, so reject it
  // outright rather than silently ignoring it.
  if (body.scope !== undefined && body.scope !== 'show' && body.scope !== 'network') {
    return jsonError(400, 'validation_error', "scope must be 'show' or 'network'.");
  }
  const scope = body.scope === 'show' || body.scope === 'network' ? body.scope : undefined;

  const def = Object.prototype.hasOwnProperty.call(ACTIONS, action) ? ACTIONS[action] : undefined;
  if (!def) {
    return jsonError(
      400,
      'validation_error',
      "action must be one of 'invite', 'accept', 'decline', 'leave', 'remove', 'kick', 'block', 'mute', 'unmute', or 'claim'."
    );
  }

  if (def.needsTarget && !targetIdentity) {
    return jsonError(400, 'validation_error', `targetIdentity is required for ${action}.`);
  }

  try {
    const result = await def.run({ user, id, targetIdentity, scope });
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    if (err instanceof StageError) {
      return jsonError(err.status, err.code, err.message, err.extra);
    }
    logger.error('stage.action_failed', { err, spaceId: id, action });
    return jsonError(500, 'stage_failed', 'Stage action failed.');
  }
}
