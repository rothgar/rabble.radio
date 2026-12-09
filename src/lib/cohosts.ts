// src/lib/cohosts.ts
//
// Show co-hosts: a show's extra hosts, stored as ShowHost rows.
// The owner (Space.hostId) is never a row here; a row is one invited person.
//
// Lifecycle: the owner invites (status "pending"); the invitee accepts or
// declines from their /me page; the owner may remove anyone, a co-host may
// leave. A pending invite older than COHOST_INVITE_TTL_MS is treated as
// expired on read (no cron) and its row is tidied opportunistically on the
// next write for that show. Re-inviting a declined (or lapsed) person flips
// the row back to pending with a fresh clock; re-inviting an accepted
// co-host is a no-op.
//
// Anti-spam: a re-invite of an existing row never re-notifies.
// A still-pending invite is left untouched, a declined invite may only be
// re-offered once COHOST_REINVITE_COOLDOWN_MS has passed since the decline,
// and even then no push is sent. This bounds re-invites of an existing row
// only — removing a co-host and inviting them fresh is a separate path (see
// the REVIEW.md note on this file).
//
// At most MAX_SHOW_COHOSTS co-hosts per show, so at most four hosts in
// total (the owner plus three), the same four PublicSpace.onStageHosts
// already renders.

import { getTranslations } from 'next-intl/server';
import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import { sendPushToUser } from '@/lib/push';
import { DEFAULT_LOCALE, type Locale } from '@/lib/locale';
import { getUserLocales } from '@/lib/users';
import { defaultPublicOrigin } from '@/lib/spaces';
import { getOpenSession } from '@/lib/metrics';
import { claimCoHostWeeklySlot } from '@/lib/weekly-show-limit';
import {
  broadcastRoomData,
  isParticipantConnected,
  muteParticipant,
  roomNameForSpace,
} from '@/lib/livekit';

/** At most this many co-hosts per show (four hosts in total with the owner). */
export const MAX_SHOW_COHOSTS = 3;
/** A pending invite older than this is treated as expired on read. */
export const COHOST_INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
/**
 * How long a decline cools down re-invites of the same person for this show:
 * a re-invite inside this window is refused outright.
 */
export const COHOST_REINVITE_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export type CoHostStatus = 'pending' | 'accepted' | 'declined';

export interface CoHostRow {
  spaceId: string;
  did: string;
  handle: string | null;
  /** One of {@link CoHostStatus}; a plain `string` here because Prisma types
   *  the backing String column that way, and the app only ever writes the
   *  three valid values. */
  status: string;
  invitedBy: string;
  createdAt: Date;
  respondedAt: Date | null;
}

export class CoHostError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = 'CoHostError';
    this.code = code;
    this.status = status;
  }
}

const ROW_SELECT = {
  spaceId: true,
  did: true,
  handle: true,
  status: true,
  invitedBy: true,
  createdAt: true,
  respondedAt: true,
} as const;

export function isCoHostInviteExpired(
  row: Pick<CoHostRow, 'status' | 'createdAt'>,
  now: Date = new Date()
): boolean {
  return (
    row.status === 'pending' &&
    now.getTime() - row.createdAt.getTime() > COHOST_INVITE_TTL_MS
  );
}

export async function getCoHostRow(spaceId: string, did: string): Promise<CoHostRow | null> {
  return prisma.showHost.findUnique({
    where: { spaceId_did: { spaceId, did } },
    select: ROW_SELECT,
  });
}

/** Whether `did` is an accepted co-host of the show (never the owner). */
export async function isAcceptedCoHost(spaceId: string, did: string): Promise<boolean> {
  const row = await prisma.showHost.findUnique({
    where: { spaceId_did: { spaceId, did } },
    select: { status: true },
  });
  return row?.status === 'accepted';
}

/** The one predicate every host-gated route checks: the owner or an
 *  accepted co-host. */
export async function isShowHost(
  space: { id: string; hostId: string },
  did: string
): Promise<boolean> {
  if (did === space.hostId) return true;
  return isAcceptedCoHost(space.id, did);
}

/**
 * The outcome of {@link mayHostAiring}.
 */
export interface MayHostResult {
  /** Whether the caller may host this airing. */
  allowed: boolean;
  /**
   * The `ShowAiring` row this call charged the co-host for, when it charged
   * one (an accepted co-host with an open session to charge against).
   * `undefined` for the owner, for a co-host with no open session to charge
   * against, and on any refusal. A caller that later refuses the host for
   * any reason (eligibility, audience, a failed start, …) must release this
   * with {@link releaseCoHostWeeklySlot} so the co-host is not charged for a
   * show that never aired — but ONLY when `fresh` is true (see
   * below); a re-joined charge belongs to the request that created it.
   */
  slotId?: string;
  /**
   * True only when THIS call inserted the `ShowAiring` row (a fresh charge).
   * A caller may release `slotId` only when this is true: on an idempotent
   * re-join the row pre-existed, charged by an earlier request, and releasing
   * it here would refund a charge that must stand.
   */
  fresh?: boolean;
}

