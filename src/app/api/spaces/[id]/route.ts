// src/app/api/spaces/[id]/route.ts
//
// GET /api/spaces/[id] -> return a single space by its primary key. 404 if
// not found. Lookup also supports the slug for convenience.
//
// PATCH /api/spaces/[id] -> host-only edit of title, description and tags.
// Hosts use it from inside the room after an instant "Start a show". If the
// show is on air the Bluesky live status is republished with the new title,
// and everyone in the room gets a `space_updated` data message.
//
// DELETE /api/spaces/[id] -> host-only destructive delete. If the show is
// live, or an active recording is still pointing at a running egress (a
// retry after a partial teardown, issue #709), ends it the way the "end"
// action does (endLiveShow: stop the egress, turn audience subscriptions
// off) before anything else, so no egress is left running against a room
// whose row is about to disappear. Then removes the space row
// (Recording.space cascades its recording rows), then best-effort deletes
// those recordings' S3 objects — after the row delete, so a failed row
// delete never leaves an object gone out from under a recording that's
// still listed as available.

import { NextResponse, type NextRequest } from 'next/server';
import {
  defaultPublicOrigin,
  originFromRequest,
  resolveSpaceForUser,
  setCalendarEvent,
  showSavesToPds,
  SPACE_STATUS,
  toPublicSpace,
  updateSpace,
} from '@/lib/spaces';
import { endLiveShow } from '@/lib/live';
import { getCurrentUser } from '@/lib/session';
import { jsonError, readJson, requireUser } from '@/lib/api';
import { decoratePublicSpaces, withPlanBadges } from '@/lib/space-extras';
import {
  CALENDAR_EVENT_STATUS,
  publishCalendarEvent,
  publishLiveStatus,
  updateCalendarEventStatus,
} from '@/lib/atproto';
import { broadcastRoomData, getLiveKitClient, roomNameForSpace } from '@/lib/livekit';
import { isAnonymousIdentity } from '@/lib/anonymous';
import { kickFromSpace } from '@/lib/stage';
import { resolveGatedSpace } from '@/lib/space-access';
import { normalizeTags } from '@/lib/tags';
import { isValidMood } from '@/lib/music';
import {
  deleteRecordingObjects,
  findActiveRecordingForSpace,
  listRecordingObjectsForSpace,
} from '@/lib/recording';
import { deleteShowRecord, publishShowRecord } from '@/lib/show-records';
import {
  retractShowTopicLabels,
  collectShowRetractions,
  applyShowRetractions,
  deleteShowRecordingsAndCollectRetractions,
  mergeShowRetractions,
  type ShowRetractions,
} from '@/lib/show-labels';
import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import { check, ValidationError, validationErrorResponse } from '@/lib/validation';
import {
  audienceHasMode,
  canJoinRestrictedSpace,
  isRestrictedAudience,
  isValidAudience,
  isValidDidString,
  listShowInvites,
  MAX_SHOW_INVITES,
  normalizeAudience,
  setShowInvites,
  SPACE_AUDIENCE,
} from '@/lib/audience';
import { canUsePaidFeatures, PAID_FEATURE_MESSAGES, PLAN_REQUIRED } from '@/lib/paid-features';
import { limitsFor, PLAN_DISPLAY_NAMES } from '@/lib/plans';
import { isShowHost, withCoHosts } from '@/lib/cohosts';
import { getLiveSession } from '@/lib/metrics';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id } = await context.params;
  if (!id) {
    return jsonError(404, 'not_found');
  }

  let viewer: { did: string; handle: string } | null = null;
  try {
    viewer = (await getCurrentUser()) ?? null;
  } catch {
    viewer = null;
  }
  // A restricted show stays unreadable to anyone who isn't its host and
  // doesn't clear the audience gate, and a listener the host blocked is
  // refused even on a public show (issue #687, #722). The gate is applied at
  // a cost that does not reveal whether the show exists (issue #790).
  const { space, allowed } = await resolveGatedSpace(id, viewer?.did ?? null);
  if (!space || !allowed) {
    return jsonError(404, 'not_found');
  }
  const origin = originFromRequest(request);
  const isHost = viewer?.did === space.hostId;
  const inviteDids =
    isHost && audienceHasMode(space.audience, SPACE_AUDIENCE.INVITED)
      ? await listShowInvites(space.id)
      : undefined;
  const [decorated] = await decoratePublicSpaces(
    [toPublicSpace(space, origin, { inviteDids })],
    viewer?.did ?? null,
    // The show view is the one consumer of the full recording list
    // (issue #965); list endpoints keep their payloads lean.
    { withRecordings: true }
  );
  // Attach the accepted co-hosts (issue #682/#754): the field the mobile apps
  // read to recognise a co-host as a host off air (their "is this my show"
  // check mirrors isShowHost: owner OR an accepted ShowHost row). Public info,
  // safe for any viewer who can see the show; a lookup failure just leaves the
  // list empty.
  const spaceView = await withCoHosts(decorated, space.id);
  // The studio's "Who can join" card locks its restricted options without
  // a paid plan; only the host ever sees that card, so only they get this.
  // hostCanRecord (issue #481) drives the "this show wasn't recorded,
  // upgrade to record future shows" hint where the replay would be —
  // host-only for the same reason.
  if (isHost && viewer) {
    const [hostPaidFeatures, hostCanRecord] = await Promise.all([
      canUsePaidFeatures(viewer).catch(() => false),
      limitsFor(viewer.did).then((l) => l.canRecord).catch(() => true),
    ]);
    // Display names, not plan ids: the names are the owner's to rename
    // (src/lib/plans.ts#PLAN_DISPLAY_NAMES), so the hint they drive never
    // hard-codes "Plus"/"Pro" itself.
    const hostUpgradePlanNames = { plus: PLAN_DISPLAY_NAMES.plus, pro: PLAN_DISPLAY_NAMES.pro };
    return NextResponse.json(
      { space: { ...spaceView, hostPaidFeatures, hostCanRecord, hostUpgradePlanNames } },
      { status: 200 }
    );
  }
  return NextResponse.json({ space: spaceView }, { status: 200 });
}

