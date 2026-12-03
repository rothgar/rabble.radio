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
// when the LiveKit room is created or torn down. Two exceptions, both
// reached only from participant_left: a live show with nobody left on
// stage (no publish-rights participants) is ended, same as the host
// calling that route; and a show that never went on air (issue #429) is
// deleted once its host is the last one out of the room, same as the host
// pressing "Close station" — nobody is coming back to a show that was
// never live and leaves no replay.
//
// Other event types are acknowledged and ignored.

import { NextResponse, type NextRequest } from 'next/server';
import { WebhookReceiver } from 'livekit-server-sdk';
import {
  getLiveKitConfig,
  getRoomParticipantSummary,
  LiveKitConfigError,
  roomNameForSpace,
  spaceIdFromRoomName,
  type RoomParticipantSummary,
} from '@/lib/livekit';
import { getOpenSession, recordJoin, recordLeave, type ParticipantRole } from '@/lib/metrics';
import { getSpaceById, SPACE_STATUS } from '@/lib/spaces';
import { endLiveShow } from '@/lib/live';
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

// No speaker left (the live-show path only cares about the stage).
const stageIsEmpty = (summary: RoomParticipantSummary) => summary.speakers === 0;
// Nobody at all left (the never-aired path: there's no stage to empty yet).
const roomIsEmpty = (summary: RoomParticipantSummary) => summary.speakers === 0 && summary.listeners === 0;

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
  } else {
    await recordLeave({ spaceId: space.id, identity });

    if (space.isLive) {
      const roomName = roomNameForSpace(space.id);
      const summary = await getRoomParticipantSummary(roomName);
      if (summary && stageIsEmpty(summary)) {
        // The confirmation below can take ~10s, long enough for the host to
        // end this show and start a new one on the same space (the room name
        // is derived from the stable space id, not the show). Capture which
        // ShowSession is open now, and only act if it's still the same one
        // once the window elapses — otherwise this stale confirmation would
        // end a show it never actually observed.
        const openSession = await getOpenSession(space.id);
        const sessionId = openSession?.id ?? null;
        runInBackground(
          (async () => {
            if (!(await roomStaysEmpty(roomName, stageIsEmpty))) return;
            const stillOpen = await getOpenSession(space.id);
            if (!stillOpen || stillOpen.id !== sessionId) {
              log.debug('livekit.webhook.auto_end_skipped_stale', { spaceId: space.id, identity });
              return;
            }
            await endLiveShow(space.id, { did: space.hostId });
            log.debug('livekit.webhook.auto_ended', { spaceId: space.id, identity });
          })(),
          'livekit.webhook.auto_end'
        );
      }
    } else if (
      identity === space.hostId &&
      space.lastLiveAt === null &&
      space.sessionCount === 0 &&
      space.status !== SPACE_STATUS.SCHEDULED
    ) {
      // The host left a show that never took the stage: nobody else was
      // ever going to hear it, so it leaves with them, same as pressing
      // "Close station" instead of "Leave". Scheduled shows are excluded —
      // a host previewing one before its time should not destroy it; a
      // scheduled show that passes its window unaired is the cron sweep's
      // job, not this one (issue #429).
      const roomName = roomNameForSpace(space.id);
      const summary = await getRoomParticipantSummary(roomName);
      if (summary && roomIsEmpty(summary)) {
        runInBackground(
          (async () => {
            if (!(await roomStaysEmpty(roomName, roomIsEmpty))) return;
            // The host could have rejoined and gone live during the
            // confirmation window: re-check before destroying the row.
            const current = await getSpaceById(space.id);
            if (!current || current.isLive || current.lastLiveAt !== null || current.sessionCount !== 0) {
              log.debug('livekit.webhook.auto_delete_skipped_stale', { spaceId: space.id, identity });
              return;
            }
            await prisma.space.delete({ where: { id: space.id } });
            log.debug('livekit.webhook.auto_deleted', { spaceId: space.id, identity });
          })(),
          'livekit.webhook.auto_delete'
        );
      }
    }
  }

  log.debug('livekit.webhook.recorded', { event: name, spaceId: space.id, identity });
  return NextResponse.json({ ok: true, event: name }, { status: 200 });
}