/**
 * Whether `did` may host THIS airing of the show. This is the single
 * server-side decision the join route,
 * `requireHost` (src/lib/stage.ts) and the live route all share, so a
 * co-host's standing is decided in exactly one place instead of being
 * re-derived — and inconsistently — at each gate.
 *
 * The owner may always host. An accepted co-host may host this airing only
 * while they hold a valid charge for it: the claim is taken here,
 * idempotently, so a co-host who is out of their weekly allowance is
 * refused the moment the airing they want to host exists. While no airing is
 * open yet (the pre-show hold) there is nothing to charge against, so an
 * accepted co-host is admitted and the charge is taken at go-live instead —
 * which is also where a co-host whose claim fails is demoted (the live
 * route). A co-host who is out of allowance is refused, not merely logged.
 *
 * When this call charges a co-host it also reports the `ShowAiring` row it
 * wrote (`slotId`) so a caller that later refuses the host can
 * release that exact charge instead of leaving the co-host billed for a show
 * that never aired.
 */
export async function mayHostAiring(
  space: { id: string; hostId: string },
  did: string
): Promise<MayHostResult> {
  if (did === space.hostId) return { allowed: true };
  if (!(await isAcceptedCoHost(space.id, did))) return { allowed: false };
  const session = await getOpenSession(space.id);
  if (!session) return { allowed: true };
  try {
    const claim = await claimCoHostWeeklySlot(did, space.id, session.startedAt);
    return { allowed: claim.charged, slotId: claim.slotId, fresh: claim.fresh };
  } catch {
    // A claim that errors must not grant host rights: fail closed. The
    // co-host is treated as out of allowance rather than being granted a
    // free host token on a transient write failure.
    return { allowed: false };
  }
}

export async function listCoHosts(spaceId: string): Promise<CoHostRow[]> {
  return prisma.showHost.findMany({
    where: { spaceId },
    orderBy: { createdAt: 'asc' },
    select: ROW_SELECT,
  });
}

export async function listAcceptedCoHosts(spaceId: string): Promise<CoHostRow[]> {
  return prisma.showHost.findMany({
    where: { spaceId, status: 'accepted' },
    orderBy: { createdAt: 'asc' },
    select: ROW_SELECT,
  });
}

/** A co-host as exposed to clients. */
export interface CoHostView {
  did: string;
  handle: string;
  displayName: null;
  avatarUrl: null;
  planBadge: null;
}

/**
 * Attach the accepted co-hosts to a public space view. This is
 * the field the mobile apps read to recognise a co-host as a host off air —
 * their "is this my show" check mirrors isShowHost (owner OR an accepted
 * ShowHost row). Every route that hands a space back to the apps must attach
 * it, so a co-host's host controls survive a PATCH or a live start/end
 * instead of being wiped when the app replaces its whole show model. A lookup
 * failure leaves the list empty rather than failing the request.
 */
export async function withCoHosts<T extends object>(
  space: T,
  spaceId: string
): Promise<T & { coHosts: CoHostView[] }> {
  const coHosts = await listAcceptedCoHosts(spaceId)
    .then(
      (rows) =>
        rows.map(
          (row): CoHostView => ({
            did: row.did,
            handle: row.handle ?? '',
            displayName: null,
            avatarUrl: null,
            planBadge: null,
          })
        )
    )
    .catch(() => [] as CoHostView[]);
  return { ...space, coHosts };
}

/** Co-host rows for many spaces at once, keyed by space id. */
export async function listCoHostsForSpaces(
  spaceIds: string[]
): Promise<Map<string, CoHostRow[]>> {
  const map = new Map<string, CoHostRow[]>();
  if (spaceIds.length === 0) return map;
  const rows = await prisma.showHost.findMany({
    where: { spaceId: { in: spaceIds } },
    orderBy: { createdAt: 'asc' },
    select: ROW_SELECT,
  });
  for (const row of rows) {
    const list = map.get(row.spaceId) ?? [];
    list.push(row);
    map.set(row.spaceId, list);
  }
  return map;
}

