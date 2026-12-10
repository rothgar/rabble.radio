// src/lib/stage.ts
//
// Stage management: the host invites an audience member to the stage; the
// invite is pending until the target accepts or declines. `acceptStageInvite`
// marks them a speaker and grants LiveKit publish rights live, via
// RoomServiceClient.updateParticipant (the same mechanism `muteSpeaker` and
// `setAudienceSubscriptions` use), so their already-connected client needs no
// new token or reconnect; they stay muted until they unmute, the only moment
// the client asks for microphone permission. The minted token is kept for
// clients that reconnect on it instead of the live permission push.
//
// We also publish a LiveKit data message (broadcastRoomData,
// src/lib/livekit.ts) so connected clients can show a toast or refresh their
// participant list. Data messages are best-effort.

import { getLiveKitClient, generateToken, roomNameForSpace, muteParticipant, removeParticipant, broadcastRoomData, isParticipantConnected, type SpaceRole } from '@/lib/livekit';
import {
  getSpaceById,
  getSpaceBySlug,
  claimHost as claimHostSpace,
  ClaimHostError,
  toPublicHost,
} from '@/lib/spaces';
import { recordLeave, recordStageChange } from '@/lib/metrics';
import { isRestrictedAudience } from '@/lib/audience';
import {
  CoHostError,
  getCoHostRow,
  isAcceptedCoHost,
  listAcceptedCoHosts,
  mayHostAiring,
  removeCoHost,
} from '@/lib/cohosts';
import { pushHostFollowersOnAir } from '@/lib/push';
import { prisma } from '@/lib/db';
import { limitsFor, planBadgeFor } from '@/lib/plans';
import { listenLimitStatusFor, ttlSecondsFor } from '@/lib/listen-limit';
import { recordPlanLimitEvent } from '@/lib/plan-limit-events';

export interface StageParticipantSummary {
  identity: string;
  name?: string;
}

export interface PendingInvite {
  spaceId: string;
  roomName: string;
  targetIdentity: string;
  hostDid: string;
  createdAt: number;
}

export interface StageTokenResult {
  token: string;
  wsUrl: string;
  role: SpaceRole;
  roomName: string;
  identity: string;
}

// Stage state lives in D1 (StageInvite, StageSpeaker, StageBlock) because
// Workers isolates share no memory: the host's invite and the listener's
// accept can land on different isolates.

function toPendingInvite(row: {
  spaceId: string;
  roomName: string;
  targetIdentity: string;
  hostDid: string;
  createdAt: Date;
}): PendingInvite {
  return {
    spaceId: row.spaceId,
    roomName: row.roomName,
    targetIdentity: row.targetIdentity,
    hostDid: row.hostDid,
    createdAt: row.createdAt.getTime(),
  };
}

async function deleteInvite(spaceId: string, identity: string): Promise<void> {
  await prisma.stageInvite.deleteMany({ where: { spaceId, targetIdentity: identity } });
}

export async function isBlocked(spaceId: string, identity: string): Promise<boolean> {
  const row = await prisma.stageBlock.findUnique({
    where: { spaceId_identity: { spaceId, identity } },
    select: { spaceId: true },
  });
  return row !== null;
}

/**
 * Whether an identity currently holds a speaker slot in a space, per the
 * server's own roster — not the LiveKit grant a stale token may still
 * carry. Used by the join route so a speaker who reloads rejoins with a
 * speaker token instead of sitting in the audience while the roster still
 * counts them on stage.
 */
export async function isSpeaker(spaceId: string, identity: string): Promise<boolean> {
  const row = await prisma.stageSpeaker.findUnique({
    where: { spaceId_identity: { spaceId, identity } },
    select: { spaceId: true },
  });
  return row !== null;
}

/**
 * Whether a seated speaker's seat is currently host-muted (`muteSpeaker`
 * below persists it there). Read by the webhook's reconnect restore
 * (src/app/api/livekit/webhook/route.ts) so a host mute survives a reload
 * instead of being undone by the normal seated-speaker restore.
 */
export async function isSpeakerMuted(spaceId: string, identity: string): Promise<boolean> {
  const row = await prisma.stageSpeaker.findUnique({
    where: { spaceId_identity: { spaceId, identity } },
    select: { muted: true },
  });
  return row?.muted === true;
}

/**
 * Whether the identity holds a seat that is present *and* not host-muted,
 * read in a single query. The webhook's revoke guard
 * (src/app/api/livekit/webhook/route.ts) needs both facts at once: reading
 * presence and the mute flag in two separate queries would let a seat deleted
 * in between read as "present, then not muted" — i.e. an unmuted seat that no
 * longer exists — and be mistaken for a host unmute that should keep the mic.
 * A single read can only ever report a seat that is still there, so a deleted
 * seat reads as "not seated" and is revoked.
 */
export async function isSpeakerUnmuted(spaceId: string, identity: string): Promise<boolean> {
  const row = await prisma.stageSpeaker.findUnique({
    where: { spaceId_identity: { spaceId, identity } },
    select: { muted: true },
  });
  return row !== null && row.muted === false;
}

/**
 * The seat's full state in a single read: `null` when the identity holds no
 * seat, otherwise whether the seat is host-muted. Unlike isSpeakerUnmuted, a
 * deleted seat and a present-but-muted seat stay distinguishable, so the
 * webhook's post-grant re-check (src/app/api/livekit/webhook/route.ts) can
 * derive both "still seated" and "now muted" from one read: a seat deleted
 * between two separate reads would otherwise read as "present, then not
 * muted" and keep a grant that a vacated seat must not keep.
 */
export async function speakerSeatMuted(spaceId: string, identity: string): Promise<boolean | null> {
  const row = await prisma.stageSpeaker.findUnique({
    where: { spaceId_identity: { spaceId, identity } },
    select: { muted: true },
  });
  return row === null ? null : row.muted;
}

