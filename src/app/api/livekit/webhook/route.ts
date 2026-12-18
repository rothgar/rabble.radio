// src/app/api/livekit/webhook/route.ts
//
// POST /api/livekit/webhook
//
// Receives LiveKit server webhooks (configured under `webhook:` in the
// LiveKit server config) and turns participant_joined / participant_left
// events into presence records for show metrics. It also finalizes
// recordings on egress_ended: the egress worker uploads the recording to
// R2 only once it has finished, so the recording is marked available (and
// its PDS copy + transcription enqueued) only when LiveKit reports the
// egress has ended, not when stopEgress was called (issue #1041). Events
// are authenticated with the LiveKit API key/secret via the SDK's
// WebhookReceiver; anything that fails verification gets a 401.
//
// participant_joined is also where a kept token's grant is reconciled
// against the server's own state (issue #540), since a minted token can be
// kept and reconnected on for up to an hour: a blocked or kicked identity is
// evicted outright, same as an audience identity over its weekly listen
// limit (issue #583) — the SFU mints every connected participant its own
// refresh token good for several more minutes on every connection
// regardless of the original token's TTL, so a removed listener can
// reconnect past the cap without ever hitting the join route's own check
// again; evicting here on arrival closes that gap, leaving the */5 cron
// backstop (src/lib/listen-limit.ts) to catch only someone who crosses the
// limit while already connected. A non-host connection's publish permission
// is also synced to the StageSpeaker roster (restored for a seated speaker's
// reconnect, revoked for anything else still carrying it), with an
// unseated connection's subscribe permission synced to the audience rule
// so a demoted speaker's kept token cannot go on hearing an off-air stage.
// An unseated non-host is additionally checked against the room's live
// speaker list: a kept token from an earlier restore can still carry
// canPublish on the connection even when the event's own snapshot reads
// false, so the roster alone can't clear it (issue #572).
// A seated speaker the host has muted (StageSpeaker.muted, issue #554) is
// the one exception to the restore: the mute must survive the reconnect, so
// their seat still keeps the full subscribe grant but not the mic.
// A failed sync answers non-2xx so LiveKit retries the event.
//
// A show otherwise starts and ends through POST /api/spaces/[id]/live, not
// when the LiveKit room is created or torn down. The exception, reached only
// from participant_left: once the stage is empty — no host or co-host left
// with publish rights — a show expires right away instead of waiting for the
// cron sweep's TTL (issue #462), same as the host pressing "End show":
//   - on air: the live session ends the same way POST .../live does
//     (recording and replay handled as today), then the show expires;
//   - off air, aired before: the show expires, replay intact;
//   - never aired (issue #429): the show is deleted outright — nobody is
//     coming back to a show that was never live and leaves no replay.
// A scheduled show before its start time is excluded from all three, same as
// #429: a host previewing one should not end or delete it.
//
// egress_ended finalizes the show's recording (see above); every other
// event type is acknowledged and ignored.

