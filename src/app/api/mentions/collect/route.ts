// src/app/api/mentions/collect/route.ts
//
// POST /api/mentions/collect
//
// Bluesky mentions/replies watcher (issue #670) and site-link watcher
// (issue #671): store any new mention, reply or quote of the rabble.radio
// account, or post linking rabble.radio/rabble.rodeo, as a `BlueskyMention`
// row. Called by the Worker's cron trigger (custom-worker.ts) every five
// minutes; outside callers get 403 (src/lib/cron.ts). A no-op when
// ATPROTO_APP_PROFILE_PASSWORD isn't set, so the dev Worker never calls out.
//
// Response: { collected: number }

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError } from '@/lib/api';
import { collectBlueskyMentions } from '@/lib/bluesky-mentions';
import { isCronRequest } from '@/lib/cron';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isCronRequest(request)) {
    return jsonError(403, 'forbidden');
  }
  try {
    const { collected } = await collectBlueskyMentions();
    return NextResponse.json({ collected }, { status: 200 });
  } catch (err) {
    logger.error('mentions.collect_route.failed', { err });
    return jsonError(500, 'collect_failed', 'Failed to run the mentions watcher.');
  }
}
