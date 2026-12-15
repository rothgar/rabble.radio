// src/app/api/episode-downloads/prune/route.ts
//
// POST /api/episode-downloads/prune
//
// Retention sweep for the episode-download dedup markers: drop the rows that
// have fallen out of their 24-hour window, so the table stays at roughly one
// day of (episode, client) pairs instead of growing forever. Called by the
// Worker's cron trigger (custom-worker.ts) every five minutes; outside callers
// get 403 (src/lib/cron.ts).
//
// Response: { pruned: number }

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError } from '@/lib/api';
import { pruneEpisodeDownloadDedup } from '@/lib/episode-downloads';
import { isCronRequest } from '@/lib/cron';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isCronRequest(request)) {
    return jsonError(403, 'forbidden');
  }
  try {
    const pruned = await pruneEpisodeDownloadDedup();
    return NextResponse.json({ pruned }, { status: 200 });
  } catch (err) {
    logger.error('episode_downloads.prune.failed', { err });
    return jsonError(500, 'prune_failed', 'Failed to prune episode download markers.');
  }
}
