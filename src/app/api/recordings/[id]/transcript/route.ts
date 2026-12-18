// src/app/api/recordings/[id]/transcript/route.ts
//
// GET /api/recordings/[id]/transcript
//
// Stable URL for a recording's transcript (issue #1025): the timestamped
// segment list stored next to the audio in the recordings bucket. The object
// store only issues short-lived signed URLs, so this route mints a fresh one
// and redirects — the same pattern as the audio route.
//
// `?format=vtt` serves the WebVTT rendering of the same segments (issue
// #1047); the default (no param, or any other value) serves the JSON document.
//
// Transcripts only exist for shows that were public when recorded (a
// restricted show is never transcribed), but the audience can tighten
// afterwards, so the same audience gate as the audio route applies: a
// restricted show's transcript is only reachable by its host and admitted
// members, and a listener the host blocked is refused.

import { NextResponse, type NextRequest } from 'next/server';
import { getSignedDownloadUrl } from '@/lib/storage';
import {
  getRecordingById,
  transcriptKeyFor,
  transcriptVttKeyFor,
} from '@/lib/recording';
import { getSpaceById } from '@/lib/spaces';
import { canJoinRestrictedSpace, isRestrictedAudience } from '@/lib/audience';
import { isBlocked } from '@/lib/stage';
import { getCurrentUser } from '@/lib/session';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Same lifetime as the audio route's signed URLs (src/lib/recording.ts).
const SIGNED_URL_TTL_SECONDS = 300;

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id } = await context.params;
  if (!id) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  const recording = await getRecordingById(id);
  if (!recording || recording.transcripts.length === 0) {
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
  // `?format=vtt` serves the WebVTT rendering; anything else (including no
  // param) serves the JSON document (issue #1047).
  const isVtt = request.nextUrl.searchParams.get('format') === 'vtt';
  const key = isVtt
    ? transcriptVttKeyFor(recording.s3Key)
    : transcriptKeyFor(recording.s3Key);
  try {
    const url = await getSignedDownloadUrl(
      key,
      SIGNED_URL_TTL_SECONDS,
      recording.s3Bucket
    );
    return NextResponse.redirect(url, { status: 302 });
  } catch (err) {
    logger.error('recording.transcript.sign_failed', { err, id });
    return NextResponse.json({ error: 'sign_failed' }, { status: 500 });
  }
}
