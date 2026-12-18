// src/app/api/recordings/transcription-retry/route.ts
//
// POST /api/recordings/transcription-retry
//
// Backstop for failed transcriptions (issue #1035): re-enqueue recordings whose
// transcription failed and never succeeded, so a transient Workers AI / storage
// fault does not leave a recording without a transcript forever. Called by the
// Worker's cron trigger (custom-worker.ts) every five minutes; outside callers
// get 403 (src/lib/cron.ts).
//
// Response: { retried: number }

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError } from '@/lib/api';
import { retryFailedTranscriptions } from '@/lib/transcription';
import { isCronRequest } from '@/lib/cron';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isCronRequest(request)) {
    return jsonError(403, 'forbidden');
  }
  try {
    const retried = await retryFailedTranscriptions();
    return NextResponse.json({ retried }, { status: 200 });
  } catch (err) {
    logger.error('recordings.transcription_retry.failed', { err });
    return jsonError(500, 'transcription_retry_failed', 'Failed to retry failed transcriptions.');
  }
}
