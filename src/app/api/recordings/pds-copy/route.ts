// src/app/api/recordings/pds-copy/route.ts
//
// POST /api/recordings/pds-copy  { recordingId: string }
//
// Streams a finished recording to its owner's PDS (issue #924). Called only by
// the PDS-copy queue consumer (custom-worker.ts), which forwards each queued
// recording id here; the route is guarded by the same in-process token the
// cron sweeps use (src/lib/cron.ts), so outside callers get 403.
//
// The actual copy is done by copyRecordingToPds, which re-checks the show's
// audience, size-gates against the PDS blob limit, streams the object straight
// from R2 to the PDS, and writes the shared + sidecar records. It never throws
// — a failure is recorded on the row, not surfaced here.

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError } from '@/lib/api';
import { isCronRequest } from '@/lib/cron';
import { getRecordingById } from '@/lib/recording';
import { copyRecordingToPds } from '@/lib/recording-pds';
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
    await copyRecordingToPds(recording);
    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (err) {
    // copyRecordingToPds catches its own failures; this is a last-resort guard.
    logger.error('recording.pds_copy.failed', { err, recordingId });
    return jsonError(500, 'copy_failed');
  }
}