/**
 * Invite (or re-invite) a co-host. A new invitee is added within the
 * MAX_SHOW_COHOSTS cap and gets a best-effort push notification; an accepted
 * co-host is returned as-is.
 *
 * Re-invites never re-notify: a still-pending invite is left
 * untouched, a lapsed one is revived with a fresh clock, and a declined one
 * may only be re-offered once COHOST_REINVITE_COOLDOWN_MS has passed since
 * the decline — and even then no push is sent. This bounds re-invites of an
 * existing row; a fresh invite after a removal is a separate path (see the
 * REVIEW.md note on this file).
 */
export async function inviteCoHost(opts: {
  spaceId: string;
  did: string;
  handle?: string | null;
  invitedBy: string;
  now?: Date;
}): Promise<CoHostRow> {
  const { spaceId, did, invitedBy } = opts;
  const now = opts.now ?? new Date();
  if (did === invitedBy) {
    throw new CoHostError('self_invite', 400, 'You cannot invite yourself.');
  }
  const handle = opts.handle?.trim() ? opts.handle.trim() : null;

  const existing = await prisma.showHost.findUnique({
    where: { spaceId_did: { spaceId, did } },
  });
  if (existing?.status === 'accepted') return existing;

  let notify = false;
  if (!existing) {
    const active = await prisma.showHost.count({
      where: { spaceId, status: { in: ['pending', 'accepted'] } },
    });
    if (active >= MAX_SHOW_COHOSTS) {
      throw new CoHostError(
        'cohost_limit',
        409,
        `This show already has the maximum of ${MAX_SHOW_COHOSTS} co-hosts.`
      );
    }
    await prisma.showHost.create({
      data: { spaceId, did, handle, status: 'pending', invitedBy, createdAt: now },
    });
    notify = true;
  } else if (existing.status === 'pending') {
    // A live pending invite is left untouched; a lapsed one is revived with
    // a fresh clock. Neither re-notifies.
    if (isCoHostInviteExpired(existing, now)) {
      await prisma.showHost.update({
        where: { spaceId_did: { spaceId, did } },
        data: { status: 'pending', handle, invitedBy, createdAt: now, respondedAt: null },
      });
    }
  } else {
    // Declined: the decline cools down re-invites. respondedAt
    // holds the decline time; fall back to createdAt for older rows.
    const declinedAt = existing.respondedAt ?? existing.createdAt;
    if (now.getTime() - declinedAt.getTime() < COHOST_REINVITE_COOLDOWN_MS) {
      throw new CoHostError(
        'reinvite_cooldown',
        429,
        'This person recently declined an invitation; you can invite them again later.'
      );
    }
    // Past the cooldown the invite may be re-offered, but a decliner is
    // never re-notified.
    await prisma.showHost.update({
      where: { spaceId_did: { spaceId, did } },
      data: { status: 'pending', handle, invitedBy, createdAt: now, respondedAt: null },
    });
  }

  // Clear any in-show block written before this invite: a
  // blocked-then-invited co-host must not be locked out of the very show they
  // now co-host while holding host rights. Inviting is an act of trust that
  // supersedes a prior block, so the owner re-inviting someone un-blocks them.
  await prisma.stageBlock.deleteMany({ where: { spaceId, identity: did } });

  await tidyExpiredCoHostInvites(spaceId, now);
  if (notify) await notifyCoHostInvited(spaceId, did);
  return (await prisma.showHost.findUnique({
    where: { spaceId_did: { spaceId, did } },
    select: ROW_SELECT,
  }))!;
}

/**
 * Accept or decline a pending invite. Throws when there is no pending,
 * unexpired invite to answer.
 */
export async function respondToCoHostInvite(
  spaceId: string,
  did: string,
  response: 'accepted' | 'declined',
  now: Date = new Date()
): Promise<CoHostRow> {
  const row = await prisma.showHost.findUnique({
    where: { spaceId_did: { spaceId, did } },
  });
  if (!row) {
    throw new CoHostError('not_found', 404, 'No co-host invitation found.');
  }
  if (row.status !== 'pending') {
    throw new CoHostError('not_pending', 409, 'This invitation was already answered.');
  }
  if (isCoHostInviteExpired(row, now)) {
    throw new CoHostError('invite_expired', 410, 'This invitation has expired.');
  }
  return prisma.showHost.update({
    where: { spaceId_did: { spaceId, did } },
    data: { status: response, respondedAt: now },
    select: ROW_SELECT,
  });
}

/**
 * Revoke a co-host's LiveKit publish grant. If the revoke does not land while
 * the co-host is still connected this throws 502 (like muteSpeaker in
 * src/lib/stage.ts) so a retry reaches the revoke again; a failed revoke after
 * the co-host has already left is logged and ignored. Also signals the
 * co-host's own client to drop its host UI with a `cohost_removed`
 * data-channel signal.
 */
