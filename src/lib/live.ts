// src/lib/live.ts
//
// Shared "end show" teardown, used by POST /api/spaces/[id]/live (action:
// 'end', the host ending their own show), by src/lib/admin.ts (an admin
// kicking or banning a host who is currently live) and by
// `endOverlongShows` below (the cron backstop for a show past its duration
// cap). Flips Space.isLive off, closes the open ShowSession,
// deletes the host's app.bsky.actor.status/self record and stops any active
// recording. Does not check who may call it — callers authorize first.

import {
  broadcastRoomData,
  roomNameForSpace,
  setAudienceSubscriptions,
  stopRecording,
} from '@/lib/livekit';
import { deleteLiveStatus, type BlueskySessionLike, type LiveStatusResult } from '@/lib/atproto';
import { completeRecording, failRecording, findActiveRecordingForSpace } from '@/lib/recording';
import { enqueuePdsCopyIfEligible } from '@/lib/recording-pds';
import { enqueueTranscriptionIfEligible } from '@/lib/transcription';
import { endShowSession, getOpenSession } from '@/lib/metrics';
import { setSpaceLive, type SpaceWithHost } from '@/lib/spaces';
import { clearStageForSpace } from '@/lib/stage';
import { showLimitsFor } from '@/lib/show-limits';
import { recordPlanLimitEvent } from '@/lib/plan-limit-events';
import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';

export interface EndLiveShowResult {
  space: SpaceWithHost;
  atproto: LiveStatusResult;
}

/** Sent as `reason` on the `on_air_changed` broadcast; omitted for a plain manual end. */
export type EndShowReason = 'duration_limit';

export interface EndLiveShowOptions {
  /**
   * Only the host's own direct "end" (POST /api/spaces/[id]/live, action:
   * 'end') should guard its close against a concurrent "start" that reused
   * the session: that race is between two equally-privileged requests from
   * the same host, so whichever is still current when it settles is the one
   * that should stick. A system-initiated end -- the duration-cap sweep
   * (`endOverlongShows` below), an admin kick/ban (src/lib/admin.ts), the
   * LiveKit webhook's own auto-end, or this same route's own refusal to
   * resuscitate an over-cap session -- enforces a policy the host must not
   * be able to dodge by timing a "start" against it: it always closes the
   * session it found, with no back-off to a concurrent start. Omitted (the
   * default), the close is unconditional.
   */
  hostInitiated?: boolean;
}

