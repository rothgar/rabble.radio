// src/app/api/labels/retry-retractions/route.ts
//
// POST /api/labels/retry-retractions
//
// Cron backstop for pending label retractions (issue #1077): re-drives every
// retraction the labeler has not yet accepted, so a retraction left pending by
// a deleted show or recording is completed once the labeler is reachable again
// instead of waiting for a later request that may never come. Called by the
// Worker's cron trigger (custom-worker.ts) every five minutes; outside callers
// get 403 (src/lib/cron.ts).
//
// Response: { retried: number }

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError } from '@/lib/api';
import { retryPendingRetractions } from '@/lib/show-labels';
import { isCronRequest } from '@/lib/cron';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isCronRequest(request)) {
    return jsonError(403, 'forbidden');
  }
  try {
    const retried = await retryPendingRetractions();
    return NextResponse.json({ retried }, { status: 200 });
  } catch (err) {
    logger.error('labels.retry_retractions.failed', { err });
    return jsonError(500, 'retry_retractions_failed', 'Failed to retry pending retractions.');
  }
}