/**
 * Evict anyone currently in the room who fails the audience gate a host's
 * PATCH just put in place (issue #331) — the join route's gate only stops
 * a *future* join, so a listener already admitted (while the show was
 * public, or under a looser mode) would otherwise keep full room access
 * indefinitely, same gap `blockFromSpace`/`kickFromSpace` (src/lib/stage.ts)
 * close for a host-blocked listener. Anonymous identities never clear a
 * restricted gate, so they're always evicted. Best-effort: a LiveKit
 * hiccup here must not fail the PATCH itself.
 */
async function evictNowUnauthorized(
  space: { id: string; hostId: string; audience: string },
  hostDid: string
): Promise<void> {
  let client;
  try {
    client = getLiveKitClient();
  } catch {
    return;
  }
  let participants;
  try {
    participants = await client.listParticipants(roomNameForSpace(space.id));
  } catch {
    return;
  }
  for (const p of participants) {
    if (p.identity === hostDid) continue;
    const allowed =
      !isAnonymousIdentity(p.identity) && (await canJoinRestrictedSpace(space, p.identity));
    if (!allowed) {
      await kickFromSpace({ spaceId: space.id, hostDid, targetIdentity: p.identity }).catch(
        () => undefined
      );
    }
  }
}

interface PatchBody {
  title?: unknown;
  description?: unknown;
  tags?: unknown;
  /** Pre-show music mood id, or null for silence. */
  musicMood?: unknown;
  /** Host only: move music on/off the stage without changing the mood. */
  musicOnStage?: unknown;
  /** Turn this show's own podcast feed on or off. */
  podcastFeedEnabled?: unknown;
  /** Host's override for the feed's <title>; null clears it (issue #857). */
  podcastTitle?: unknown;
  /** Host's override for the feed's <description>; null clears it. */
  podcastDescription?: unknown;
  /** Who may join (issue #331, multi-select issue #675): "public" or a
   *  comma-joined, OR'd set of "followers", "following" and "invited". */
  audience?: unknown;
  /** Only while "invited" is among the audience modes: the DIDs the host
   *  named. Replaces the set. */
  inviteDids?: unknown;
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;
  const { id } = await context.params;
  if (!id) {
    return jsonError(404, 'not_found');
  }