export class StageError extends Error {
  status: number;
  code: string;
  /** Extra JSON fields the route merges into the error body (e.g. `{ limit }` on `stage_full`). */
  extra?: Record<string, unknown>;
  constructor(code: string, status: number, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.name = 'StageError';
    this.code = code;
    this.status = status;
    this.extra = extra;
  }
}

/**
 * How many stage slots a show's plan cap already holds: the host (always on
 * stage, never in StageSpeaker), every active speaker, the accepted co-hosts
 * (they hold no StageSpeaker row, so without this they'd sit outside the
 * cap), and — for the invite-time check — every pending invite, since each
 * can still be accepted.
 *
 * The counts are summed (not unioned) to match the atomic inserts below,
 * which count rows the same way; a co-host who also holds a stage seat is
 * counted twice, which only ever makes the cap stricter, never looser.
 * `acceptStageInvite`'s re-check omits pending invites — by then the only
 * thing that matters is who is actually on stage — which is why the
 * `countPendingInvites` parameter exists.
 */
async function stageOccupancy(spaceId: string, countPendingInvites: boolean): Promise<number> {
  const [speakers, invites, coHosts] = await Promise.all([
    listActiveSpeakers(spaceId),
    countPendingInvites ? listPendingInvites(spaceId) : Promise.resolve([]),
    listAcceptedCoHosts(spaceId),
  ]);
  return 1 + speakers.length + invites.length + coHosts.length;
}

function stageFullError(limit: number): StageError {
  return new StageError(
    'stage_full',
    409,
    `This show's stage is full (max ${limit}).`,
    { limit }
  );
}

/**
 * Whether the stage is already over its plan cap, for the purpose of granting
 * a co-host their mic. A co-host is already counted in {@link stageOccupancy};
 * the stage is over its cap when that total exceeds the host's plan cap.
 * Returns `false` when the host's plan has no stage-size cap.
 *
 * Shared by {@link muteSpeaker} (unmuting a co-host) and the webhook's
 * `participant_joined` co-host mic grant so the cap is enforced identically
 * wherever a co-host's mic is granted.
 */
export async function coHostStageOverCap(space: {
  id: string;
  hostId: string;
}): Promise<boolean> {
  const limits = await limitsFor(space.hostId);
  if (limits.maxStageSize === null) return false;
  const occupancy = await stageOccupancy(space.id, false);
  return occupancy > limits.maxStageSize;
}

export interface InviteToStageInput {
  spaceId: string;
  hostDid: string;
  targetIdentity: string;
  /** Override for the LiveKit room service (used by tests). */
  liveKitClient?: ReturnType<typeof getLiveKitClient>;
}

export interface InviteToStageResult {
  ok: true;
}

export interface AcceptStageInviteInput {
  spaceId: string;
  userDid: string;
  displayName?: string;
  /**
   * The accepting user's own @handle and profile display name, and the
   * request origin: when all three are given, their own followers are
   * notified they're on air (src/lib/push.ts#pushHostFollowersOnAir), same
   * as when a host goes live. Omitted in tests that don't exercise that
   * best-effort path.
   */
  handle?: string;
  profileDisplayName?: string | null;
  origin?: string;
}

export interface LeaveStageInput {
  spaceId: string;
  userDid: string;
  displayName?: string;
}

export interface RemoveFromStageInput {
  spaceId: string;
  hostDid: string;
  targetIdentity: string;
}

export interface ClaimHostInput {
  spaceId: string;
  userDid: string;
}

/**
 * Resolve a space by primary key or slug, throwing StageError(404) if missing.
 */
async function resolveSpace(spaceId: string): Promise<{
  id: string;
  hostId: string;
  title: string;
  roomName: string;
  /** True while the show is on air; audience tokens may subscribe only then. */
  isLive: boolean;
  /** The show's audience ("public" or a restricted mode set). */
  audience: string;
}> {
  let space = await getSpaceById(spaceId);
  if (!space) {
    space = await getSpaceBySlug(spaceId);
  }
  if (!space) {
    throw new StageError(
      'not_found',
      404,
      `Space ${spaceId} not found.`
    );
  }
  return {
    id: space.id,
    hostId: space.hostId,
    title: space.title,
    roomName: roomNameForSpace(space.id),
    isLive: space.isLive === true,
    audience: space.audience,
  };
}

/**
 * Resolve a space and require that `hostDid` may host THIS airing of it,
 * throwing StageError('forbidden', 403, …) with `verb` worked into the
 * message (e.g. "invite speakers") if not. "May host" is the co-host-aware
 * predicate: the owner always may; an accepted co-host may only while they
 * hold a valid charge for this airing, so a co-host out of their weekly
 * allowance can no longer run the stage (invite, remove, kick, block, mute).
 */
async function requireHost(
  spaceId: string,
  hostDid: string,
  verb: string
): Promise<Awaited<ReturnType<typeof resolveSpace>>> {
  const space = await resolveSpace(spaceId);
  if (!(await mayHostAiring(space, hostDid)).allowed) {
    throw new StageError('forbidden', 403, `Only the show host can ${verb}.`);
  }
  return space;
}

/**
 * List the participants currently in the LiveKit room and return only those
 * that are audience (cannot publish). If the LiveKit call fails we degrade
 * gracefully — the invite is still recorded — but the caller is told.
 */
async function listAudienceParticipants(
  roomName: string
): Promise<StageParticipantSummary[]> {
  let client;
  try {
    client = getLiveKitClient();
  } catch {
    return [];
  }
  try {
    const participants = await client.listParticipants(roomName);
    return participants
      .filter((p) => {
        const perms = (p.permission ?? {}) as {
          canPublish?: boolean;
        };
        return perms.canPublish === false;
      })
      .map((p) => ({ identity: p.identity, name: p.name }));
  } catch {
    return [];
  }
}

