// src/app/api/recordings/[id]/publish/route.ts
//
// POST /api/recordings/[id]/publish  { published: boolean }
//
// Host-only toggle that publishes (or unpublishes) a finished recording as
// a podcast episode. Published episodes appear in the host's RSS feed at
// /podcast/[handle]/feed.xml and can be fetched by anyone through
// /api/recordings/[id]/audio. A restricted show's (issue #331) recording
// can never be published (issue #679): unpublishing stays allowed, for a
// recording published before the show turned restricted.

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError, readJson, requireUser } from '@/lib/api';
import {
  getRecordingById,
  RecordingStateError,
  setRecordingPublished,
  toPublicRecording,
} from '@/lib/recording';
import { getSpaceById } from '@/lib/spaces';
import { isRestrictedAudience } from '@/lib/audience';
import { limitsFor } from '@/lib/plans';
import { PAID_FEATURE_MESSAGES, PLAN_REQUIRED } from '@/lib/paid-features';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;
  const { id } = await context.params;
  if (!id) {
    return jsonError(404, 'not_found');
  }

  const body = await readJson<{ published?: unknown }>(request);
  if (body instanceof NextResponse) return body;
  if (typeof body.published !== 'boolean') {
    return jsonError(400, 'validation_error', 'published must be a boolean.');
  }

  const recording = await getRecordingById(id);
  if (!recording) {
    return jsonError(404, 'not_found');
  }
  if (recording.hostDid !== user.did) {
    return jsonError(403, 'forbidden', 'Only the host can publish this recording.');
  }

  // Publishing (not unpublishing) needs Pro: a lapsed Pro host keeps their
  // already-published episodes in the feed, but can't add new ones until
  // they're back on Pro (issue #481).
  if (body.published) {
    const limits = await limitsFor(user.did);
    if (!limits.hasPodcastFeed) {
      return jsonError(403, PLAN_REQUIRED, PAID_FEATURE_MESSAGES.podcastPublish);
    }

    // A restricted show's guests agreed to speak to that audience, not to
    // a public podcast (issue #679): publishing is refused outright, not
    // offered as a separate "make public" step.
    const space = await getSpaceById(recording.spaceId);
    if (space && isRestrictedAudience(space.audience)) {
      return jsonError(403, 'forbidden', 'Restricted shows cannot be published as a podcast episode.');
    }
  }

  try {
    const updated = await setRecordingPublished(id, body.published);
    if (!updated) {
      return jsonError(404, 'not_found');
    }
    logger.info('recording.publish', { id, published: body.published, did: user.did });
    return NextResponse.json({ recording: toPublicRecording(updated) }, { status: 200 });
  } catch (err) {
    if (err instanceof RecordingStateError) {
      return jsonError(409, err.code, err.message);
    }
    logger.error('recording.publish.failed', { err, id });
    return jsonError(500, 'publish_failed', 'Failed to update recording.');
  }
}