  const body = await readJson<PatchBody>(request);
  if (body instanceof NextResponse) return body;

  const patch: {
    title?: string;
    description?: string | null;
    tags?: string[];
    musicMood?: string | null;
    musicOnStage?: boolean;
    podcastFeedEnabled?: boolean;
    podcastTitle?: string | null;
    podcastDescription?: string | null;
    audience?: string;
  } = {};
  let inviteDids: Array<{ did: string; handle: string | null }> | undefined;
  try {
    if (body.title !== undefined) {
      check(typeof body.title === 'string' && body.title.trim().length > 0, 'Title is required.');
      check(body.title.trim().length <= 200, 'Title must be 200 characters or fewer.');
      patch.title = body.title.trim();
    }
    if (body.description !== undefined) {
      check(body.description === null || typeof body.description === 'string', 'Description must be a string.');
      check(
        !(typeof body.description === 'string' && body.description.trim().length > 2000),
        'Description must be 2000 characters or fewer.'
      );
      patch.description = body.description;
    }
    if (body.tags !== undefined) {
      check(Array.isArray(body.tags), 'Tags must be an array.');
      const tags = normalizeTags(body.tags);
      check(!(body.tags.length > 0 && tags.length === 0), 'Tags must be valid YouTube categories.');
      patch.tags = tags;
    }
    if (body.musicMood !== undefined) {
      check(isValidMood(body.musicMood), 'Unknown music mood.');
      patch.musicMood = body.musicMood;
    }
    if (body.musicOnStage !== undefined) {
      check(typeof body.musicOnStage === 'boolean', 'musicOnStage must be a boolean.');
      patch.musicOnStage = body.musicOnStage;
    }
    if (body.podcastFeedEnabled !== undefined) {
      check(typeof body.podcastFeedEnabled === 'boolean', 'podcastFeedEnabled must be a boolean.');
      patch.podcastFeedEnabled = body.podcastFeedEnabled;
    }
    if (body.podcastTitle !== undefined) {
      check(
        body.podcastTitle === null || typeof body.podcastTitle === 'string',
        'podcastTitle must be a string or null.'
      );
      check(
        !(typeof body.podcastTitle === 'string' && body.podcastTitle.trim().length > 200),
        'podcastTitle must be 200 characters or fewer.'
      );
      patch.podcastTitle = body.podcastTitle as string | null;
    }
    if (body.podcastDescription !== undefined) {
      check(
        body.podcastDescription === null || typeof body.podcastDescription === 'string',
        'podcastDescription must be a string or null.'
      );
      check(
        !(
          typeof body.podcastDescription === 'string' &&
          body.podcastDescription.trim().length > 2000
        ),
        'podcastDescription must be 2000 characters or fewer.'
      );
      patch.podcastDescription = body.podcastDescription as string | null;
    }
    if (body.audience !== undefined) {
      check(
        isValidAudience(body.audience),
        'audience must be "public" or a comma-joined set of "followers", "following", "invited".'
      );
      patch.audience = normalizeAudience(body.audience);
    }
    if (body.inviteDids !== undefined) {
      check(Array.isArray(body.inviteDids), 'inviteDids must be an array.');
      check(
        body.inviteDids.length <= MAX_SHOW_INVITES,
        `inviteDids must be ${MAX_SHOW_INVITES} or fewer.`
      );
      inviteDids = body.inviteDids.map((raw) => {
        check(raw !== null && typeof raw === 'object', 'Each invite needs a DID.');
        const entry = raw as { did?: unknown; handle?: unknown };
        check(isValidDidString(entry.did), 'Each invite needs a valid DID.');
        const handle =
          typeof entry.handle === 'string' && entry.handle.trim().length > 0
            ? entry.handle.trim().slice(0, 256)
            : null;
        return { did: entry.did as string, handle };
      });
    }
    check(Object.keys(patch).length > 0 || inviteDids !== undefined, 'Nothing to update.');
  } catch (err) {
    if (err instanceof ValidationError) return validationErrorResponse(err);
    throw err;
  }

