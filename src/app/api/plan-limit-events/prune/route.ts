// src/app/api/plan-limit-events/prune/route.ts
//
// POST /api/plan-limit-events/prune
//
// Retention sweep for PlanLimitEvent (issue #735): delete rows older than
// the dashboard's own rolling window, so the table doesn't grow forever.
// Called by the Worker's cron trigger (custom-worker.ts) every five
// minutes; outside callers get 403 (src/lib/cron.ts).
//
// Response: { pruned: number }

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError } from '@/lib/api';
import { pruneOldPlanLimitEvents } from '@/lib/plan-limit-events';
import { isCronRequest } from '@/lib/cron';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isCronRequest(request)) {
    return jsonError(403, 'forbidden');
  }
  try {
    const pruned = await pruneOldPlanLimitEvents();
    return NextResponse.json({ pruned }, { status: 200 });
  } catch (err) {
    logger.error('plan_limit_events.prune.failed', { err });
    return jsonError(500, 'prune_failed', 'Failed to prune plan-limit events.');
  }
}