import { NextResponse, type NextRequest } from 'next/server';
import { WebhookReceiver } from 'livekit-server-sdk';
import {
  getLiveKitConfig,
  getRoomParticipantSummary,
  getRoomSpeakerIdentities,
  LiveKitConfigError,
  muteParticipant,
  removeParticipant,
  roomNameForSpace,
  spaceIdFromRoomName,
  type RoomParticipantSummary,
} from '@/lib/livekit';
import { getOpenSession, recordJoin, recordLeave, type ParticipantRole } from '@/lib/metrics';
import { expireSpace, getSpaceById, SPACE_STATUS, type SpaceWithHost } from '@/lib/spaces';
import { endLiveShow } from '@/lib/live';
import { listenLimitStatusFor } from '@/lib/listen-limit';
import { coHostStageOverCap, isBlocked, isSpeaker, isSpeakerMuted, speakerSeatMuted } from '@/lib/stage';
import { isAcceptedCoHost, mayHostAiring } from '@/lib/cohosts';
import { createLogger, correlationIdFromRequest, type Logger } from '@/lib/logger';
import { runInBackground } from '@/lib/background';
import { prisma } from '@/lib/db';
import { completeRecording, failRecording } from '@/lib/recording';
import { enqueuePdsCopyIfEligible } from '@/lib/recording-pds';
import { enqueueTranscriptionIfEligible } from '@/lib/transcription';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// A participant reconnecting (not actually leaving) can briefly read as a
// zero-speaker room: LiveKit syncs their new session's `canPublish` a moment
// after it appears in `listParticipants`, and `getRoomParticipantSummary`
// defaults that unsynced window to listener (see REVIEW.md,
// src/lib/livekit.ts). A reconnect can also take longer than that — a
// listener or host re-joining has to round-trip through
// POST /api/spaces/[id]/join (src/lib/livekit.ts: there is no in-place token
// refresh), which can be slow for a few seconds while a deploy's new Worker
// version is cold-starting. Confirming over SPEAKER_RECHECK_CONFIRMATIONS
// reads, SPEAKER_RECHECK_INTERVAL_MS apart, rides out that window before
// treating the stage as actually abandoned; running it via runInBackground
// keeps it off the webhook's response so LiveKit isn't kept waiting ~10s for
// every speaker departure.
const SPEAKER_RECHECK_INTERVAL_MS = 2000;
const SPEAKER_RECHECK_CONFIRMATIONS = 5;

// Re-reads room occupancy up to SPEAKER_RECHECK_CONFIRMATIONS times, waiting
// SPEAKER_RECHECK_INTERVAL_MS between each. Returns false (do not act) the
// moment a read fails `isEmpty` or LiveKit becomes unreachable; returns true
// only once every read over the whole window confirms it.
async function roomStaysEmpty(
  roomName: string,
  isEmpty: (summary: RoomParticipantSummary) => boolean
): Promise<boolean> {
  for (let i = 0; i < SPEAKER_RECHECK_CONFIRMATIONS; i++) {
    await new Promise((resolve) => setTimeout(resolve, SPEAKER_RECHECK_INTERVAL_MS));
    const summary = await getRoomParticipantSummary(roomName);
    if (summary === null || !isEmpty(summary)) return false;
  }
  return true;
}

// No host or co-host left with publish rights. Listeners don't keep a show
// alive (issue #462): this is the one test for the live, off-air-aired-before
// and never-aired paths alike.
const stageIsEmpty = (summary: RoomParticipantSummary) => summary.speakers === 0;

// Re-reads a seat right after a revoke that granted it the full subscribe
// grant, and demotes it to the audience rule if the seat was deleted in the
// meantime (issue #902). Returns a 502 response if the demote call to LiveKit
// fails, otherwise undefined (the seat is still present, or the demote landed).
async function demoteGoneSeat(
  space: SpaceWithHost,
  roomName: string,
  identity: string,
  log: Logger,
): Promise<NextResponse | undefined> {
  const stillThere = await speakerSeatMuted(space.id, identity);
  if (stillThere !== null) return undefined;
  const demoted = await muteParticipant(roomName, identity, true, space.isLive);
  if (!demoted) {
    log.error('livekit.webhook.permission_revoke_failed', { spaceId: space.id, identity });
    return NextResponse.json({ error: 'permission_sync_failed' }, { status: 502 });
  }
  return undefined;
}

// LiveKit EgressStatus.egress_complete (livekit_egress.proto): the egress
// finished and its file was written to storage.
const EGRESS_STATUS_COMPLETE = 3;

