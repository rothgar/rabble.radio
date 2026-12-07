// src/app/api/recordings/[id]/route.ts
//
// DELETE /api/recordings/[id]
//
// Host-only: removes one recording (its S3 object and DB row). A published
// recording leaves the host's podcast feed immediately, since the feed is
// built from Recording rows.

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError, requireUser } from '@/lib/api';
import { deleteRecording, getRecordingById, RecordingStateError } from '@/lib/recording';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;
  const { id } = await context.params;
  if (!id) {
    return jsonError(404, 'not_found');
  }

  const recording = await getRecordingById(id);
  if (!recording) {
    return jsonError(404, 'not_found');
  }
  if (recording.hostDid !== user.did) {
    return jsonError(403, 'forbidden', 'Only the host can delete this recording.');
  }

  try {
    await deleteRecording(id);
    logger.info('recording.delete', { id, did: user.did });
    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (err) {
    if (err instanceof RecordingStateError) {
      return jsonError(409, err.code, err.message);
    }
    logger.error('recording.delete.failed', { err, id });
    return jsonError(500, 'delete_failed', 'Failed to delete recording.');
  }
}
