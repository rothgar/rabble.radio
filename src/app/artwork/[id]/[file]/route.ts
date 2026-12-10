// src/app/artwork/[id]/[file]/route.ts
//
// GET/HEAD /artwork/<spaceId>/<hash>.<ext> — a show's uploaded album art
// (issue #857), served from the recordings R2 bucket. In the deployed Worker,
// custom-worker.ts answers this path before Next.js (so the response keeps its
// content-length); this route is what `next dev` and the tests use. The
// serving logic and the strict path match live in src/lib/artwork.ts.

import type { NextRequest } from 'next/server';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import { serveArtwork, type ArtworkR2BucketLike } from '@/lib/artwork';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function handle(
  request: NextRequest,
  context: { params: Promise<{ id: string; file: string }> }
): Promise<Response> {
  const { id, file } = await context.params;
  const bucket = (getCloudflareContext().env as { RECORDINGS?: ArtworkR2BucketLike }).RECORDINGS;
  return serveArtwork(id, file, request.method, bucket);
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string; file: string }> }
): Promise<Response> {
  return handle(request, context);
}

// Next.js does not synthesize a HEAD handler from GET; without this, next dev
// 405s a HEAD request before it reaches serveArtwork's own HEAD branch.
export const HEAD = GET;