// Finalizes a recording once its egress has ended (issue #1041). The egress
// worker uploads the file to R2 only after it has finished, so the recording
// is marked `available` — and its PDS copy and transcription enqueued — only
// once LiveKit reports the egress has ended, not when stopEgress was called.
async function handleEgressEnded(
  event: Awaited<ReturnType<WebhookReceiver['receive']>>,
  log: Logger
): Promise<NextResponse> {
  const egressInfo = event.egressInfo;
  if (!egressInfo) {
    return NextResponse.json({ ok: true, ignored: 'egress_ended_no_info' }, { status: 200 });
  }
  const { egressId, status, error } = egressInfo;

  const row = await prisma.recording.findUnique({ where: { egressId } });
  if (!row) {
    // Not a recording we track (or it was already deleted): nothing to do.
    return NextResponse.json({ ok: true, ignored: 'egress_ended_unknown' }, { status: 200 });
  }
  // Only a `starting` recording can still be finalized. A row already
  // `available`/`failed`/`expired` was settled by an earlier delivery of this
  // same event, so a redelivery is a no-op.
  if (row.status !== 'starting') {
    return NextResponse.json({ ok: true, ignored: 'egress_ended_settled' }, { status: 200 });
  }

  if (status === EGRESS_STATUS_COMPLETE) {
    const completed = await completeRecording(egressId);
    if (completed) {
      // Hand the finished recording to the PDS-copy queue (a no-op for shows
      // that don't save to a PDS) and the transcription queue. Best-effort: a
      // queue hiccup must not fail the webhook.
      await enqueuePdsCopyIfEligible(completed).catch(() => undefined);
      await enqueueTranscriptionIfEligible(completed).catch(() => undefined);
    }
    return NextResponse.json({ ok: true, finalized: egressId }, { status: 200 });
  }

  // The egress ended without a usable file: mark the recording failed so it
  // is not left `starting` forever.
  await failRecording(egressId).catch(() => undefined);
  log.warn('livekit.webhook.egress_failed', { egressId, status, error });
  return NextResponse.json({ ok: true, failed: egressId }, { status: 200 });
}

let receiver: WebhookReceiver | null = null;

function getReceiver(): WebhookReceiver {
  if (!receiver) {
    const { apiKey, apiSecret } = getLiveKitConfig();
    receiver = new WebhookReceiver(apiKey, apiSecret);
  }
  return receiver;
}

interface ParticipantLike {
  identity?: string;
  permission?: { canPublish?: boolean; canSubscribe?: boolean } | null;
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const log = createLogger({ correlationId: correlationIdFromRequest(request) });
  const body = await request.text();
  const authorization = request.headers.get('authorization') ?? '';

  let event: Awaited<ReturnType<WebhookReceiver['receive']>>;
  try {
    event = await getReceiver().receive(body, authorization);
  } catch (err) {
    if (err instanceof LiveKitConfigError) {
      log.error('livekit.webhook.misconfigured', { err });
      return NextResponse.json({ error: 'livekit_misconfigured' }, { status: 500 });
    }
    log.warn('livekit.webhook.rejected', { err });
    return NextResponse.json({ error: 'invalid_signature' }, { status: 401 });
  }

  const name = event.event;
  if (name === 'egress_ended') {
    return handleEgressEnded(event, log);
  }
  if (name !== 'participant_joined' && name !== 'participant_left') {
    return NextResponse.json({ ok: true, ignored: name }, { status: 200 });
  }

  const roomName = event.room?.name ?? '';
  const spaceId = spaceIdFromRoomName(roomName);
  const participant = (event.participant ?? null) as ParticipantLike | null;
  const identity = participant?.identity ?? '';
  if (!spaceId || !identity) {
    return NextResponse.json({ ok: true, ignored: name }, { status: 200 });
  }

  const space = await getSpaceById(spaceId);
  if (!space) {
    return NextResponse.json({ ok: true, ignored: 'unknown_space' }, { status: 200 });
  }

