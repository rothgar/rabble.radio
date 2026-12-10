// src/app/api/subscriptions/play/verify/prune/route.ts
//
// POST /api/subscriptions/play/verify/prune
//
// Retention sweep for PlayVerifyCall and PlayVerifyFailure: a row is only
// meaningful inside the back-off window, so the sweep drops rows older than
// that and each table stays at the size of the back-off window's traffic.
// Called by the Worker's cron trigger (custom-worker.ts) every five minutes;
// outside callers get 403 (src/lib/cron.ts).
//
// Response: { pruned: number }

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError } from '@/lib/api';
import { pruneOldPlayVerifyCalls } from '@/lib/play-verify-limit';
import { isCronRequest } from '@/lib/cron';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isCronRequest(request)) {
    return jsonError(403, 'forbidden');
  }
  try {
    const pruned = await pruneOldPlayVerifyCalls();
    return NextResponse.json({ pruned }, { status: 200 });
  } catch (err) {
    logger.error('play_verify_calls.prune.failed', { err });
    return jsonError(500, 'prune_failed', 'Failed to prune play verify calls.');
  }
}