export async function endLiveShow(
  spaceId: string,
  session: BlueskySessionLike,
  reason?: EndShowReason,
  opts: EndLiveShowOptions = {}
): Promise<EndLiveShowResult> {
  const roomName = roomNameForSpace(spaceId);
  // Read before flipping isLive, only to tell a genuine duration-cap end
  // from a second call racing (or retrying) to close a show that's already
  // off air: without this, the host's own client
  // retrying its "end" past the first success, or endOverlongShows' sweep
  // landing within the same tick as that client's own countdown, would
  // both see `reason: 'duration_limit'` and each write a show_length event
  // for the one show. Narrows the window to a true concurrent race (both
  // reads before either write) rather than fixing it outright -- see the
  // REVIEW.md note below -- which is enough for a dashboard counter that
  // isn't relied on for enforcement.
  let wasLive = false;
  if (reason === 'duration_limit') {
    const before = await prisma.space.findUnique({ where: { id: spaceId }, select: { isLive: true } });
    wasLive = before?.isLive ?? false;
  }
  // The DID that actually published the "live" banner is recorded on the
  // session: with co-hosts, the person who ends the show may
  // not be the one who put it on air, and it is the publisher's
  // `app.bsky.actor.status/self` record that has to be deleted, not the
  // ending caller's. Read it before `endShowSession` closes the session
  // below (after which `getOpenSession` would return nothing). A null
  // `liveStatusDid` means the show never published a status (a restricted
  // show) or the write is still pending, so fall back to the caller's own
  // session, exactly as before co-hosts existed.
  const openSession = await getOpenSession(spaceId);
  const statusSession: BlueskySessionLike = openSession?.liveStatusDid
    ? { did: openSession.liveStatusDid }
    : session;
  const updated = await setSpaceLive(spaceId, false);
  // Only a host-initiated end passes the generation setSpaceLive just
  // bumped, so only it can back off to a concurrent "start" that reused the
  // session; every other caller closes unconditionally (see
  // EndLiveShowOptions above). Either way, `endShowSession` itself decides
  // whether to roll this session up or discard it as an orphan -- nothing to
  // pass in here.
  await endShowSession({
    spaceId,
    expectedGeneration: opts.hostInitiated ? updated.liveGeneration : undefined,
  });
  // Stage seats and pending invites are keyed by spaceId, not by show: clear
  // them here so the next show on this station starts with a fresh stage
  // instead of the last one's departed speakers still counting against the
  // plan cap.
  await clearStageForSpace(spaceId);
  const atproto = await deleteLiveStatus({ session: statusSession });

  // Show length cap hit: recorded against the host's plan,
  // whether this came from the host's own client ending the show at zero
  // or from endOverlongShows below catching one its client never did.
  // `wasLive` keeps a second call for the same already-ended show (a retry,
  // or the sweep losing a close race) from recording it twice.
  if (reason === 'duration_limit' && wasLive && session.did) {
    const limits = await showLimitsFor(session.did);
    await recordPlanLimitEvent({ kind: 'show_length', subjectDid: session.did, plan: limits.plan, spaceId });
  }

  // Back to the green room: only the stage hears itself.
  await setAudienceSubscriptions(roomName, false);
  await broadcastRoomData(roomName, {
    type: 'on_air_changed',
    spaceId,
    onAir: false,
    endsAt: null,
    maxShowMinutes: null,
    ...(reason ? { reason } : {}),
  });

  // Stop any active recording for this space. Best-effort, except that a
  // real stop failure (the egress may still be running) must leave the row
  // `starting` rather than `available`: both delete routes key
  // off that status to refuse deleting around a running egress.
  try {
    const active = await findActiveRecordingForSpace(spaceId);
    if (active) {
      const stopped = await stopRecording(active.egressId);
      if (stopped) {
        const completed = await completeRecording(active.egressId);
        if (completed) {
          // Hand the finished recording to the PDS-copy queue (a no-op for
          // shows that don't save to a PDS). Best-effort: a queue hiccup must
          // not break ending the show.
          await enqueuePdsCopyIfEligible(completed).catch(() => undefined);
          // Same for transcription (issue #1025): only shows that save to a
          // PDS are transcribed, so a restricted show never is.
          await enqueueTranscriptionIfEligible(completed).catch(() => undefined);
        } else {
          await failRecording(active.egressId).catch(() => undefined);
        }
      } else {
        logger.error('recording.stop.egress_still_running', { spaceId, egressId: active.egressId });
      }
    }
  } catch (err) {
    logger.error('recording.stop.failed', { err, spaceId });
  }

  return { space: updated, atproto };
}

/**
 * Cron backstop for the duration cap: end any show that has run
 * past its host's effective `maxShowMinutes`, in case the host's own client
 * never checked in (offline, closed tab). Normally the host's client ends
 * the show itself the moment its countdown reaches zero, well before this
 * runs again, so this only bites when that didn't happen — up to about one
 * sweep interval late. A host with no duration cap (a platform admin) is
 * never touched. One space failing to end does not stop the rest of the
 * sweep.
 */
export async function endOverlongShows(now: Date = new Date()): Promise<number> {
  const liveSpaces = await prisma.space.findMany({
    where: { isLive: true },
    select: { id: true, hostId: true },
  });

  let ended = 0;
  for (const { id: spaceId, hostId } of liveSpaces) {
    try {
      // A live Space with no open session at all is not mid-show -- it is
      // the orphan a claim-rollback race leaves behind: whichever request set
      // `isLive` true never settled on a session that's still open. There
      // is no duration to measure it against, and a host's own plan (even
      // an unlimited one, checked below) is beside the point: end it
      // outright so the audience, the UI and this same sweep next time
      // stop treating it as on air. An open session that isn't `claimed`
      // is the same orphan under a different shape: a failed claim rollback
      // can leave one open under an `isLive=true`
      // Space just as easily as under none at all, and its `startedAt` is
      // not a show's to measure a duration cap against either -- this
      // candidate query is already `isLive: true`, so only `claimed` can
      // tell the two apart here.
      const session = await getOpenSession(spaceId);
      if (!session || !session.claimed) {
        logger.warn('live.end_overlong.orphaned_session', { spaceId });
        // endShowSession itself discards rather than rolls up when the
        // session isn't claimed, so there's nothing to pass
        // through here for either case.
        await endLiveShow(spaceId, { did: hostId });
        ended += 1;
        continue;
      }
      const limits = await showLimitsFor(hostId, now);
      if (limits.maxShowMinutes === null) continue;
      const endsAt = session.startedAt.getTime() + limits.maxShowMinutes * 60_000;
      if (now.getTime() < endsAt) continue;
      await endLiveShow(spaceId, { did: hostId }, 'duration_limit');
      ended += 1;
    } catch (err) {
      logger.error('live.end_overlong.failed', { err, spaceId });
    }
  }
  return ended;
}
