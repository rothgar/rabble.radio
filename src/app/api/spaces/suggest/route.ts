// src/app/api/spaces/suggest/route.ts
//
// POST /api/spaces/suggest
//
// One pass of the suggested-shows cycle (issue #1006): expire unclaimed
// suggested placeholders older than an hour, then top each language back up
// to three open suggestions. Called by the Worker's cron trigger
// (custom-worker.ts) every five minutes; outside callers get 403
// (src/lib/cron.ts).

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError } from '@/lib/api';
import { isCronRequest } from '@/lib/cron';
import { runSuggestionCycle } from '@/lib/suggested-shows';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isCronRequest(request)) {
    return jsonError(403, 'forbidden');
  }
  try {
    const result = await runSuggestionCycle();
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    logger.error('spaces.suggest.failed', { err });
    return jsonError(500, 'suggest_failed', 'Suggestion cycle failed.');
  }
}
