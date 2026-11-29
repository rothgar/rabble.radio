// src/app/api/users/resync-follows/route.ts
//
// POST /api/users/resync-follows
//
// Daily Bluesky-follow resync (issue #240): re-fetch and reconcile the
// imported HostFollow rows for whichever users are most overdue. Called by
// the Worker's cron trigger (custom-worker.ts) every five minutes; outside
// callers get 403 (src/lib/cron.ts). The five-minute cadence and the
// per-tick batch together cover every account at least once a day.
//
// Response: { attempted: number, succeeded: number }

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError } from '@/lib/api';
import { resyncDueFollowImports } from '@/lib/follow-import';
import { isCronRequest } from '@/lib/cron';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isCronRequest(request)) {
    return jsonError(403, 'forbidden');
  }
  try {
    const { attempted, succeeded } = await resyncDueFollowImports();
    return NextResponse.json({ attempted, succeeded }, { status: 200 });
  } catch (err) {
    logger.error('follow_import.resync_route.failed', { err });
    return jsonError(500, 'resync_failed', 'Failed to run the follow resync.');
  }
}