/** Returns the number of rows deleted, so a caller that must not act on
 * someone with no stage seat (leaveStage) can tell apart from one that
 * doesn't care because it's already host-gated (removeFromStage,
 * kickFromSpace, blockFromSpace). */
async function unmarkSpeaker(spaceId: string, identity: string): Promise<number> {
  const { count } = await prisma.stageSpeaker.deleteMany({ where: { spaceId, identity } });
  return count;
}

/**
 * Clear every stage seat and pending invite for a space. `StageSpeaker` and
 * `StageInvite` are keyed by spaceId, not by show (`live.ts#endLiveShow`
 * calls this on every way a show ends), so without it the next show on the
 * same station starts with the previous show's seats already taken against
 * the plan cap.
 *
 * The plan cap is enforced against the `StageSpeaker` rows, not against who
 * LiveKit still lets publish, so deleting the rows alone would let a speaker
 * still connected from the ended show keep their mic live — a host could end
 * and restart a show to park more simultaneous publishers than their plan
 * allows. Delete first and revoke only the identities the delete actually
 * removed (`RETURNING`), the same delete-then-revoke order
 * `removeFromStage`/`leaveStage` use: revoking first, against a roster read
 * before the delete, left a gap where a grant landing in between was never
 * revoked and its row was deleted anyway, outliving its seat.
 */
export async function clearStageForSpace(spaceId: string): Promise<void> {
  const deleted = await prisma.$queryRaw<{ identity: string }[]>`
    DELETE FROM "StageSpeaker" WHERE "spaceId" = ${spaceId} RETURNING "identity"
  `;
  await prisma.stageInvite.deleteMany({ where: { spaceId } });
  const roomName = roomNameForSpace(spaceId);
  for (const { identity } of deleted) {
    await muteParticipant(roomName, identity, true, false);
    await broadcastRoomData(
      roomName,
      { type: 'stage_role_changed', spaceId, identity, role: 'audience' },
      [identity]
    );
  }
}

/**
 * Invite an audience member to the stage. The host must own the space. The
 * target must currently be in the room as audience (best-effort check via
 * LiveKit). Records a pending invite and notifies the target over the
 * LiveKit data channel; nothing about their publish rights changes until
 * they `acceptStageInvite` or `declineStageInvite`.
 */
export async function inviteToStage(
  input: InviteToStageInput
): Promise<InviteToStageResult> {
  if (!input.targetIdentity) {
    throw new StageError(
      'validation_error',
      400,
      'targetIdentity is required.'
    );
  }

  const space = await requireHost(input.spaceId, input.hostDid, 'invite speakers');
  if (await isBlocked(space.id, input.targetIdentity)) {
    throw new StageError('blocked', 403, 'That listener is blocked from this show.');
  }

  // Stage size cap (the host's own plan) — re-inviting someone who already
  // has a pending invite is a no-op below and never refused here, so a
  // flaky client can safely retry.
  const existingInvite = await getPendingInvite(space.id, input.targetIdentity);
  if (!existingInvite) {
    const limits = await limitsFor(space.hostId);
    if (limits.maxStageSize !== null) {
      const occupancy = await stageOccupancy(space.id, true);
      if (occupancy >= limits.maxStageSize) {
        await recordPlanLimitEvent({
          kind: 'stage_cap',
          subjectDid: space.hostId,
          plan: limits.plan,
          spaceId: space.id,
        });
        throw stageFullError(limits.maxStageSize);
      }
    }
  }

  // Best-effort validation that the target is currently in the room as
  // audience. If we cannot reach LiveKit we still proceed (single-replica
  // MVP).
  const audience = await listAudienceParticipants(space.roomName);
  if (audience.length > 0) {
    const known = audience.some((p) => p.identity === input.targetIdentity);
    if (!known) {
      throw new StageError(
        'target_not_in_room',
        404,
        'Target participant is not in the room as audience.'
      );
    }
  }

  if (existingInvite) {
    await prisma.stageInvite.update({
      where: { spaceId_targetIdentity: { spaceId: space.id, targetIdentity: input.targetIdentity } },
      data: { hostDid: input.hostDid },
    });
  } else {
    const limits = await limitsFor(space.hostId);
    if (limits.maxStageSize !== null) {
      // The count-and-write race: two concurrent invites to different new
      // targets must not both read the same under-cap count and both write.
      // D1 has no multi-statement transactions (src/lib/db.ts), but one
      // statement is still atomic, so the count and the insert happen
      // together here. 0 rows changed means either the WHERE didn't hold
      // (the earlier check raced and lost) or OR IGNORE skipped a row that
      // already exists — a concurrent invite to this same target got there
      // first, which is the no-op this invite wanted anyway, so only the
      // former is refused.
      //
      // Accepted co-hosts hold no StageSpeaker/StageInvite row but still
      // occupy a stage slot, so they are reserved out of the cap here too —
      // otherwise a capped show could seat more people than its plan allows
      // once co-hosts are on stage.
      const coHostCount = (await listAcceptedCoHosts(space.id)).length;
      // The insert is also conditioned, in the same statement, on the caller
      // still being the owner or an accepted co-host (issue #844): a co-host
      // removed mid-flight must not be able to leave an invite behind for
      // themselves, so the write is refused once their row is gone.
      const inserted = await prisma.$executeRaw`
        INSERT OR IGNORE INTO "StageInvite" ("spaceId", "targetIdentity", "hostDid", "roomName")
        SELECT ${space.id}, ${input.targetIdentity}, ${input.hostDid}, ${space.roomName}
        WHERE (
          (SELECT COUNT(*) FROM "StageSpeaker" WHERE "spaceId" = ${space.id}) +
          (SELECT COUNT(*) FROM "StageInvite" WHERE "spaceId" = ${space.id})
        ) < ${limits.maxStageSize - 1 - coHostCount}
        AND (
          ${input.hostDid} = (SELECT "hostId" FROM "Space" WHERE "id" = ${space.id})
          OR EXISTS (SELECT 1 FROM "ShowHost" WHERE "spaceId" = ${space.id} AND "did" = ${input.hostDid} AND "status" = 'accepted')
        )
      `;
      if (inserted === 0 && !(await getPendingInvite(space.id, input.targetIdentity))) {
        // No row was written and no invite pre-existed: either the caller lost
        // host rights mid-flight (e.g. was removed as a co-host) or the stage
        // is at capacity. Distinguish the two so the caller gets the right error.
        const stillHost =
          input.hostDid === space.hostId ||
          (await isAcceptedCoHost(space.id, input.hostDid));
        if (!stillHost) {
          throw new StageError(
            'forbidden',
            403,
            'You no longer have permission to invite to this stage.'
          );
        }
        await recordPlanLimitEvent({
          kind: 'stage_cap',
          subjectDid: space.hostId,
          plan: limits.plan,
          spaceId: space.id,
        });
        throw stageFullError(limits.maxStageSize);
      }
    } else {
      // No cap to enforce, but the invite is only written while the caller is
      // still the owner or an accepted co-host (issue #844): a co-host removed
      // mid-flight must not be able to leave an invite behind for themselves.
      const inserted = await prisma.$executeRaw`
        INSERT OR IGNORE INTO "StageInvite" ("spaceId", "targetIdentity", "hostDid", "roomName")
        SELECT ${space.id}, ${input.targetIdentity}, ${input.hostDid}, ${space.roomName}
        WHERE (
          ${input.hostDid} = (SELECT "hostId" FROM "Space" WHERE "id" = ${space.id})
          OR EXISTS (SELECT 1 FROM "ShowHost" WHERE "spaceId" = ${space.id} AND "did" = ${input.hostDid} AND "status" = 'accepted')
        )
      `;
      if (inserted === 0 && !(await getPendingInvite(space.id, input.targetIdentity))) {
        throw new StageError(
          'forbidden',
          403,
          'You no longer have permission to invite to this stage.'
        );
      }
    }
  }

  await broadcastRoomData(
    space.roomName,
    {
      type: 'stage_invite',
      spaceId: space.id,
      identity: input.targetIdentity,
      hostDid: input.hostDid,
    },
    [input.targetIdentity]
  );

  return { ok: true };
}

