// src/app/api/spaces/[id]/artwork/route.ts
//
// PUT    — upload (or replace) this show's album art. The image is the raw
//          request body (not multipart: there is exactly one part), and the
//          Content-Type must name what the bytes actually are.
// DELETE — remove the show's album art, falling back to the generated cover.
//
// Both are owner-only. Uploading is also Pro-gated (issue #857): customising a
// feed is a paid feature, and a lapsed Pro host keeps their art serving but
// can't change it. The art is stored content-addressed in the recordings R2
// bucket under `artwork/<spaceId>/<sha256-32>.<ext>`, so a replaced image gets
// a new key and a stale one can never be served.

import { NextResponse, type NextRequest } from 'next/server';
import { createHash } from 'node:crypto';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import { jsonError, requireUser } from '@/lib/api';
import { defaultPublicOrigin, resolveSpaceForUser } from '@/lib/spaces';
import { isRestrictedAudience } from '@/lib/audience';
import { publishShowRecord } from '@/lib/show-records';
import { imageMeta } from '@/lib/image-meta';
import { limitsFor } from '@/lib/plans';
import { PAID_FEATURE_MESSAGES, PLAN_REQUIRED } from '@/lib/paid-features';
import { prisma } from '@/lib/db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const MAX_ARTWORK_BYTES = 5 * 1024 * 1024; // 5 MB
const MIN_SIDE = 1400;
const MAX_SIDE = 3000;

/** The slice of the R2 binding this route uses. */
interface ArtworkBucket {
  put(key: string, value: ArrayBuffer, options?: Record<string, unknown>): Promise<unknown>;
  delete(key: string): Promise<void>;
}

function getArtworkBucket(): ArtworkBucket | undefined {
  const { env } = getCloudflareContext();
  return (env as { RECORDINGS?: ArtworkBucket }).RECORDINGS;
}

function validationError(message: string): NextResponse {
  return NextResponse.json({ error: 'validation_error', message }, { status: 400 });
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;
  const { id } = await context.params;
  if (!id) return jsonError(404, 'not_found');

  const resolved = await resolveSpaceForUser(id, user.did);
  // 404, not 403/404-by-plan: a non-owner must not learn the show exists.
  if (!resolved || !resolved.isHost) {
    return jsonError(404, 'not_found');
  }
  // Uploading art is a paid customisation (issue #857).
  const canCustomize = await limitsFor(user.did)
    .then((l) => l.hasPodcastFeed)
    .catch(() => false);
  if (!canCustomize) {
    return jsonError(403, PLAN_REQUIRED, PAID_FEATURE_MESSAGES.podcastPublish);
  }

  const declaredType = (request.headers.get('content-type') ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();

  // Reject on the declared length before buffering: a lying/missing header
  // still gets caught by the byte-length check below, but this avoids
  // holding a large body in memory just to then throw it away.
  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_ARTWORK_BYTES) {
    return validationError('Image must be 5 MB or smaller.');
  }

  const buffer = await request.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  if (bytes.byteLength > MAX_ARTWORK_BYTES) {
    return validationError('Image must be 5 MB or smaller.');
  }
  const meta = imageMeta(bytes);
  if (!meta) {
    return validationError('Image must be a PNG or JPEG.');
  }
  // The declared type must match what the bytes actually are: a client that
  // labels a JPEG as a PNG (or vice versa) is lying about its own upload.
  const declaredPng = declaredType === 'image/png';
  const declaredJpeg = declaredType === 'image/jpeg';
  if ((meta.type === 'png' && !declaredPng) || (meta.type === 'jpeg' && !declaredJpeg)) {
    return validationError('Content-Type does not match the image data.');
  }
  if (meta.width !== meta.height) {
    return validationError('Album art must be a square image.');
  }
  if (meta.width < MIN_SIDE || meta.width > MAX_SIDE) {
    return validationError(
      `Album art must be between ${MIN_SIDE} and ${MAX_SIDE} pixels on a side.`
    );
  }

  const bucket = getArtworkBucket();
  if (!bucket) {
    return jsonError(503, 'storage_unavailable');
  }

  // Content-addressed: the key is the hash of the bytes, so an identical
  // re-upload is a no-op and a changed image always lands on a fresh key.
  const digest = createHash('sha256').update(bytes).digest('hex');
  const ext = meta.type === 'png' ? 'png' : 'jpg';
  const key = `artwork/${resolved.space.id}/${digest.slice(0, 32)}.${ext}`;

  await bucket.put(key, buffer);

  const previousKey = resolved.space.podcastArtKey ?? null;
  await prisma.space.update({
    where: { id: resolved.space.id },
    data: {
      podcastArtKey: key,
      podcastArtWidth: meta.width,
      podcastArtHeight: meta.height,
    },
  });
  // Best-effort: free the object a replaced image leaves behind. A failure
  // here is harmless — the key is content-addressed and unreferenced.
  if (previousKey && previousKey !== key) {
    await bucket.delete(previousKey).catch(() => undefined);
  }

  // Keep the show's public `radio.rabble.show` record's icon in step with the
  // new art (issue #978). A restricted show has no such record — publishing
  // one would leak its metadata to anyone who can read the host's repo
  // (issue #331) — so it is skipped.
  if (!isRestrictedAudience(resolved.space.audience)) {
    await publishShowRecord({
      hostDid: resolved.space.hostId,
      spaceId: resolved.space.id,
      name: resolved.space.title,
      description: resolved.space.description,
      url: `${defaultPublicOrigin()}/show/${resolved.space.id}`,
      createdAt: resolved.space.createdAt.toISOString(),
      artKey: key,
    });
  }

  return NextResponse.json(
    {
      ok: true,
      artUrl: `/artwork/${resolved.space.id}/${digest.slice(0, 32)}.${ext}`,
      width: meta.width,
      height: meta.height,
    },
    { status: 200 }
  );
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;
  const { id } = await context.params;
  if (!id) return jsonError(404, 'not_found');

  const resolved = await resolveSpaceForUser(id, user.did);
  if (!resolved || !resolved.isHost) {
    return jsonError(404, 'not_found');
  }
  const { space } = resolved;
  if (space.podcastArtKey) {
    const bucket = getArtworkBucket();
    // Best-effort: a failed object delete must not block clearing the row.
    if (bucket) await bucket.delete(space.podcastArtKey).catch(() => undefined);
    await prisma.space.update({
      where: { id: space.id },
      data: { podcastArtKey: null, podcastArtWidth: null, podcastArtHeight: null },
    });
    // Drop the icon from the show's public `radio.rabble.show` record to match
    // (issue #978); skipped for a restricted show, which has no such record.
    if (!isRestrictedAudience(space.audience)) {
      await publishShowRecord({
        hostDid: space.hostId,
        spaceId: space.id,
        name: space.title,
        description: space.description,
        url: `${defaultPublicOrigin()}/show/${space.id}`,
        createdAt: space.createdAt.toISOString(),
        artKey: null,
      });
    }
  }
  return NextResponse.json({ ok: true }, { status: 200 });
}
