// src/app/api/recordings/[id]/audio/route.ts
//
// GET /api/recordings/[id]/audio
//
// Stable URL for a recording's audio, used as the podcast enclosure and by
// the in-app "Replay" player. The object store only issues short-lived
// signed URLs, so this route mints a fresh one and redirects. An
// "available" recording of a public show is playable by anyone: finished
// shows are replayable from their page for the retention window, and
// publishing only controls the podcast feed. A restricted show's (issue
// #331) recording applies the same audience gate as GET /api/spaces/[id]
// (issue #679): the id is a cuid, so not guessable, but anyone admitted to
// the show could otherwise forward this link to people who weren't. A
// listener the host blocked (src/lib/stage.ts#isBlocked) is refused even
// if they'd otherwise clear that gate — the same as the join route (issue
// #687) — since blocking only drops them from the live room, not from the
// invite list or follow graph the gate checks.
// Recordings that are not ready are only described to their host.

import { NextResponse, type NextRequest } from 'next/server';
import { getCurrentUser } from '@/lib/session';
import { getRecordingById, signedUrlFor } from '@/lib/recording';
import { getSpaceById } from '@/lib/spaces';
import { canJoinRestrictedSpace, isRestrictedAudience } from '@/lib/audience';
import { isBlocked } from '@/lib/stage';
import { clientIpFromRequest, recordEpisodeDownload } from '@/lib/episode-downloads';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id } = await context.params;
  if (!id) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  const recording = await getRecordingById(id);
  if (!recording) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  if (recording.status !== 'available') {
    const user = await getCurrentUser();
    if (!user || user.did !== recording.hostDid) {
      return NextResponse.json({ error: 'not_found' }, { status: 404 });
    }
    return NextResponse.json(
      { error: 'not_ready', message: `Recording is in status '${recording.status}'.` },
      { status: 409 }
    );
  }
  const space = await getSpaceById(recording.spaceId);
  if (!space) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  if (isRestrictedAudience(space.audience)) {
    const user = await getCurrentUser();
    const isHost = user?.did === recording.hostDid;
    const blocked = !isHost && user !== null && (await isBlocked(space.id, user.did));
    const allowed =
      !blocked && (isHost || (user !== null && (await canJoinRestrictedSpace(space, user.did))));
    if (!allowed) {
      return NextResponse.json({ error: 'not_found' }, { status: 404 });
    }
  }
  // Count the download before redirecting: only published episodes are
  // counted, and a failure to count never blocks playback. Feed enclosures
  // carry ?src=feed so podcatcher fetches are counted apart from in-app
  // replays.
  if (recording.published) {
    try {
      await recordEpisodeDownload({
        recordingId: recording.id,
        ip: clientIpFromRequest(request),
        userAgent: request.headers.get('user-agent'),
        source: request.nextUrl.searchParams.get('src') === 'feed' ? 'feed' : 'app',
      });
    } catch (err) {
      logger.error('recording.audio.count_failed', { err, id });
    }
  }
  try {
    const url = await signedUrlFor(recording);
    return NextResponse.redirect(url, { status: 302 });
  } catch (err) {
    logger.error('recording.audio.sign_failed', { err, id });
    return NextResponse.json({ error: 'sign_failed' }, { status: 500 });
  }
}