async function revokeCoHostMic(spaceId: string, did: string): Promise<void> {
  const space = await prisma.space.findUnique({ where: { id: spaceId } });
  if (!space) return;
  // The room name isn't a stored column: honour a precomputed value if the
  // space carries one, otherwise derive it deterministically from the id.
  const roomName = (space as { roomName?: string }).roomName ?? roomNameForSpace(spaceId);
  // Same revoke shape as removeFromStage (src/lib/stage.ts): mute, and let the
  // subscribe grant follow the audience rule (space.isLive).
  const revoked = await muteParticipant(roomName, did, true, space.isLive);
  if (!revoked) {
    // A failed revoke only matters while the co-host is still connected: if
    // they have already left there is nothing left to revoke. `null` (LiveKit
    // unreachable) counts as still connected — fail closed.
    const connected = await isParticipantConnected(roomName, did);
    if (connected !== false) {
      logger.warn('cohosts.revoke_failed', { spaceId, did, roomName });
      throw new CoHostError(
        'livekit_unavailable',
        502,
        'The removal could not be confirmed. Try again.'
      );
    }
  }
  // Tell the removed co-host's own client to drop its host UI: without this it
  // keeps rendering host controls and a live mic until it
  // happens to refetch or reconnect. Best-effort like the revoke above — the
  // row is already gone, so a delivery failure only delays the client catching
  // up on its next refetch/reconnect.
  await broadcastRoomData(
    roomName,
    { type: 'cohost_removed', spaceId, identity: did },
    [did]
  );
}

/**
 * Shared removal logic for {@link removeCoHost} and {@link leaveCoHost}.
 *
 * @param ownerInitiated When `true` (the owner removed the co-host) any
 *   pending stage invite to them is withdrawn, and — if they were an
 *   *accepted* co-host — their stage seat is deleted and their mic revoked
 *   unconditionally: an accepted co-host can seat themselves via
 *   `inviteToStage` + `acceptStageInvite`, so a `StageSpeaker` row is no
 *   reason to keep the grant. A pending or declined co-host cannot have seated
 *   themselves (only the owner or an accepted co-host may call
 *   `inviteToStage`), so any seat they hold was owner-granted and is kept.
 *   When `false` (a co-host leaving of their own accord) the same rule holds
 *   for an *accepted* co-host: they may have seated themselves, so their seat
 *   is taken back and the mic revoked rather than assumed to be owner-granted.
 *   A pending or declined co-host leaving of their own accord could not have
 *   seated themselves, so an owner-granted seat is kept.
 */
async function removeCoHostInternal(
  spaceId: string,
  did: string,
  ownerInitiated: boolean
): Promise<void> {
  // Read the status before deleting the row: only an *accepted* co-host could
  // have seated themselves, so only for them is a lingering seat a security
  // concern. A pending/declined co-host's seat, if any, was owner-granted and
  // must survive the removal of their invite row.
  const row = await prisma.showHost.findUnique({
    where: { spaceId_did: { spaceId, did } },
    select: { status: true },
  });
  const wasAccepted = row?.status === 'accepted';

  const res = await prisma.showHost.deleteMany({ where: { spaceId, did } });
  if (res.count === 0) {
    // The row may already be gone (a retry after a failed revoke that
    // answered 502): still run the revoke so the retry can confirm it,
    // unless a stage seat owns the grant.
    const seat = await prisma.stageSpeaker.findUnique({
      where: { spaceId_identity: { spaceId, identity: did } },
      select: { spaceId: true },
    });
    if (!seat) await revokeCoHostMic(spaceId, did);
    throw new CoHostError('not_found', 404, 'No such co-host.');
  }

  if (ownerInitiated) {
    // Withdraw any outstanding stage invite so the removed co-host cannot
    // re-acquire a seat by accepting it.
    await prisma.stageInvite.deleteMany({ where: { spaceId, targetIdentity: did } });

    if (wasAccepted) {
      // An accepted co-host may have seated themselves, so take the seat and
      // revoke the mic unconditionally. Deleting the seat row also stops the
      // LiveKit webhook from restoring the mic on reconnect.
      await prisma.stageSpeaker.deleteMany({ where: { spaceId, identity: did } });
      await revokeCoHostMic(spaceId, did);
      return;
    }
  } else if (wasAccepted) {
    // A co-host leaving of their own accord may have seated themselves
    // (inviteToStage + acceptStageInvite with their own DID), so a seat here
    // is not necessarily owner-granted: take it back and revoke the mic
    // rather than assume the owner granted it. Deleting the seat row also
    // stops the LiveKit webhook from restoring the mic on reconnect.
    // Withdraw any pending stage invite too, so a self-leaver cannot re-seat
    // by accepting a stale invite (mirrors the owner-initiated removal).
    await prisma.stageInvite.deleteMany({ where: { spaceId, targetIdentity: did } });
    await prisma.stageSpeaker.deleteMany({ where: { spaceId, identity: did } });
    await revokeCoHostMic(spaceId, did);
    return;
  }

  // A self-initiated leave by a co-host who could not have seated themselves
  // (pending/declined), or an owner-initiated removal of a pending/declined
  // co-host: keep a seat the owner gave them, and revoke only when the
  // co-host row was their only standing.
  const seat = await prisma.stageSpeaker.findUnique({
    where: { spaceId_identity: { spaceId, identity: did } },
    select: { spaceId: true },
  });
  if (seat) return;
  await revokeCoHostMic(spaceId, did);
}

