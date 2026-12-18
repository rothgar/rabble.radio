// DELETE /api/spaces/[id]/topics/[slug]
//
// The host records that they do not want an auto-classified topic label on
// their show (issue #1029). The slug is added to the show's exclusion list,
// persisted on the space, and the label stops appearing in stations, search
// and the host's own show card. Idempotent: repeating the call never adds
// the slug twice, and it re-attempts a retraction the labeler has not yet
// accepted instead of leaving it stuck.
//
// 401 if unauthenticated, 404 if the caller is not the show's host (a 403
// would tell a non-host that the show exists, issue #758), 400 for a slug
// that is not one of the fixed topic slugs.

import { NextResponse, type NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import { resolveSpaceForUser } from '@/lib/spaces';
import { jsonError, requireUser } from '@/lib/api';
import { TOPIC_SLUGS } from '@/lib/show-topics';
import { parseSlugList } from '@/lib/space-topics';
import { retractShowTopicLabels } from '@/lib/show-labels';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string; slug: string }> }
): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;
  const { id, slug } = await context.params;
  if (!id || !slug) {
    return jsonError(400, 'validation_error', 'Missing space id or topic slug.');
  }
  const resolved = await resolveSpaceForUser(id, user.did);
  if (!resolved || !resolved.isHost) {
    return jsonError(404, 'not_found');
  }
  if (!TOPIC_SLUGS.includes(slug)) {
    return jsonError(400, 'validation_error', 'Unknown topic slug.');
  }
  const current = parseSlugList(resolved.space.excludedTopics ?? null);
  const alreadyExcluded = current.includes(slug);
  if (!alreadyExcluded) {
    await prisma.space.update({
      where: { id: resolved.space.id },
      data: { excludedTopics: JSON.stringify([...current, slug]) },
    });
  }
  // Always attempt the retraction (issue #1067): it is a no-op when the label
  // is not outstanding, and it retries a retraction the labeler previously
  // rejected or timed out on, even when the slug was already excluded.
  // Best-effort: a labeler or DB hiccup must not fail the exclusion itself.
  await retractShowTopicLabels(resolved.space.hostId, resolved.space.id, [slug]).catch(
    (err) => logger.warn('space.topic_exclude.retract_failed', { err, spaceId: resolved.space.id })
  );
  return NextResponse.json({
    ok: true,
    excludedTopics: alreadyExcluded ? current : [...current, slug],
  });
}