/**
 * Accept a pending stage invite. The caller must have a pending invite keyed
 * by their DID. On success they are marked a speaker and granted LiveKit
 * publish rights live (same RoomServiceClient.updateParticipant path as
 * muteSpeaker/setAudienceSubscriptions), so their already-connected client
 * needs no reconnect; the minted token is kept for a client that reconnects
 * on it instead. They stay muted — the grant only lets them publish if they
 * choose to — so the client only asks for microphone permission when they
 * unmute.
 *
 * Re-checks the stage size cap against who is actually on stage right now,
 * not the pending-invite count `inviteToStage` checked: two invited
 * listeners accepting at once can both pass a simple read-then-write check,
 * so the count and the seat grant happen in one statement
 * (`prisma.$executeRaw`) — D1 has no multi-statement transactions
 * (src/lib/db.ts), but a single statement is still atomic, so only one of
 * two truly simultaneous accepts can win the last seat. The loser gets
 * `stage_full` and stays a listener; their invite is cleared either way.
 */
export async function acceptStageInvite(
  input: AcceptStageInviteInput
): Promise<StageTokenResult> {
  const space = await resolveSpace(input.spaceId);
  const invite = await getPendingInvite(space.id, input.userDid);
  if (!invite) {
    throw new StageError(
      'no_pending_invite',
      404,
      'No pending stage invite for this user.'
    );
  }

  const limits = await limitsFor(space.hostId);
  if (limits.maxStageSize !== null) {
    // 0 rows changed means either the WHERE didn't hold (stage full) or OR
    // IGNORE skipped a row that already exists — a concurrent accept of
    // this same invite seated them first, which is the no-op this accept
    // wanted anyway, so only the former is refused.
    //
    // Accepted co-hosts hold no StageSpeaker row but still occupy a stage
    // slot, so reserve their seats out of the cap here too,
    // or a capped show could seat more people than its plan allows once
    // co-hosts are on stage.
    //
    // The seat is only written while the invite still exists, in the same
    // statement: a concurrent removeCoHost that withdraws the invite in
    // between must not be able to leave a seat behind (issue #833).
    const coHostCount = (await listAcceptedCoHosts(space.id)).length;
    const inserted = await prisma.$executeRaw`
      INSERT OR IGNORE INTO "StageSpeaker" ("spaceId", "identity")
      SELECT ${space.id}, ${input.userDid}
      WHERE (SELECT COUNT(*) FROM "StageSpeaker" WHERE "spaceId" = ${space.id}) < ${limits.maxStageSize - 1 - coHostCount}
        AND EXISTS (SELECT 1 FROM "StageInvite" WHERE "spaceId" = ${space.id} AND "targetIdentity" = ${input.userDid})
    `;
    if (inserted === 0 && !(await isSpeaker(space.id, input.userDid))) {
      // The insert was a no-op and we are not already seated: either the
      // invite was withdrawn (e.g. the co-host was removed) after we read it,
      // or the stage is at capacity.
      if (!(await getPendingInvite(space.id, input.userDid))) {
        throw new StageError(
          'no_pending_invite',
          404,
          'No pending stage invite for this user.'
        );
      }
      await deleteInvite(space.id, input.userDid);
      await recordPlanLimitEvent({
        kind: 'stage_cap',
        subjectDid: space.hostId,
        plan: limits.plan,
        spaceId: space.id,
      });
      throw stageFullError(limits.maxStageSize);
    }
  } else {
    // No cap to enforce, but the seat is still only written while the invite
    // still exists (issue #833): a concurrent removal that withdraws the
    // invite in between must not be able to leave a seat behind.
    const inserted = await prisma.$executeRaw`
      INSERT OR IGNORE INTO "StageSpeaker" ("spaceId", "identity")
      SELECT ${space.id}, ${input.userDid}
      WHERE EXISTS (SELECT 1 FROM "StageInvite" WHERE "spaceId" = ${space.id} AND "targetIdentity" = ${input.userDid})
    `;
    if (inserted === 0 && !(await isSpeaker(space.id, input.userDid))) {
      throw new StageError(
        'no_pending_invite',
        404,
        'No pending stage invite for this user.'
      );
    }
  }

  await deleteInvite(space.id, input.userDid);
  await muteParticipant(space.roomName, input.userDid, false);

  // A concurrent removeFromStage/kickFromSpace/blockFromSpace/leaveStage can
  // have deleted the seat between the insert above and this grant taking
  // effect: re-read the roster and revoke rather than let the
  // stale grant outlive the remover's own revoke. Best-effort, unlike the
  // webhook's (route.ts) fatal-on-failure revoke: a missed one here
  // self-heals on this identity's next reconnect through that same webhook.
  // The stage-change metric follows the same re-read so a seat removed in
  // this window is recorded as off-stage, not on-stage.
  if (await isSpeaker(space.id, input.userDid)) {
    await recordStageChange({ spaceId: space.id, identity: input.userDid, onStage: true });
  } else {
    await muteParticipant(space.roomName, input.userDid, true, space.isLive);
    await recordStageChange({ spaceId: space.id, identity: input.userDid, onStage: false });
  }

  // Push to this speaker's own followers, the same as when a host goes
  // live: "follow the host" should notify whenever the followed person is
  // on-air at all, not only when they're that show's Space.hostId. Gated on
  // isLive: a guest can accept an invite during the pre-show hold, before
  // the host has gone live, and followers should not be told someone is
  // on-air until the room actually is. Also gated on the show's audience:
  // a restricted show's title and link must not be pushed to
  // the speaker's followers, who were never promised entry — the same
  // fail-closed rule as the host's own on-air push in the live route.
  if (
    input.handle &&
    input.origin &&
    space.isLive &&
    !isRestrictedAudience(space.audience)
  ) {
    await pushHostFollowersOnAir(
      {
        id: space.id,
        title: space.title,
        audience: space.audience,
        host: { did: input.userDid, handle: input.handle, displayName: input.profileDisplayName },
      },
      input.origin
    );
  }

  const { token, wsUrl } = await generateToken({
    room: space.roomName,
    identity: input.userDid,
    role: 'speaker',
    name: input.displayName,
  });

  await broadcastRoomData(space.roomName, {
    type: 'stage_role_changed',
    spaceId: space.id,
    identity: input.userDid,
    role: 'speaker',
  });

  return {
    token,
    wsUrl,
    role: 'speaker',
    roomName: space.roomName,
    identity: input.userDid,
  };
}