  if (name === 'participant_joined') {
    const isHost = identity === space.hostId;
    // LiveKit's webhook JSON omits permission booleans that are false
    // (proto3 default), so a missing flag means false.
    const canPublish = participant?.permission?.canPublish === true;
    const canSubscribe = participant?.permission?.canSubscribe === true;

    // A blocked or kicked listener's token stays valid for up to an hour, so
    // they can reconnect straight to LiveKit without ever hitting the join
    // route's own isBlocked check (issue #540). Evict them the moment their
    // connection appears; a failed eviction answers non-2xx so LiveKit
    // retries the event instead of leaving them seated.
    if (!isHost && (await isBlocked(space.id, identity))) {
      const evicted = await removeParticipant(roomName, identity);
      if (!evicted) {
        log.error('livekit.webhook.evict_blocked_failed', { spaceId: space.id, identity });
        return NextResponse.json({ error: 'evict_failed' }, { status: 502 });
      }
      log.warn('livekit.webhook.evicted_blocked', { spaceId: space.id, identity });
      return NextResponse.json({ ok: true, event: name, evicted: 'blocked' }, { status: 200 });
    }

    const seated = !isHost && (await isSpeaker(space.id, identity));

    // The weekly listen limit (issue #480) is otherwise enforced by the join
    // route's 403 and the */5 cron backstop's removeParticipant, but the
    // SFU mints every connected participant its own refresh token good for
    // several more minutes on every new connection regardless of the
    // original token's expiry, so an over-limit listener who kept a token
    // can reconnect straight past both without ever going through the join
    // route again (issue #583). Evict them here the same way a blocked
    // identity is; hosts and seated speakers are never checked or refused
    // for this, same as the join route (src/lib/listen-limit.ts).
    if (!isHost && !seated && (await listenLimitStatusFor(identity)).overLimit) {
      const evicted = await removeParticipant(roomName, identity);
      if (!evicted) {
        log.error('livekit.webhook.evict_listen_limited_failed', { spaceId: space.id, identity });
        return NextResponse.json({ error: 'evict_failed' }, { status: 502 });
      }
      log.warn('livekit.webhook.evicted_listen_limited', { spaceId: space.id, identity });
      return NextResponse.json({ ok: true, event: name, evicted: 'listen_limit' }, { status: 200 });
    }

    // Publish rights for a non-host come only from this live grant, never
    // from the token (issue #540): a seated speaker's reconnect carries no
    // canPublish of its own and needs the mic restored here; anyone else
    // whose connection still carries canPublish — a kept pre-fix token, or
    // one demoted after it was minted — needs it revoked. A seated speaker
    // the host has muted (issue #554) is not restored either: the mute was
    // recorded on the seat, so the reconnect must stay silent until the host
    // unmutes them. The subscribe side is a kept grant too: a demoted
    // speaker reconnects on a token that already reads canPublish:false, so
    // the publish check alone leaves it untouched and its canSubscribe:true
    // keeps the off-air stage audible while every real listener is held
    // off. For a non-host without a seat, an audience-rule disagreement
    // syncs as well; an in-sync reconnect still re-checks the live speaker
    // list, because a kept token can hold a canPublish the snapshot can't
    // see (issue #572).
    // A co-host (issue #682) holds no StageSpeaker seat, so `seated` is never
    // true for them and the seat-based restore above would never restore
    // their mic. Their token carries no canPublish of its own (issue #764),
    // so their mic comes from this live grant (or the stage API's unmute
    // path): grant it when they may host this airing, mirroring how the
    // owner is exempt. mayHostAiring is the same single predicate the join
    // route and the live route use, so an out-of-allowance co-host gets no
    // mic here either. The stage-cap check (issue #764) mirrors muteSpeaker's
    // cap check (src/lib/stage.ts): a co-host over the host's plan cap gets
    // no mic here either. The isAcceptedCoHost gate keeps that cap check (and
    // mayHostAiring's weekly-allowance charge) off the path for plain
    // audience members, who are the vast majority of participants.
    const coHost =
      !isHost &&
      !seated &&
      (await isAcceptedCoHost(space.id, identity)) &&
      !(await coHostStageOverCap(space)) &&
      (await mayHostAiring(space, identity)).allowed;
    const canPublishNow = (seated && !(await isSpeakerMuted(space.id, identity))) || coHost;
    // Track the freshest read of this identity's seat so the join role below
    // reflects a post-grant re-read rather than the (possibly stale) top-of-
    // handler read (issue #572).
    let effectiveSeated = seated;
    if (
      !isHost &&
      (canPublishNow !== canPublish || (!seated && !coHost && canSubscribe !== space.isLive))
    ) {
      // canSubscribe follows muteParticipant's own rule (src/lib/livekit.ts):
      // restoring a seated speaker's (or co-host's) mic is an unmute of
      // someone staying on stage, so it keeps the default `true` (hosts and
      // speakers hear each other during the pre-show hold, same as the join
      // route); only the revoke direction demotes to the audience rule.
      //
      // A revoke can race a concurrent host unmute: the mute read taken at the
      // top of this handler can be stale by the time we act, so re-read the
      // seat right before acting. A seat the host just unmuted keeps its mic,
      // but one removed in the meantime must not. The re-read must capture
      // presence and the mute flag in a single query (speakerSeatMuted): split
      // across an isSpeaker read and an isSpeakerMuted read, a seat deleted in
      // between would read as "present, then not muted" and slip past the
      // revoke. The same re-read decides the subscribe grant: a seat gone at
      // the re-read is demoted to the audience rule, while a seat still there
      // (muted or not) keeps the full grant.
      const seatMuted = await speakerSeatMuted(space.id, identity);
      // Track the freshest read of the seat so the join role below reflects
      // the guard's re-read rather than the (possibly stale) top-of-handler
      // read (issue #902).
      effectiveSeated = seatMuted !== null;
      const revokeSuperseded = !canPublishNow && seatMuted === false;
      if (!revokeSuperseded) {
        // Only grant the mic when the guard's re-read confirms the seat is
        // present and unmuted (or the participant is a co-host, who holds no
        // seat). A seat that is gone or muted at the re-read must not receive
        // a mic grant (issue #902).
        const grantMic = canPublishNow && (coHost || seatMuted === false);
        if (grantMic || !canPublishNow) {
          const synced = await muteParticipant(
            roomName,
            identity,
            /* muted */ !canPublishNow,
            coHost || seatMuted !== null ? true : space.isLive
          );
          if (!synced) {
            log.error('livekit.webhook.permission_sync_failed', {
              spaceId: space.id,
              identity,
              seated,
            });
            return NextResponse.json({ error: 'permission_sync_failed' }, { status: 502 });
          }
        }

        if (grantMic) {
          // The grant above restored the mic from the `canPublishNow` read
          // taken at the top of this handler. A concurrent remove/kick/block/
          // leave can have deleted the seat (issue #553), or the host can have
          // muted it (issue #554), between that read and this grant taking
          // effect, so re-read and revoke behind a stale restore rather than
          // let it outlive either.
          const seatMutedNow = await speakerSeatMuted(space.id, identity);
          const stillSeated = seatMutedNow !== null;
          effectiveSeated = stillSeated;
          // A co-host holds no seat, so "still seated" is the wrong test for
          // them: re-verify they're still an accepted co-host instead (they may
          // have been removed between the read above and this grant landing).
          const stillCoHost = coHost && (await isAcceptedCoHost(space.id, identity));
          const nowMuted = stillSeated && seatMutedNow === true;
          if ((!stillSeated && !stillCoHost) || nowMuted) {
            const revoked = await muteParticipant(
              roomName,
              identity,
              /* muted */ true,
              stillSeated || stillCoHost ? true : space.isLive
            );
            if (!revoked) {
              log.error('livekit.webhook.permission_revoke_failed', { spaceId: space.id, identity });
              return NextResponse.json({ error: 'permission_sync_failed' }, { status: 502 });
            }
            // A seat present at the re-read above can still be deleted before
            // this revoke lands, so re-read and demote it to the audience rule
            // if it is (issue #902). Only a present seat needs the re-check: a
            // gone seat was already revoked with the audience rule above.
            if (stillSeated) {
              const failed = await demoteGoneSeat(space, roomName, identity, log);
              if (failed) return failed;
            }
          }
        } else if (canPublishNow) {
          // The top-of-handler read said this speaker should publish, but the
          // guard's re-read found the seat gone or newly muted. Fail safe:
          // revoke rather than leave a possibly-stale mic in place. A seat that
          // is still present (muted) keeps the full subscribe grant; a gone
          // seat drops to the audience rule.
          const revoked = await muteParticipant(
            roomName,
            identity,
            true,
            seatMuted !== null ? true : space.isLive
          );
          if (!revoked) {
            log.error('livekit.webhook.permission_revoke_failed', { spaceId: space.id, identity });
            return NextResponse.json({ error: 'permission_sync_failed' }, { status: 502 });
          }
          // A seat present (muted) at the re-read can still be deleted before
          // this revoke lands, so re-read and demote it to the audience rule if
          // it is (issue #902). A seat already gone was revoked with the
          // audience rule above, so only a present seat needs the re-check.
          if (seatMuted !== null) {
            const failed = await demoteGoneSeat(space, roomName, identity, log);
            if (failed) return failed;
          }
        } else if (!canPublishNow) {
          // Revoke direction: a seat that was present (muted) at the guard's
          // re-read may be deleted before this revoke lands, so re-read and
          // demote to the audience rule if it is (issue #902). A seat already
          // gone at the re-read was revoked with the audience rule above, so
          // only a present seat needs the re-check.
          if (seatMuted === true) {
            const failed = await demoteGoneSeat(space, roomName, identity, log);
            if (failed) return failed;
          }
        }
      }
    } else if (!isHost && seated && !canPublishNow) {
      // Nothing here looks out of sync with the event's own permission
      // snapshot, but a muted seat gets no grant from the join route in the
      // first place — the snapshot reads the same whether this identity was
      // never granted, or was granted by an earlier delivery of this exact
      // event whose own revoke then failed and got it redelivered (issue
      // #592: the gap predates this branch, in the two muteParticipant calls
      // above). The snapshot can't tell those apart; the roster can.
      const speakers = await getRoomSpeakerIdentities(roomName);
      if (speakers === null || speakers.includes(identity)) {
        // Re-read the seat: it may have been deleted since the top-of-handler
        // read, in which case it is demoted to the audience rule rather than
        // kept on the full subscribe grant (issue #902).
        const seatMutedNow = await speakerSeatMuted(space.id, identity);
        const revoked = await muteParticipant(
          roomName,
          identity,
          true,
          seatMutedNow !== null ? true : space.isLive
        );
        if (!revoked) {
          log.error('livekit.webhook.permission_revoke_failed', { spaceId: space.id, identity });
          return NextResponse.json({ error: 'permission_sync_failed' }, { status: 502 });
        }
        // A seat present at the read above can still be deleted before this
        // revoke lands, so re-read and demote it to the audience rule if it is
        // (issue #902). A seat already gone was revoked with the audience rule
        // above, so only a present seat needs the re-check.
        if (seatMutedNow !== null) {
          const failed = await demoteGoneSeat(space, roomName, identity, log);
          if (failed) return failed;
        }
      }
    } else if (!isHost && !seated && !coHost) {
      // An unseated non-host, non-co-host whose snapshot already matches the
      // roster (canPublish false, subscribe matching the audience rule) is the
      // common listener case — but a kept token from an earlier restore can
      // still carry canPublish:true on the live connection even though the
      // snapshot reads false (issue #572). The snapshot can't tell those
      // apart; the room's live speaker list can. Revoke if this identity
      // actually holds publish rights right now (fail safe if LiveKit can't be
      // reached).
      const speakers = await getRoomSpeakerIdentities(roomName);
      if (speakers === null || speakers.includes(identity)) {
        const revoked = await muteParticipant(roomName, identity, true, space.isLive);
        if (!revoked) {
          log.error('livekit.webhook.permission_revoke_failed', { spaceId: space.id, identity });
          return NextResponse.json({ error: 'permission_sync_failed' }, { status: 502 });
        }
      }
    }

    const role: ParticipantRole =
      isHost || coHost ? 'host' : canPublish || effectiveSeated ? 'speaker' : 'listener';
    await recordJoin({ spaceId: space.id, identity, role });
  } else {
    await recordLeave({ spaceId: space.id, identity });

    // A seated speaker's own connection carries canPublish — the host never
    // holds a StageSpeaker row (see stage.ts), so this is never true for them.
    const leftAsSpeaker =
      identity !== space.hostId && participant?.permission?.canPublish === true;

    // Scheduled shows before their start time are excluded, same as #429: a
    // host previewing one before its time should not end or destroy it.
    if (space.status !== SPACE_STATUS.SCHEDULED) {
      const roomName = roomNameForSpace(space.id);
      const summary = await getRoomParticipantSummary(roomName);
      if (summary && stageIsEmpty(summary)) {
        // The confirmation below can take ~10s, long enough for the host to
        // end this show and start a new one on the same space (the room name
        // is derived from the stable space id, not the show). Capture which
        // ShowSession is open now, while it's still live, and only act on the
        // live-show path if it's still the same one once the window elapses
        // — otherwise this stale confirmation would end a show it never
        // actually observed.
        const openSession = space.isLive ? await getOpenSession(space.id) : null;
        const sessionId = openSession?.id ?? null;
        runInBackground(
          (async () => {
            if (!(await roomStaysEmpty(roomName, stageIsEmpty))) return;
            // Re-read fresh state: the host (or a co-host) could have
            // rejoined and changed it during the confirmation window.
            const current = await getSpaceById(space.id);
            if (!current || current.status === SPACE_STATUS.SCHEDULED) {
              log.debug('livekit.webhook.auto_expire_skipped_stale', { spaceId: space.id, identity });
              return;
            }
            if (current.isLive) {
              const stillOpen = await getOpenSession(space.id);
              if (!stillOpen || stillOpen.id !== sessionId) {
                log.debug('livekit.webhook.auto_end_skipped_stale', { spaceId: space.id, identity });
                return;
              }
              // The seat stops counting against the stage cap once the
              // departure is confirmed over this same grace window, not
              // merely recorded: a reload inside it still finds the
              // StageSpeaker row and rejoins seated (issue #549).
              // endLiveShow's own clearStageForSpace clears every seat for
              // this space (including this one, gated on the same
              // still-open-session check above via sessionId) and revokes
              // each cleared identity's LiveKit grant; deleting this row
              // here first would drop it from that call's RETURNING list
              // and leave its grant unrevoked (security audit, issue #549).
              await endLiveShow(space.id, { did: space.hostId });
              await expireSpace(space.id);
              log.debug('livekit.webhook.auto_ended', { spaceId: space.id, identity });
            } else if (current.lastLiveAt !== null || current.sessionCount > 0) {
              if (leftAsSpeaker) {
                // Delete then revoke, same order as clearStageForSpace
                // (security audit, issue #549): a reconnect that restores
                // the grant between the occupancy read and this delete
                // passes its own post-grant re-check and is counted out of
                // the delete, so nothing here is left to revoke for it.
                const { count } = await prisma.stageSpeaker.deleteMany({
                  where: { spaceId: space.id, identity },
                });
                if (count > 0) {
                  await muteParticipant(roomName, identity, true, current.isLive);
                }
              }
              // Off air, but aired before: the replay stays, only the show
              // itself leaves the home page (issue #462).
              await expireSpace(space.id);
              log.debug('livekit.webhook.auto_expired', { spaceId: space.id, identity });
            } else {
              // Never aired: nobody else was ever going to hear it, so it
              // leaves with its last host, same as pressing "Close station"
              // instead of "Leave" (issue #429).
              await prisma.space.delete({ where: { id: space.id } });
              log.debug('livekit.webhook.auto_deleted', { spaceId: space.id, identity });
            }
          })(),
          'livekit.webhook.auto_expire'
        );
      }
    }
  }

  log.debug('livekit.webhook.recorded', { event: name, spaceId: space.id, identity });
  return NextResponse.json({ ok: true, event: name }, { status: 200 });
}