  const resolved = await resolveSpaceForUser(id, user.did);
  if (!resolved) {
    return jsonError(404, 'not_found');
  }
  // A co-host may edit the show's title, topics and pre-show music (issue
  // #682); the owner-only fields (audience, invite allowlist, podcast feed,
  // description) stay with the owner.
  const isOwner = resolved.isHost;
  const isShowHostUser = isOwner || (await isShowHost(resolved.space, user.did));
  if (!isShowHostUser) {
    // 404, not 403: a caller who is not a host of this show must not be able
    // to confirm the show exists (issue #778) — the same rule as GET above.
    return jsonError(404, 'not_found');
  }
  if (
    !isOwner &&
    (patch.description !== undefined ||
      patch.podcastTitle !== undefined ||
      patch.podcastDescription !== undefined ||
      patch.audience !== undefined ||
      patch.podcastFeedEnabled !== undefined ||
      inviteDids !== undefined)
  ) {
    return jsonError(403, 'forbidden', 'Only the show owner can change that setting.');
  }
  // Customising the feed's title/description is a paid feature (issue #857),
  // gated on the same plan limit as publishing episodes to the feed. A lapsed
  // Pro host keeps what they already set; only *editing* is refused.
  if (patch.podcastTitle !== undefined || patch.podcastDescription !== undefined) {
    const canCustomize = await limitsFor(user.did)
      .then((l) => l.hasPodcastFeed)
      .catch(() => false);
    if (!canCustomize) {
      return jsonError(403, PLAN_REQUIRED, PAID_FEATURE_MESSAGES.podcastPublish);
    }
  }
  if (
    patch.audience !== undefined &&
    isRestrictedAudience(patch.audience) &&
    resolved.space.status === SPACE_STATUS.SCHEDULED
  ) {
    return jsonError(400, 'validation_error', 'A scheduled show cannot be made restricted.');
  }
  // Restricting who can join needs a paid plan (src/lib/paid-features.ts);
  // opening a show back up to everyone never does. The same gate covers an
  // inviteDids-only edit of an already-`invited` show: otherwise a host
  // whose plan lapsed could keep curating the allowlist of a show they
  // restricted while still paid (issue #515).
  const wantsInviteEdit =
    inviteDids !== undefined &&
    audienceHasMode(patch.audience ?? resolved.space.audience, SPACE_AUDIENCE.INVITED);
  if (
    ((patch.audience !== undefined && isRestrictedAudience(patch.audience)) || wantsInviteEdit) &&
    !(await canUsePaidFeatures(user))
  ) {
    return jsonError(403, PLAN_REQUIRED, PAID_FEATURE_MESSAGES.audience);
  }
  try {
    let updated = await updateSpace(resolved.space.id, patch);
    if (inviteDids !== undefined) {
      await setShowInvites(updated.id, inviteDids);
    }
    const origin = originFromRequest(request);
    const roomName = roomNameForSpace(updated.id);

    // Re-run the audience gate against whoever is already in the room: a
    // new or tightened restriction only blocked future joins above.
    if (isRestrictedAudience(updated.audience) && (patch.audience !== undefined || inviteDids !== undefined)) {
      await evictNowUnauthorized(updated, user.did);
    }

    // A show that was public and is now restricted must not keep its public
    // topic labels (issue #1057): retract them, recomputing the host's DID
    // rollup from the host's remaining public shows. Best-effort.
    if (
      !isRestrictedAudience(resolved.space.audience) &&
      isRestrictedAudience(updated.audience)
    ) {
      await retractShowTopicLabels(updated.hostId, updated.id).catch((err) => {
        logger.warn('space.patch.retract_failed', { err, spaceId: updated.id });
      });
    }

    if (
      patch.audience !== undefined &&
      isRestrictedAudience(patch.audience) &&
      updated.calendarEventUri
    ) {
      // A show made restricted after it was scheduled (its scheduledAt has
      // since passed, so updateSpace's own guard above didn't catch it)
      // shouldn't leave a stale public calendar.event advertising it.
      const result = await updateCalendarEventStatus({
        session: { did: user.did, handle: user.handle },
        rkey: updated.id,
        title: updated.title,
        description: updated.description,
        spaceUrl: `${defaultPublicOrigin()}/show/${updated.id}`,
        startsAt: (updated.scheduledAt ?? updated.createdAt).toISOString(),
        status: CALENDAR_EVENT_STATUS.cancelled,
      });
      if (result.ok) {
        updated = await setCalendarEvent(updated.id, null);
      } else {
        logger.warn('space.patch.calendar_event_cancel_failed', {
          spaceId: updated.id,
          error: result.error,
        });
      }
    }

    if (updated.isLive && patch.title !== undefined && !isRestrictedAudience(updated.audience)) {
      // Keep the Bluesky live banner in step with the new title. Best-effort.
      // The record is public on Bluesky, so its URL is always the canonical
      // public origin, never whatever Host header this request carried.
      // Skipped for a restricted show (issue #331), same as the live
      // route's own start action: that record sits in the host's own
      // Bluesky repo, visible to anyone who reads their profile, which
      // would defeat the point of restricting who can join.
      //
      // Only the account that holds the banner may republish it (issue #682):
      // the banner lives on the account of whoever put the show on air
      // (liveStatusDid), and endLiveShow deletes exactly that account's
      // record. Republishing from a different account — e.g. a co-host
      // editing the title — would drop a second banner on their own profile
      // that endLiveShow never removes.
      const liveSession = await getLiveSession(updated.id);
      if (liveSession?.liveStatusDid === user.did) {
        const result = await publishLiveStatus({
          session: { did: user.did, handle: user.handle },
          spaceUrl: `${defaultPublicOrigin()}/show/${updated.id}`,
          title: updated.title,
          locale: user.locale,
        });
        if (!result.ok) {
          logger.warn('space.patch.atproto_failed', { spaceId: updated.id, error: result.error });
        }
      }
    }

    // The calendar.event record lives on the scheduler's (the owner's)
    // Bluesky account; only they can republish it, so a co-host's title edit
    // (issue #682) leaves the owner's event untouched rather than dropping a
    // duplicate on the co-host's account.
    if (
      isOwner &&
      updated.status === SPACE_STATUS.SCHEDULED &&
      updated.calendarEventUri &&
      (patch.title !== undefined || patch.description !== undefined)
    ) {
      // Keep the calendar.event record in step with the new title or
      // description. Best-effort, and only while still scheduled: nothing
      // cancels the record when the show goes live, so a live/active row can
      // still carry a calendarEventUri, and republishing #scheduled onto it
      // would put a stale event back on the host's PDS.
      const result = await publishCalendarEvent({
        session: { did: user.did, handle: user.handle },
        rkey: updated.id,
        title: updated.title,
        description: updated.description,
        spaceUrl: `${defaultPublicOrigin()}/show/${updated.id}`,
        startsAt: (updated.scheduledAt ?? updated.createdAt).toISOString(),
      });
      if (!result.ok) {
        logger.warn('space.patch.calendar_event_failed', { spaceId: updated.id, error: result.error });
      }
    }

    // Keep the show's `radio.rabble.show` record in step with its title,
    // description and visibility (issue #978). A restricted show must not have
    // a public record — it would leak its title/description/icon/URL to anyone
    // who can read the host's PDS repo — so a change that leaves it restricted
    // deletes any record, while a public show keeps its record current.
    // Best-effort, written through the host's own session (a co-host's edit
    // still lands in the owner's repo).
    if (
      patch.title !== undefined ||
      patch.description !== undefined ||
      patch.audience !== undefined
    ) {
      if (isRestrictedAudience(updated.audience)) {
        await deleteShowRecord(updated.hostId, updated.id);
      } else {
        await publishShowRecord({
          hostDid: updated.hostId,
          spaceId: updated.id,
          name: updated.title,
          description: updated.description,
          url: `${defaultPublicOrigin()}/show/${updated.id}`,
          createdAt: updated.createdAt.toISOString(),
          artKey: updated.podcastArtKey ?? null,
        });
      }
    }

    await broadcastRoomData(roomName, {
      type: 'space_updated',
      spaceId: updated.id,
      title: updated.title,
      description: updated.description,
      tags: updated.tags,
      musicMood: updated.musicMood ?? null,
      musicOnStage: updated.musicOnStage ?? true,
      // Carried so an in-room guest learns whether their audio will be copied
      // to the host's PDS (issue #930) without a reload.
      saveToPds: showSavesToPds(updated),
    });

    return NextResponse.json(
      // Attach the co-hosts too (issue #754): the mobile apps replace their
      // whole show model with this response, so a co-host editing the show
      // must not lose their host controls the moment they PATCH.
      { space: await withCoHosts(await withPlanBadges(toPublicSpace(updated, origin)), updated.id) },
      { status: 200 }
    );
  } catch (err) {
    logger.error('space.patch.failed', { err, spaceId: resolved.space.id });
    return jsonError(500, 'update_failed', 'Failed to update show.');
  }
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const user = await requireUser({ ok: false });
  if (user instanceof NextResponse) return user;