/**
 * Decline a pending stage invite. Deletes it and tells the host so their UI
 * can stop showing the target as invited.
 */
export async function declineStageInvite(
  input: { spaceId: string; userDid: string }
): Promise<{ ok: true }> {
  const space = await resolveSpace(input.spaceId);
  const invite = await getPendingInvite(space.id, input.userDid);
  await deleteInvite(space.id, input.userDid);

  if (invite) {
    await broadcastRoomData(
      space.roomName,
      {
        type: 'stage_invite_declined',
        spaceId: space.id,
        identity: input.userDid,
      },
      [invite.hostDid]
    );
  }

  return { ok: true };
}

/**
 * Leave stage and re-join as audience. Only someone who actually held a
 * stage seat can call this: this route is reachable by any signed-in caller
 * and mints a fresh token, so it must never become a side door around the
 * join route's own gates (the weekly listen limit, blocks, invite-only
 * audiences, a full room). A capped listener is never refused here (a stage
 * guest is never checked against their allowance), but the token's TTL is
 * still capped the join route's way, or a backstop removal could be walked
 * back in on it. Revokes LiveKit publish rights live and returns an audience
 * token.
 */
export async function leaveStage(
  input: LeaveStageInput
): Promise<StageTokenResult> {
  const space = await resolveSpace(input.spaceId);
  const removed = await unmarkSpeaker(space.id, input.userDid);
  if (removed === 0) {
    throw new StageError('not_on_stage', 409, 'You are not on stage.');
  }
  await recordStageChange({ spaceId: space.id, identity: input.userDid, onStage: false });
  // canSubscribe follows the audience rule (space.isLive), not
  // muteParticipant's speaker-mute default of true: otherwise a speaker who
  // steps down during the pre-show hold would keep hearing host-only audio.
  await muteParticipant(space.roomName, input.userDid, true, space.isLive);

  // A capped listener's token must not outlive their remaining listening
  // time by more than the backstop's grace period (the same fix as the
  // join route's; this is the same hole via leaveStage).
  const listenLimit = await listenLimitStatusFor(input.userDid);
  const ttlSeconds =
    listenLimit.secondsLeft != null ? ttlSecondsFor(listenLimit.secondsLeft) : undefined;

  const { token, wsUrl } = await generateToken({
    room: space.roomName,
    identity: input.userDid,
    role: 'audience',
    name: input.displayName,
    canSubscribe: space.isLive,
    ttlSeconds,
  });

  await broadcastRoomData(space.roomName, {
    type: 'stage_role_changed',
    spaceId: space.id,
    identity: input.userDid,
    role: 'audience',
  });

  return {
    token,
    wsUrl,
    role: 'audience',
    roomName: space.roomName,
    identity: input.userDid,
  };
}

