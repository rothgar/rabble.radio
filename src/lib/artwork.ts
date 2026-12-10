// src/lib/artwork.ts
//
// Serves a show's uploaded album art (issue #857) from the recordings R2
// bucket, under `artwork/<spaceId>/<hash>.<ext>`. The key is content-addressed
// (the hash is the SHA-256 of the bytes), so a replaced image gets a new key
// and a stale one can never be served; the URL is therefore safe to cache
// forever (`immutable`).
//
// Two entry points share serveArtwork(): custom-worker.ts answers /artwork/*
// before Next.js (since Next 16.4.6 every route-handler Response loses its
// content-length, same reason as src/lib/downloads.ts and src/lib/music.ts),
// and src/app/artwork/[id]/[file]/route.ts keeps `next dev` and the tests
// working.
//
// The path is matched by a strict regex rather than a database lookup, so the
// fast path can be answered ahead of Next.js and no recording, build or music
// object is reachable through it: only the `artwork/` prefix, a cuid-shaped id,
// 32 hex digits and one of two extensions get through.

import { withR2Timeout, R2TimeoutError } from '@/lib/r2-timeout';

/** Minimal shape of the R2 binding, kept local to avoid the Workers globals. */
export interface ArtworkR2ObjectLike {
  body: ReadableStream;
  size: number;
  httpEtag: string;
}
export interface ArtworkR2BucketLike {
  get(key: string): Promise<ArtworkR2ObjectLike | null>;
  head(key: string): Promise<{ size: number } | null>;
}

export interface ArtworkTarget {
  spaceId: string;
  /** `<32-hex>.<png|jpg>` — the object's key suffix after the space id. */
  file: string;
}

/**
 * Parse an /artwork/<spaceId>/<hash>.<ext> path. Returns null for anything
 * that is not exactly one cuid-shaped id plus a 32-hex-digest file with a
 * png/jpg extension — so no traversal, no recording/build/music key, and no
 * guessable-but-unrelated object can be reached through this path.
 */
export function artworkFromPath(pathname: string): ArtworkTarget | null {
  const m = /^\/artwork\/([a-z0-9]{8,64})\/([0-9a-f]{32}\.(?:png|jpg))$/.exec(pathname);
  return m ? { spaceId: m[1], file: m[2] } : null;
}

/**
 * Build the response for one uploaded cover. 404 for a missing object, 503
 * without the bucket, 504 when R2 stalls. HEAD gets the same headers and no
 * body, so the size is visible without a transfer.
 */
export async function serveArtwork(
  spaceId: string,
  file: string,
  method: string,
  bucket: ArtworkR2BucketLike | undefined
): Promise<Response> {
  const contentType = file.endsWith('.png') ? 'image/png' : 'image/jpeg';
  if (!bucket) return Response.json({ error: 'storage_unavailable' }, { status: 503 });
  const key = `artwork/${spaceId}/${file}`;

  // head() and get() share one timeout budget: two independent timeouts would
  // let a request that stalls on both take 2x R2_TIMEOUT_MS (see music.ts).
  let head: { size: number } | null;
  let object: ArtworkR2ObjectLike | null;
  try {
    ({ head, object } = await withR2Timeout(
      (async () => {
        const h = await bucket.head(key);
        if (!h) return { head: null, object: null };
        const o = await bucket.get(key);
        return { head: h, object: o };
      })(),
      'artwork.r2_timeout',
      { spaceId, file }
    ));
  } catch (err) {
    if (err instanceof R2TimeoutError) {
      return Response.json({ error: 'storage_timeout' }, { status: 504 });
    }
    throw err;
  }
  if (!head || !object) return Response.json({ error: 'not_found' }, { status: 404 });

  const headers: Record<string, string> = {
    'content-type': contentType,
    'content-length': String(head.size),
    // Content-addressed: the bytes for this URL never change, so cache forever.
    'cache-control': 'public, max-age=31536000, immutable',
    etag: object.httpEtag,
  };
  if (method === 'HEAD') {
    // Drop the stream so it is not left open.
    void object.body.cancel().catch(() => undefined);
    return new Response(null, { status: 200, headers });
  }
  return new Response(object.body, { status: 200, headers });
}
