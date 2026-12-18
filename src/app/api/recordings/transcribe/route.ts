// src/app/api/recordings/transcribe/route.ts
//
// POST /api/recordings/transcribe  { recordingId: string }
//
// Transcribes a finished recording with a Workers AI Whisper model
// (issue #1025). Called only by the queue consumer (custom-worker.ts), which
// forwards each queued { kind: 'transcribe', recordingId } message here; the
// route is guarded by the same in-process token the cron sweeps use
// (src/lib/cron.ts), so outside callers get 403.
//
// The actual work is done by transcribeRecording, which re-checks the show's
// audience, reads the audio, runs the model, stores the transcript file next
// to the audio, and records its URL on the row. It never throws — a failure
// is recorded on the row, not surfaced here.

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError } from '@/lib/api';
import { isCronRequest } from '@/lib/cron';
import { getRecordingById } from '@/lib/recording';
import { transcribeRecording } from '@/lib/transcription';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isCronRequest(request)) {
    return jsonError(403, 'forbidden');
  }

  let body: { recordingId?: unknown } | null = null;
  try {
    body = (await request.json()) as { recordingId?: unknown };
  } catch {
    return jsonError(400, 'bad_request');
  }
  const recordingId = body?.recordingId;
  if (typeof recordingId !== 'string' || !recordingId) {
    return jsonError(400, 'bad_request');
  }

  const recording = await getRecordingById(recordingId);
  if (!recording) {
    return jsonError(404, 'not_found');
  }

  try {
    await transcribeRecording(recording);
    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (err) {
    // transcribeRecording catches its own failures; this is a last-resort guard.
    logger.error('recording.transcribe.failed', { err, recordingId });
    return jsonError(500, 'transcription_failed');
  }
}