/**
 * Host removes a speaker from stage. The host must own the space. Revokes
 * LiveKit publish rights live (the room sees it immediately, with no
 * reconnect: the target's own client derives its role from the permission
 * push, not a token — see the module doc above). Mints no token: unlike
 * `leaveStage`/`acceptStageInvite`, this one would be minted in the
 * *target's* identity and handed back to the *host* — a security audit
 * caught a host using exactly that to mint repeatable audience tokens for
 * any victim DID and burn their weekly listen quota by connecting on them.
 * No client reads a token from this response (`SpacePageClient.tsx`
 * discards it), so there is nothing to keep for back-compat here.
 */
export async function removeFromStage(
  input: RemoveFromStageInput
): Promise<{ ok: true }> {
  if (!input.targetIdentity) {
    throw new StageError(
      'validation_error',
      400,
      'targetIdentity is required.'
    );
  }

  const space = await requireHost(input.spaceId, input.hostDid, 'remove speakers');
  // A co-host may not remove the owner from the stage: only the owner may
  // target the owner.
  if (input.targetIdentity === space.hostId && input.hostDid !== space.hostId) {
    throw new StageError('forbidden', 403, 'You cannot remove the show host.');
  }

  await unmarkSpeaker(space.id, input.targetIdentity);
  // Clear any pending invite just in case.
  await deleteInvite(space.id, input.targetIdentity);
  await recordStageChange({ spaceId: space.id, identity: input.targetIdentity, onStage: false });
  // canSubscribe follows the audience rule (space.isLive); see leaveStage.
  await muteParticipant(space.roomName, input.targetIdentity, true, space.isLive);

  await broadcastRoomData(
    space.roomName,
    {
      type: 'stage_removed',
      spaceId: space.id,
      identity: input.targetIdentity,
      role: 'audience',
    },
    [input.targetIdentity]
  );

  return { ok: true };
}

/**
 * Claim a hostless placeholder show: reassigns `Space.hostId`
 * to the caller, first-come-first-served (spaces.ts#claimHost is the race
 * guard). Unlike acceptStageInvite/leaveStage this mints no token: the
 * caller isn't necessarily even connected to the room yet, so the client
 * re-joins afterward through the normal join route, which now resolves
 * them as the host. The broadcast carries the full new `PublicHost` so a
 * client already in the room can redraw the host card without a refetch.
 */
export async function claimHost(input: ClaimHostInput): Promise<{ ok: true }> {
  let space;
  try {
    space = await claimHostSpace(input.spaceId, input.userDid);
  } catch (err) {
    if (err instanceof ClaimHostError) {
      throw new StageError(err.code, err.code === 'not_found' ? 404 : 409, err.message);
    }
    throw err;
  }
  await broadcastRoomData(roomNameForSpace(space.id), {
    type: 'host_changed',
    spaceId: space.id,
    identity: input.userDid,
    // The new host's own ring, so the redrawn host card
    // matches the one the show page already shows.
    host: toPublicHost(space.host, await planBadgeFor(space.host.did).catch(() => null)),
  });
  return { ok: true };
}

export interface KickFromSpaceInput {
  spaceId: string;
  hostDid: string;
  targetIdentity: string;
}

/**
 * Host kicks a participant from the space. Removes them from the active
 * speakers set and from the LiveKit room.
 */
export async function kickFromSpace(
  input: KickFromSpaceInput
): Promise<{ ok: true }> {
  if (!input.targetIdentity) {
    throw new StageError(
      'validation_error',
      400,
      'targetIdentity is required.'
    );
  }
  const space = await requireHost(input.spaceId, input.hostDid, 'kick participants');
  // A co-host may not kick the owner: only the owner may
  // target the owner.
  if (input.targetIdentity === space.hostId && input.hostDid !== space.hostId) {
    throw new StageError('forbidden', 403, 'You cannot kick the show host.');
  }
  await unmarkSpeaker(space.id, input.targetIdentity);
  await deleteInvite(space.id, input.targetIdentity);
  await removeParticipant(space.roomName, input.targetIdentity);
  await recordLeave({ spaceId: space.id, identity: input.targetIdentity });
  await broadcastRoomData(
    space.roomName,
    {
      type: 'stage_removed',
      spaceId: space.id,
      identity: input.targetIdentity,
      role: 'audience',
    },
    [input.targetIdentity]
  );
  return { ok: true };
}

/**
 * How far a block reaches:
 * - `'show'` (default): only this show — a `StageBlock` row, no Bluesky write.
 * - `'network'`: also writes an `app.bsky.graph.block` record to the host's
 *   own repo, so the listener is blocked on Bluesky / all AT apps too.
 */
export type BlockScope = 'show' | 'network';

export interface BlockFromSpaceInput {
  spaceId: string;
  hostDid: string;
  targetIdentity: string;
  /** Defaults to `'show'` when omitted (today's behaviour). */
  scope?: BlockScope;
}

/**
 * Host blocks a participant from the space. Records the DID in the
 * `StageBlock` row and kicks them from the room. With `scope: 'network'`
 * it additionally writes an `app.bsky.graph.block` record to
 * the host's own Bluesky repo, so the block holds across Bluesky and all
 * AT apps — the in-show `StageBlock` row is always written either way, so
 * the in-app block stays consistent no matter what the network write does.
 */