  const { id } = await context.params;
  if (!id) {
    return jsonError(404, 'not_found', undefined, { ok: false });
  }

  const resolved = await resolveSpaceForUser(id, user.did);
  if (!resolved) {
    return jsonError(404, 'not_found', undefined, { ok: false });
  }
  const { space, isHost } = resolved;
  if (!isHost) {
    // 404, not 403: a caller who is not the host must not be able to confirm
    // the show exists (issue #778) — the same rule as GET above.
    return jsonError(404, 'not_found', undefined, { ok: false });
  }

  try {
    // Not just `space.isLive`: a retry after a transient failure partway
    // through a previous `endLiveShow` (DB hiccup, LiveKit API error) can
    // land with `isLive` already false but the egress still running
    // (issue #709 — see REVIEW.md). Only a `starting` recording can still
    // have a running egress — `available` means stopRecording already
    // succeeded — so this must not catch every past recording: endLiveShow
    // also deletes the host's single Bluesky live-status record, which
    // would wipe the banner of a show they have live elsewhere right now.
    const activeRecording = space.isLive ? null : await findActiveRecordingForSpace(space.id);
    if (space.isLive || activeRecording?.status === 'starting') {
      await endLiveShow(space.id, { did: user.did, handle: user.handle });

      // endLiveShow leaves the recording `starting` when stopping its egress
      // failed for a real reason (issue #721): the egress may still be
      // running, so deleting the space now would orphan it exactly like the
      // partial-teardown retry issue #709 fixed. Surface a retryable error
      // instead of deleting around a live egress.
      const stillRecording = await findActiveRecordingForSpace(space.id);
      if (stillRecording?.status === 'starting') {
        logger.warn('space.delete.egress_still_running', { spaceId: space.id });
        return jsonError(
          409,
          'egress_still_running',
          'Could not stop the recording. Try again in a moment.',
          { ok: false }
        );
      }
    }

    if (space.calendarEventUri) {
      const result = await updateCalendarEventStatus({
        session: { did: user.did, handle: user.handle },
        rkey: space.id,
        title: space.title,
        description: space.description,
        // Public on Bluesky, so always the canonical origin, never whatever
        // Host header this request carried.
        spaceUrl: `${defaultPublicOrigin()}/show/${space.id}`,
        startsAt: (space.scheduledAt ?? space.createdAt).toISOString(),
        status: CALENDAR_EVENT_STATUS.cancelled,
      });
      if (!result.ok) {
        logger.warn('space.delete.calendar_event_failed', {
          spaceId: space.id,
          error: result.error,
        });
      }
    }

    // Delete the show's `radio.rabble.show` record from the host's repo
    // (issue #978). Best-effort: a PDS hiccup never blocks the space delete.
    await deleteShowRecord(space.hostId, space.id);

    // Read the show's topic labels *before* the recording rows are deleted
    // below: the delete-time RETURNING (below) only sees each row's *final*
    // state, so this early read is the only copy of a topic a row held before
    // a reclassification replaced it. The union with the delete-time read
    // covers topics added in between. The retraction is applied *after* the
    // space-row delete so the host-DID rollup check sees the post-delete state
    // and a concurrently-deleted sibling show is already gone (issue #1057).
    // Best-effort: a labeler hiccup never blocks the delete.
    let earlyRetraction: ShowRetractions | null = null;
    try {
      earlyRetraction = await collectShowRetractions(space.hostId, space.id);
    } catch (err) {
      logger.warn('space.delete.retract_collect_failed', {
        err,
        spaceId: space.id,
      });
    }

    // Read the recordings' S3 locations before the rows are deleted below:
    // deleting the objects first would leave them gone even if the row delete
    // then fails, turning a retryable DB error into a broken, unplayable
    // recording.
    let objectRefs: Awaited<ReturnType<typeof listRecordingObjectsForSpace>> = [];
    try {
      objectRefs = await listRecordingObjectsForSpace(space.id);
    } catch (err) {
      logger.warn('space.delete.recordings_list_failed', { err, spaceId: space.id });
    }

    // Delete the recording rows and read back the topics and sidecar URIs they
    // held at that moment (issue #1095): a topic classification can finish
    // after the read above, so only the rows' state at deletion time reflects
    // what is being removed.
    let deleteRetraction: ShowRetractions | null = null;
    try {
      deleteRetraction = await deleteShowRecordingsAndCollectRetractions(
        space.hostId,
        space.id
      );
    } catch (err) {
      logger.warn('space.delete.retract_delete_collect_failed', {
        err,
        spaceId: space.id,
      });
    }

    // D1 has no transactions, so the recording-row delete above and this
    // space-row delete are not atomic. If the space-row delete fails, the
    // recording rows are already gone, so the retraction and S3 cleanup below
    // still run (a retry then only has to delete the orphaned space row) —
    // otherwise the retraction would leak and the S3 objects would be orphaned
    // forever, since a retry could no longer re-derive either from the rows.
    let spaceDeleteFailed = false;
    try {
      await prisma.space.delete({ where: { id: space.id } });
    } catch (err) {
      spaceDeleteFailed = true;
      logger.warn('space.delete.row_delete_failed', { err, spaceId: space.id });
    }

    const retraction = mergeShowRetractions(earlyRetraction, deleteRetraction);
    if (retraction) {
      await applyShowRetractions(space.hostId, space.id, retraction).catch(
        (err) => {
          logger.warn('space.delete.retract_failed', { err, spaceId: space.id });
        }
      );
    }

    if (objectRefs.length > 0) {
      await deleteRecordingObjects(objectRefs).catch((err) => {
        logger.warn('space.delete.recordings_failed', { err, spaceId: space.id });
      });
    }

    if (spaceDeleteFailed) {
      return jsonError(500, 'internal_error', 'Failed to delete space.', { ok: false });
    }
    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (err) {
    logger.error('space.delete.failed', { err, spaceId: space.id });
    return jsonError(500, 'internal_error', 'Failed to delete space.', { ok: false });
  }
}
