// src/app/api/spaces/[id]/active-speakers/route.ts
//
// POST /api/spaces/[id]/active-speakers
//
// Report the set of speakers currently on air in a live show (issue #1030).
// The room client calls this whenever the active-speaker set changes; the
// server appends a timestamped point to the recording's speaker timeline.
// After the show ends, the transcript's segments are aligned to that
// timeline so each segment can be attributed to the speaker who was on air
// while it was spoken (src/lib/transcription.ts).
//
// Body: { speakers: string[] } — the identities (DIDs) of the participants
// who were speaking when the report was sent. Empty array when nobody was
// speaking.
//
// Requires a signed-in session: the reporter must be a participant in the
// room, and the host (always signed in) is the guaranteed reporter. The
// space-access gate still applies, so a viewer who cannot access the show
// cannot report on it.

import { NextResponse, type NextRequest } from 'next/server';
import { resolveGatedSpace } from '@/lib/space-access';
import { jsonError, requireUser } from '@/lib/api';
import { findActiveRecordingForSpace, recordSpeakerTimelineEvent } from '@/lib/recording';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// A show has at most a handful of people on air at once; anything larger is
// not a real speaker set and is treated as a malformed/hostile report.
const MAX_SPEAKERS_PER_REPORT = 32;
const MAX_IDENTITY_LENGTH = 200;

/**
 * Parse and validate the report body. Returns the list of speaker
 * identities, or null when the body is malformed (not an array, an
 * over-long list, or an over-long / non-string identity).
 */
function parseSpeakers(body: unknown): string[] | null {
  if (!body || typeof body !== 'object') return null;
  const raw = (body as { speakers?: unknown }).speakers;
  if (!Array.isArray(raw)) return null;
  const speakers: string[] = [];
  for (const s of raw) {
    if (typeof s !== 'string' || s.length === 0 || s.length > MAX_IDENTITY_LENGTH) {
      return null;
    }
    speakers.push(s);
    if (speakers.length > MAX_SPEAKERS_PER_REPORT) return null;
  }
  return speakers;
}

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

  const { space, allowed } = await resolveGatedSpace(id, user.did);
  if (!space || !allowed) {
    return jsonError(404, 'not_found');
  }

  // Only a live (still-recording) show has a timeline to append to. A show
  // that has already ended is 'available', and a report for it is stale.
  const recording = await findActiveRecordingForSpace(space.id);
  if (!recording || recording.status !== 'starting') {
    return jsonError(404, 'no_active_recording');
  }

  const body = await request.json().catch(() => null);
  const speakers = parseSpeakers(body);
  if (speakers === null) {
    return jsonError(400, 'invalid_body');
  }

  await recordSpeakerTimelineEvent(recording.id, speakers);
  return NextResponse.json({ ok: true }, { status: 200 });
}
