// src/app/api/spaces/remove-listen-limited/route.ts
//
// POST /api/spaces/remove-listen-limited
//
// Backstop for the weekly listen limit (issue #480): remove any Free
// listener still in a live room more than five minutes past their 4
// hours this week, in case their own client never disconnected them.
// Called by the Worker's cron trigger (custom-worker.ts) every five
// minutes; outside callers get 403 (src/lib/cron.ts).
//
// Response: { removed: number }

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError } from '@/lib/api';
import { removeListenLimitedListeners } from '@/lib/listen-limit';
import { isCronRequest } from '@/lib/cron';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isCronRequest(request)) {
    return jsonError(403, 'forbidden');
  }
  try {
    const removed = await removeListenLimitedListeners();
    return NextResponse.json({ removed }, { status: 200 });
  } catch (err) {
    logger.error('spaces.remove_listen_limited.failed', { err });
    return jsonError(500, 'remove_listen_limited_failed', 'Failed to remove listen-limited listeners.');
  }
}