export async function blockFromSpace(
  input: BlockFromSpaceInput
): Promise<{ ok: true }> {
  if (!input.targetIdentity) {
    throw new StageError(
      'validation_error',
      400,
      'targetIdentity is required.'
    );
  }
  const space = await requireHost(input.spaceId, input.hostDid, 'block participants');
  // A co-host may not block the owner: a block written
  // through the owner's session would also lock the owner out of their own
  // show (the join route checks the block before the host check).
  if (input.targetIdentity === space.hostId && input.hostDid !== space.hostId) {
    throw new StageError('forbidden', 403, 'You cannot block the show host.');
  }
  // A co-host may not block another co-host: a block
  // written by a co-host would permanently lock the target out (no unblock
  // route exists) while they keep their own host rights, and the design
  // reserves removing a co-host to the owner. This covers any ShowHost row —
  // an accepted co-host, a pending invitee, or a declined one — so a co-host
  // cannot lock someone out before (or after) they accept.
  if (input.hostDid !== space.hostId && (await getCoHostRow(space.id, input.targetIdentity))) {
    throw new StageError('forbidden', 403, 'You cannot block a co-host of this show.');
  }
  // A retry of a block whose first attempt failed the revoke must reach the
  // revoke again even though the co-host row is already gone: a pre-existing
  // block row marks such a retry. Read it before the upsert below writes the
  // row for this call.
  const reblocked = await isBlocked(space.id, input.targetIdentity);
  await prisma.stageBlock.upsert({
    where: { spaceId_identity: { spaceId: space.id, identity: input.targetIdentity } },
    create: { spaceId: space.id, identity: input.targetIdentity },
    update: {},
  });
  // When the owner blocks a co-host, strip their co-host status: a blocked
  // co-host must not keep host rights, and the design
  // reserves removing a host to the owner. This covers any ShowHost row —
  // an accepted co-host, a pending invitee, or a declined one — so blocking a
  // pending invitee also strips the row and they can no longer accept their
  // way back to host rights. (A co-host caller could not have reached this
  // point for a co-host target — that is refused above.)
  //
  // A revoke that cannot be confirmed (502) must not stop the block: the
  // strip and the kick still have to happen. Finish them, then report the
  // failed revoke so a retry reaches it again. A retry is recognised by a
  // pre-existing block row: by then the co-host row is already gone, so the
  // removal is re-run anyway and its missing-row path re-runs the revoke.
  let revokeFailed = false;
  const wasCoHost = await getCoHostRow(space.id, input.targetIdentity);
  if (input.hostDid === space.hostId && (wasCoHost || reblocked)) {
    try {
      await removeCoHost(space.id, input.targetIdentity);
    } catch (err) {
      if (err instanceof CoHostError && err.code === 'livekit_unavailable') {
        revokeFailed = true;
      } else if (err instanceof CoHostError && err.code === 'not_found') {
        // The row was already gone; the revoke (if owed) ran inside
        // removeCoHost before it answered 404.
      } else {
        throw err;
      }
    }
  }
  await unmarkSpeaker(space.id, input.targetIdentity);
  await deleteInvite(space.id, input.targetIdentity);
  await removeParticipant(space.roomName, input.targetIdentity);
  await recordLeave({ spaceId: space.id, identity: input.targetIdentity });

  if (input.scope === 'network') {
    // Imported lazily so the (heavy) @atproto/api dependency only loads
    // when a host actually asks for a network-wide block.
    const { publishBlockRecord } = await import('@/lib/atproto');
    // The network block is written to the *caller's* own repo, not the
    // owner's: a co-host must not be able to make the
    // owner's account block someone through this route. The in-show block
    // above is what applies to the show itself.
    const result = await publishBlockRecord({
      did: input.hostDid,
      targetDid: input.targetIdentity,
    });
    if (!result.ok) {
      // The in-show block above already stands; say so rather than
      // pretending the network-wide half happened.
      throw new StageError(
        'network_block_failed',
        502,
        `Blocked from this show, but the network-wide block failed: ${result.error ?? 'unknown error'}.`
      );
    }
  }
  if (revokeFailed) {
    throw new StageError(
      'livekit_unavailable',
      502,
      'Blocked, but the co-host mic could not be confirmed revoked. Try again.'
    );
  }
  return { ok: true };
}

export interface MuteSpeakerInput {
  spaceId: string;
  hostDid: string;
  targetIdentity: string;
  muted: boolean;
}

/**
 * Host mutes or unmutes a speaker (including themselves — the host's own
 * mic toggle goes through this same action). Delegates to the LiveKit
 * RoomServiceClient.updateParticipant permission update, which grants
 * publish rights on an unmute — so both directions are restricted to
 * identities that hold (or, muting, held) them: the host, a current stage
 * seat (`StageSpeaker`, the same roster the stage cap counts), or an
 * accepted co-host. Without this check a host could grant any listener
 * publish rights through `unmute` with no invite, no accept and no cap.
 *
 * Co-hosts are a distinct on-stage participant type: not the owner and
 * holding no `StageSpeaker` seat. The owner may mute a co-host in place,
 * and a co-host may mute another co-host (they can already mute speakers).
 * A co-host may NOT mute the owner, and the owner's own mic is only ever
 * muted by the owner.
 */
