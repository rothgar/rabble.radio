// src/app/api/spaces/end-overlong/route.ts
//
// POST /api/spaces/end-overlong
//
// Backstop for the duration cap (issue #476): end any live show whose host
// has a `maxShowMinutes` cap and has run past it, in case the host's own
// client never checked in. Called by the Worker's cron trigger
// (custom-worker.ts) every five minutes; outside callers get 403
// (src/lib/cron.ts).
//
// Response: { ended: number }

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError } from '@/lib/api';
import { endOverlongShows } from '@/lib/live';
import { isCronRequest } from '@/lib/cron';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isCronRequest(request)) {
    return jsonError(403, 'forbidden');
  }
  try {
    const ended = await endOverlongShows();
    return NextResponse.json({ ended }, { status: 200 });
  } catch (err) {
    logger.error('spaces.end_overlong.failed', { err });
    return jsonError(500, 'end_overlong_failed', 'Failed to end overlong shows.');
  }
}
