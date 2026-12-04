// src/app/api/livekit/webhook/route.ts
//
// POST /api/livekit/webhook
//
// Receives LiveKit server webhooks (configured under `webhook:` in the
// LiveKit server config) and turns participant_joined / participant_left
// events into presence records for show metrics. Events are authenticated
// with the LiveKit API key/secret via the SDK's WebhookReceiver; anything
// that fails verification gets a 401.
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
// Other event types are acknowledged and ignored.

import { NextResponse, type NextRequest } from 'next/server';
import { WebhookReceiver } from 'livekit-server-sdk';
import {
  getLiveKitConfig,
  getRoomParticipantSummary,
  LiveKitConfigError,
  muteParticipant,
  roomNameForSpace,
  spaceIdFromRoomName,
  type RoomParticipantSummary,
} from '@/lib/livekit';
import { getOpenSession, recordJoin, recordLeave, type ParticipantRole } from '@/lib/metrics';
import { expireSpace, getSpaceById, SPACE_STATUS } from '@/lib/spaces';
import { endLiveShow } from '@/lib/live';
import { isSpeaker } from '@/lib/stage';
import { createLogger, correlationIdFromRequest } from '@/lib/logger';
import { runInBackground } from '@/lib/background';
import { prisma } from '@/lib/db';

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
  permission?: { canPublish?: boolean } | null;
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
    const role: ParticipantRole =
      identity === space.hostId
        ? 'host'
        : participant?.permission?.canPublish
          ? 'speaker'
          : 'listener';
    await recordJoin({ spaceId: space.id, identity, role });

    // A speaker's minted JWT outlives their stage seat (livekit.ts's token
    // TTL; leave/remove only delete the StageSpeaker row and demote the
    // live connection, not the token itself) — so it can be kept and
    // reconnected on after leaving or being removed, bypassing the stage
    // cap entirely (security audit, issue #485). Revoke publish rights the
    // moment a non-host connection shows up carrying them without a
    // current seat; a legitimate speaker's own reconnect is unaffected
    // since their StageSpeaker row is still there.
    if (
      participant?.permission?.canPublish &&
      identity !== space.hostId &&
      !(await isSpeaker(space.id, identity))
    ) {
      await muteParticipant(roomName, identity, true, space.isLive);
      log.warn('livekit.webhook.revoked_stale_publish', { spaceId: space.id, identity });
    }
  } else {
    await recordLeave({ spaceId: space.id, identity });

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
              await endLiveShow(space.id, { did: space.hostId });
              await expireSpace(space.id);
              log.debug('livekit.webhook.auto_ended', { spaceId: space.id, identity });
            } else if (current.lastLiveAt !== null || current.sessionCount > 0) {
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
