// src/app/api/spaces/[id]/recording/route.ts
//
// GET  /api/spaces/[id]/recording -> return the latest recording for a
//                                   space if the caller is the host.
// POST /api/spaces/[id]/recording -> regenerate the signed download URL.
//
// 401 if unauthenticated, 404 if not the host or no space (a 403 would tell a
// viewer who fails the access gate that the show exists, issue #758).

import { NextResponse, type NextRequest } from 'next/server';
import { resolveSpaceForUser } from '@/lib/spaces';
import { jsonError, requireUser } from '@/lib/api';
import {
  getRecordingForSpace,
  refreshSignedUrl,
  toPublicRecording,
} from '@/lib/recording';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;
  const { id } = await context.params;
  if (!id) {
    return jsonError(404, 'not_found');
  }
  const resolved = await resolveSpaceForUser(id, user.did);
  if (!resolved) {
    return jsonError(404, 'not_found');
  }
  if (!resolved.isHost) {
    // 404, not 403: a viewer who fails the access gate must not be able to
    // tell the show exists (issue #758).
    return jsonError(404, 'not_found');
  }
  const recording = await getRecordingForSpace(resolved.space.id);
  return NextResponse.json(
    { recording: recording ? toPublicRecording(recording) : null },
    { status: 200 }
  );
}

export async function POST(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;
  const { id } = await context.params;
  if (!id) {
    return jsonError(404, 'not_found');
  }
  const resolved = await resolveSpaceForUser(id, user.did);
  if (!resolved) {
    return jsonError(404, 'not_found');
  }
  if (!resolved.isHost) {
    // 404, not 403: see the GET handler above (issue #758).
    return jsonError(404, 'not_found');
  }
  const recording = await getRecordingForSpace(resolved.space.id);
  if (!recording) {
    return jsonError(404, 'not_found', 'No recording exists for this show.');
  }
  if (recording.status !== 'available') {
    return jsonError(409, 'not_ready', `Recording is in status '${recording.status}'.`);
  }
  try {
    const refreshed = await refreshSignedUrl(recording.id);
    if (!refreshed) {
      return jsonError(500, 'refresh_failed');
    }
    return NextResponse.json(
      { downloadUrl: refreshed.downloadUrl },
      { status: 200 }
    );
  } catch (err) {
    logger.error('recording.refresh.failed', { err, id: recording.id });
    return jsonError(500, 'refresh_failed', 'Refresh failed.');
  }
}