/**
 * The owner removes any co-host (pending, accepted or declined).
 *
 * The removal takes an accepted co-host's mic no matter how they got a stage
 * seat: a co-host can seat themselves via `inviteToStage` +
 * `acceptStageInvite`, so a `StageSpeaker` seat is no reason to keep the
 * grant. The seat row is deleted (so the webhook cannot restore the mic on the
 * co-host's next reconnect) and the LiveKit grant is revoked unconditionally.
 * Any pending stage invite to the co-host is withdrawn too, so they cannot
 * simply re-accept their way back on stage.
 */
export async function removeCoHost(spaceId: string, did: string): Promise<void> {
  await removeCoHostInternal(spaceId, did, true);
}

/**
 * A co-host leaves the show themselves. An *accepted* co-host may have seated
 * themselves, so their stage seat is taken back and their mic revoked (the
 * owner can re-invite them to the stage if they should stay on it). A
 * pending/declined co-host could not have seated themselves, so an
 * owner-granted seat is kept and the mic is only revoked when the co-host row
 * was their only standing.
 */
export async function leaveCoHost(spaceId: string, did: string): Promise<void> {
  await removeCoHostInternal(spaceId, did, false);
}

/**
 * Delete pending invites that have outlived their 14-day window. Called
 * opportunistically on every write for a show (no cron).
 */
export async function tidyExpiredCoHostInvites(
  spaceId: string,
  now: Date = new Date()
): Promise<number> {
  const cutoff = new Date(now.getTime() - COHOST_INVITE_TTL_MS);
  const res = await prisma.showHost.deleteMany({
    where: { spaceId, status: 'pending', createdAt: { lt: cutoff } },
  });
  return res.count;
}

export interface CoHostInviteInfo {
  spaceId: string;
  spaceTitle: string;
  hostDid: string;
  hostHandle: string;
  invitedAt: Date;
}

/**
 * The viewer's own pending, unexpired co-host invitations, with the show
 * title and host for the /me invite cards.
 */
export async function getPendingCoHostInvites(
  did: string,
  now: Date = new Date()
): Promise<CoHostInviteInfo[]> {
  const rows = await prisma.showHost.findMany({
    where: { did, status: 'pending' },
    include: {
      space: {
        select: {
          id: true,
          title: true,
          hostId: true,
          host: { select: { handle: true } },
        },
      },
    },
  });
  return rows
    .filter((r) => !isCoHostInviteExpired(r, now))
    .map((r) => ({
      spaceId: r.spaceId,
      spaceTitle: r.space.title,
      hostDid: r.space.hostId,
      hostHandle: r.space.host.handle,
      invitedAt: r.createdAt,
    }));
}

/**
 * Best-effort push to the invitee: they also see the invite on
 * their /me page, so a failed push never loses the invitation.
 */
async function notifyCoHostInvited(spaceId: string, did: string): Promise<void> {
  try {
    const [space, locale] = await Promise.all([
      prisma.space.findUnique({ where: { id: spaceId }, select: { title: true } }),
      getUserLocales([did])
        .then((m) => m.get(did) ?? DEFAULT_LOCALE)
        .catch(() => DEFAULT_LOCALE as Locale),
    ]);
    const t = await getTranslations({ locale: locale, namespace: 'Push' });
    await sendPushToUser(did, {
      title: t('coHostInviteTitle'),
      body: t('coHostInviteBody', { title: space?.title ?? 'a show' }),
      url: `${defaultPublicOrigin()}/me`,
      tag: `cohost-invite-${spaceId}`,
    });
  } catch (err) {
    logger.warn('cohosts.push_failed', { err, spaceId, did });
  }
}