export async function muteSpeaker(
  input: MuteSpeakerInput
): Promise<{ ok: true; muted: boolean }> {
  if (!input.targetIdentity) {
    throw new StageError(
      'validation_error',
      400,
      'targetIdentity is required.'
    );
  }
  const space = await requireHost(input.spaceId, input.hostDid, 'mute speakers');
  const isHost = input.targetIdentity === space.hostId;
  // A co-host is neither the owner nor a seated speaker, so it
  // needs its own branch: an accepted co-host may be muted by the owner or
  // by another co-host (who can already mute speakers), but never by a
  // co-host muting the owner.
  const isCoHost =
    !isHost && (await isAcceptedCoHost(space.id, input.targetIdentity));
  // A co-host can also hold a stage seat (nothing stops inviting one to the
  // stage), so the seat check is independent of co-host status: a dual-role
  // speaker's mute must still persist to their StageSpeaker row, and their
  // unmute must still clear it.
  const seated = !isHost && (await isSpeaker(space.id, input.targetIdentity));
  if (isHost) {
    // Only the owner may mute the owner's own mic; a co-host may not mute
    // the owner.
    if (input.hostDid !== space.hostId) {
      throw new StageError(
        'not_on_stage',
        409,
        'Only the host or a current stage speaker can be muted or unmuted.'
      );
    }
  } else if (!seated && !isCoHost) {
    throw new StageError(
      'not_on_stage',
      409,
      'Only the host or a current stage speaker can be muted or unmuted.'
    );
  }

  // Unmuting a co-host brings them onto the stage. Refuse it if
  // the stage is already over its plan cap — a defence-in-depth backstop on
  // top of the invite/accept cap checks, which is where the cap is normally
  // enforced. The webhook's co-host mic grant shares the same
  // check via coHostStageOverCap.
  if (!input.muted && isCoHost && !seated) {
    const limits = await limitsFor(space.hostId);
    if (limits.maxStageSize !== null && (await coHostStageOverCap(space))) {
      throw stageFullError(limits.maxStageSize);
    }
  }

  // Persist a seated speaker's mute or unmute before touching the LiveKit
  // grant, in both directions: the webhook's reconnect restore and its
  // post-grant recheck only see the change if it lands before (or during)
  // the grant or revoke, otherwise a `participant_joined` racing it reads
  // the stale flag and undoes it — restoring a mic the host just muted, or
  // revoking one the host just restored. Only a seat has a StageSpeaker row
  // for that restore to read, so the host's own mic and a
  // muted-but-never-seated listener have nothing to persist here — their
  // mute is only ever the live LiveKit grant.
  if (seated) {
    if (input.muted) {
      await prisma.stageSpeaker.update({
        where: { spaceId_identity: { spaceId: space.id, identity: input.targetIdentity } },
        data: { muted: true },
      });
    } else if (await isSpeaker(space.id, input.targetIdentity)) {
      await prisma.stageSpeaker.update({
        where: { spaceId_identity: { spaceId: space.id, identity: input.targetIdentity } },
        data: { muted: false },
      });
    }
  }

  const revoked = await muteParticipant(space.roomName, input.targetIdentity, input.muted);

  // A failed revoke must not read as a completed mute while the target is
  // still connected: the D1 flag above already reads muted,
  // but the mic itself is still live. Only skip the error when the target
  // has actually left — then the D1 flag alone is the mute, same as it is
  // for a never-connected or already-disconnected speaker, and there's
  // nothing left in the room to revoke.
  if (input.muted && !revoked) {
    const connected = await isParticipantConnected(space.roomName, input.targetIdentity);
    if (connected !== false) {
      throw new StageError(
        'livekit_unavailable',
        502,
        'The mute could not be confirmed. Try again.'
      );
    }
  }

  // A concurrent clearStageForSpace/removeFromStage/kickFromSpace/
  // blockFromSpace/leaveStage can have deleted the seat between the check
  // above and this grant taking effect: like
  // acceptStageInvite's own re-check, re-read the roster rather than trust
  // the pre-grant read, and revoke a grant whose seat is gone by the time
  // it lands.
  //
  // A co-host holds no StageSpeaker seat, but can be removed
  // (removeCoHost) just the same, so re-check their standing too and revoke
  // the unmute if they're gone by the time the grant lands.
  if (!input.muted) {
    if (seated) {
      if (!(await isSpeaker(space.id, input.targetIdentity))) {
        await muteParticipant(space.roomName, input.targetIdentity, true, space.isLive);
      }
    } else if (isCoHost && !(await isAcceptedCoHost(space.id, input.targetIdentity))) {
      await muteParticipant(space.roomName, input.targetIdentity, true, space.isLive);
    }
  }

  return { ok: true, muted: input.muted };
}

// ---------- Read helpers (used by components & tests) ----------

/**
 * Return the pending invite for an identity in a space, or null.
 */
export async function getPendingInvite(
  spaceId: string,
  identity: string
): Promise<PendingInvite | null> {
  const row = await prisma.stageInvite.findUnique({
    where: { spaceId_targetIdentity: { spaceId, targetIdentity: identity } },
  });
  return row ? toPendingInvite(row) : null;
}

/**
 * Return all currently pending invites for a space.
 */
export async function listPendingInvites(spaceId: string): Promise<PendingInvite[]> {
  const rows = await prisma.stageInvite.findMany({ where: { spaceId }, orderBy: { createdAt: 'asc' } });
  return rows.map(toPendingInvite);
}

/**
 * Return the set of identities currently considered "on stage" for a space.
 */
export async function listActiveSpeakers(spaceId: string): Promise<string[]> {
  const rows = await prisma.stageSpeaker.findMany({ where: { spaceId }, select: { identity: true } });
  return rows.map((r) => r.identity);
}

/**
 * Bulk form of `listActiveSpeakers`, one query for many spaces (listing
 * pages decorating many spaces at once).
 */
export async function listActiveSpeakersForSpaces(spaceIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (spaceIds.length === 0) return out;
  const rows = await prisma.stageSpeaker.findMany({
    where: { spaceId: { in: spaceIds } },
    select: { spaceId: true, identity: true },
  });
  for (const r of rows) {
    const list = out.get(r.spaceId) ?? [];
    list.push(r.identity);
    out.set(r.spaceId, list);
  }
  return out;
}
