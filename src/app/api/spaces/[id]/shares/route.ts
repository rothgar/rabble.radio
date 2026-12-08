// src/app/api/spaces/[id]/shares/route.ts
//
// POST /api/spaces/[id]/shares
//
// Record a share tap: the owner's decision on issue #458 is every tap of
// Share on Bluesky or Copy link counts, cumulative for the life of the show,
// with no dedupe — so unlike reactions this needs no signed-in session, and
// an anonymous listener's tap counts the same as anyone else's. The tap is
// buffered in memory and the space's `shareCount` metric and its ShowShare
// row are written to D1 in a batch later (src/lib/share-buffer.ts), the
// same batching reactions use to avoid queuing one D1 round trip per tap
// behind the single connection (issue #73).
//
// A restricted show (issue #331) still stays unreadable to anyone who isn't
// its host and doesn't clear the join route's own audience gate — the same
// check GET /api/spaces/[id] applies, because this route is also a read of
// a Space by id/slug (REVIEW.md: "Any future read of a Space by id/slug ...
// needs this same check"). Without it an anonymous POST would both inflate
// the counter of a show the caller can't see and answer 200 where GET
// answers 404, turning the id into an existence oracle.
//
// Body (optional): { kind?: 'intent' | 'copy_link' }
//
// Response: { shareCount: number } — an estimate, not a fresh read: see
// src/lib/share-buffer.ts.
//   or an error envelope on failure.

import { NextResponse, type NextRequest } from 'next/server';
import { resolveSpace } from '@/lib/spaces';
import { canAccessSpace } from '@/lib/space-access';
import { jsonError } from '@/lib/api';
import { bufferShare } from '@/lib/share-buffer';
import { getCurrentUser } from '@/lib/session';

const SHARE_KINDS = ['intent', 'copy_link'] as const;
const DEFAULT_KIND = 'intent';

function pickKind(body: unknown): string {
  if (body && typeof body === 'object' && typeof (body as { kind?: unknown }).kind === 'string') {
    const kind = (body as { kind: string }).kind;
    if ((SHARE_KINDS as readonly string[]).includes(kind)) return kind;
  }
  return DEFAULT_KIND;
}

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id } = await context.params;
  if (!id) {
    return jsonError(404, 'not_found');
  }

  const space = await resolveSpace(id);
  if (!space) {
    return jsonError(404, 'not_found');
  }

  // A restricted show stays unreadable (and its share count un-inflatable) to
  // anyone who isn't its host and doesn't clear the audience gate, and a
  // listener the host blocked is refused even on a public show (issue #722) —
  // the same shared gate every id/slug route answers 404 with.
  let viewer: { did: string } | null = null;
  try {
    viewer = (await getCurrentUser()) ?? null;
  } catch {
    viewer = null;
  }
  if (!(await canAccessSpace(space, viewer?.did ?? null))) {
    return jsonError(404, 'not_found');
  }

  const kind = pickKind(await request.json().catch(() => null));
  const shareCount = await bufferShare({ spaceId: space.id, kind });

  return NextResponse.json({ shareCount }, { status: 200 });
}
