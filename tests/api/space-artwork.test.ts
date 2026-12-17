// tests/api/space-artwork.test.ts
//
// PUT/DELETE /api/spaces/[id]/artwork: the owner uploads or clears their show's
// album art (issue #857). Uploading is Pro-gated; a lapsed Pro keeps their art
// serving but can no longer change it.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => {
  const bucket = { put: vi.fn(async () => ({})), delete: vi.fn(async () => {}) };
  return {
    getCurrentUser: vi.fn(),
    resolveSpaceForUser: vi.fn(),
    limitsFor: vi.fn(),
    prismaSpaceUpdate: vi.fn(async () => ({ count: 1 })),
    publishShowRecord: vi.fn(async () => ({ ok: true })),
    bucket,
    env: { RECORDINGS: undefined as unknown },
  };
});

vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/spaces', () => ({
  resolveSpaceForUser: m.resolveSpaceForUser,
  defaultPublicOrigin: () => 'https://rabble.invalid',
}));
vi.mock('@/lib/show-records', () => ({ publishShowRecord: m.publishShowRecord }));
vi.mock('@/lib/plans', async (importOriginal) => {
  // Keep the real module (PLAN_DISPLAY_NAMES etc.) and only stub limitsFor.
  const actual = await importOriginal<typeof import('@/lib/plans')>();
  return { ...actual, limitsFor: m.limitsFor };
});
vi.mock('@/lib/db', () => ({
  prisma: { space: { update: m.prismaSpaceUpdate } },
}));
vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => ({ env: m.env }),
}));

import { PUT, DELETE } from '@/app/api/spaces/[id]/artwork/route';

// --- byte fixtures -----------------------------------------------------------

function png(width: number, height: number): Uint8Array {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  b.set([0x00, 0x00, 0x00, 0x0d], 8);
  b.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  b[16] = (width >>> 24) & 0xff;
  b[17] = (width >>> 16) & 0xff;
  b[18] = (width >>> 8) & 0xff;
  b[19] = width & 0xff;
  b[20] = (height >>> 24) & 0xff;
  b[21] = (height >>> 16) & 0xff;
  b[22] = (height >>> 8) & 0xff;
  b[23] = height & 0xff;
  return b;
}

function put(
  bytes: Uint8Array,
  { contentType = 'image/png', id = 'sp1' } = {}
): NextRequest {
  return new NextRequest(`http://localhost/api/spaces/${id}/artwork`, {
    method: 'PUT',
    headers: { 'content-type': contentType },
    body: bytes as unknown as BodyInit,
  });
}

const ctx = { params: Promise.resolve({ id: 'sp1' }) };

function space(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sp1',
    podcastArtKey: null,
    podcastArtWidth: null,
    podcastArtHeight: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.getCurrentUser.mockResolvedValue({
    did: 'did:plc:host',
    handle: 'alice.bsky.social',
    displayName: null,
    locale: 'en',
  });
  m.resolveSpaceForUser.mockResolvedValue({ space: space(), isHost: true });
  m.limitsFor.mockResolvedValue({ hasPodcastFeed: true });
  m.env.RECORDINGS = m.bucket;
});

describe('PUT /api/spaces/[id]/artwork', () => {
  it('401s when signed out', async () => {
    m.getCurrentUser.mockResolvedValueOnce(null);
    const res = await PUT(put(png(1400, 1400)), ctx);
    expect(res.status).toBe(401);
  });

  it('404s for a non-owner so they cannot probe for the show', async () => {
    m.resolveSpaceForUser.mockResolvedValueOnce({ space: space(), isHost: false });
    const res = await PUT(put(png(1400, 1400)), ctx);
    expect(res.status).toBe(404);
    expect(m.bucket.put).not.toHaveBeenCalled();
  });

  it('404s for a co-host (a co-host is not the host)', async () => {
    m.getCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:cohost',
      handle: 'cohost.bsky.social',
      displayName: null,
      locale: 'en',
    });
    m.resolveSpaceForUser.mockResolvedValueOnce({ space: space(), isHost: false });
    const res = await PUT(put(png(1400, 1400)), ctx);
    expect(res.status).toBe(404);
  });

  it('404s when the space does not exist', async () => {
    m.resolveSpaceForUser.mockResolvedValueOnce(null);
    const res = await PUT(put(png(1400, 1400)), ctx);
    expect(res.status).toBe(404);
  });

  it('403s a Free-plan host with plan_required', async () => {
    m.limitsFor.mockResolvedValueOnce({ hasPodcastFeed: false });
    const res = await PUT(put(png(1400, 1400)), ctx);
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('plan_required');
    expect(m.bucket.put).not.toHaveBeenCalled();
  });

  it('stores a valid square PNG and reports its art URL', async () => {
    const res = await PUT(put(png(1400, 1400)), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; artUrl: string; width: number; height: number };
    expect(body.ok).toBe(true);
    expect(body.width).toBe(1400);
    expect(body.height).toBe(1400);
    expect(body.artUrl).toMatch(/^\/artwork\/sp1\/[0-9a-f]{32}\.png$/);
    expect(m.bucket.put).toHaveBeenCalledTimes(1);
    expect(m.prismaSpaceUpdate).toHaveBeenCalledWith({
      where: { id: 'sp1' },
      data: {
        podcastArtKey: expect.stringMatching(/^artwork\/sp1\/[0-9a-f]{32}\.png$/),
        podcastArtWidth: 1400,
        podcastArtHeight: 1400,
      },
    });
  });

  it('400s on an oversized declared Content-Length without reading the body', async () => {
    // A real NextRequest can't carry a Content-Length that disagrees with its
    // actual body (the fetch spec forbids setting it by hand), so this stubs
    // just the two members the route touches to prove the early-rejection
    // path never calls arrayBuffer() — the thing it exists to avoid.
    const arrayBuffer = vi.fn();
    const req = {
      headers: new Headers({ 'content-type': 'image/png', 'content-length': String(10 * 1024 * 1024) }),
      arrayBuffer,
    } as unknown as NextRequest;
    const res = await PUT(req, ctx);
    expect(res.status).toBe(400);
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(m.bucket.put).not.toHaveBeenCalled();
  });

  it('400s when the declared Content-Type does not match the bytes', async () => {
    // Bytes are a PNG but the client claims image/jpeg.
    const res = await PUT(put(png(1400, 1400), { contentType: 'image/jpeg' }), ctx);
    expect(res.status).toBe(400);
    expect(m.bucket.put).not.toHaveBeenCalled();
  });

  it('400s a non-square image', async () => {
    const res = await PUT(put(png(1000, 500)), ctx);
    expect(res.status).toBe(400);
    expect(m.bucket.put).not.toHaveBeenCalled();
  });

  it('400s an image below the 1400px minimum', async () => {
    const res = await PUT(put(png(1399, 1399)), ctx);
    expect(res.status).toBe(400);
    expect(m.bucket.put).not.toHaveBeenCalled();
  });

  it('400s an image above the 3000px maximum', async () => {
    const res = await PUT(put(png(3001, 3001)), ctx);
    expect(res.status).toBe(400);
    expect(m.bucket.put).not.toHaveBeenCalled();
  });

  it('400s bytes that are neither a PNG nor a JPEG', async () => {
    const res = await PUT(put(new Uint8Array([1, 2, 3, 4])), ctx);
    expect(res.status).toBe(400);
    expect(m.bucket.put).not.toHaveBeenCalled();
  });

  it('deletes the previous object when replacing the art', async () => {
    m.resolveSpaceForUser.mockResolvedValueOnce({
      space: space({ podcastArtKey: 'artwork/sp1/oldhash.png' }),
      isHost: true,
    });
    const res = await PUT(put(png(1400, 1400)), ctx);
    expect(res.status).toBe(200);
    expect(m.bucket.delete).toHaveBeenCalledWith('artwork/sp1/oldhash.png');
  });

  it('503s when the recordings bucket is not configured', async () => {
    m.env.RECORDINGS = undefined;
    const res = await PUT(put(png(1400, 1400)), ctx);
    expect(res.status).toBe(503);
  });

  it('republishes the show record with the new art for a public show', async () => {
    m.resolveSpaceForUser.mockResolvedValueOnce({
      space: space({
        audience: 'public',
        hostId: 'did:plc:host',
        title: 'My Show',
        description: 'A show',
        createdAt: new Date('2025-01-01T00:00:00Z'),
      }),
      isHost: true,
    });
    const res = await PUT(put(png(1400, 1400)), ctx);
    expect(res.status).toBe(200);
    expect(m.publishShowRecord).toHaveBeenCalledTimes(1);
    expect(m.publishShowRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        hostDid: 'did:plc:host',
        spaceId: 'sp1',
        name: 'My Show',
        artKey: expect.stringMatching(/^artwork\/sp1\/[0-9a-f]{32}\.png$/),
      })
    );
  });

  it('does not publish a record when a restricted show changes its art', async () => {
    m.resolveSpaceForUser.mockResolvedValueOnce({
      space: space({
        audience: 'followers',
        hostId: 'did:plc:host',
        title: 'My Show',
        createdAt: new Date('2025-01-01T00:00:00Z'),
      }),
      isHost: true,
    });
    const res = await PUT(put(png(1400, 1400)), ctx);
    expect(res.status).toBe(200);
    expect(m.publishShowRecord).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/spaces/[id]/artwork', () => {
  const del = () =>
    new NextRequest('http://localhost/api/spaces/sp1/artwork', { method: 'DELETE' });

  it('404s a non-owner', async () => {
    m.resolveSpaceForUser.mockResolvedValueOnce({ space: space(), isHost: false });
    const res = await DELETE(del(), ctx);
    expect(res.status).toBe(404);
  });

  it('clears the three art columns and removes the object', async () => {
    m.resolveSpaceForUser.mockResolvedValueOnce({
      space: space({ podcastArtKey: 'artwork/sp1/oldhash.png' }),
      isHost: true,
    });
    const res = await DELETE(del(), ctx);
    expect(res.status).toBe(200);
    expect(m.bucket.delete).toHaveBeenCalledWith('artwork/sp1/oldhash.png');
    expect(m.prismaSpaceUpdate).toHaveBeenCalledWith({
      where: { id: 'sp1' },
      data: { podcastArtKey: null, podcastArtWidth: null, podcastArtHeight: null },
    });
  });

  it('is a no-op on the store when no art is set', async () => {
    m.resolveSpaceForUser.mockResolvedValueOnce({ space: space(), isHost: true });
    const res = await DELETE(del(), ctx);
    expect(res.status).toBe(200);
    expect(m.bucket.delete).not.toHaveBeenCalled();
    expect(m.prismaSpaceUpdate).not.toHaveBeenCalled();
  });

  it('drops the icon from the show record when a public show clears its art', async () => {
    m.resolveSpaceForUser.mockResolvedValueOnce({
      space: space({
        audience: 'public',
        hostId: 'did:plc:host',
        title: 'My Show',
        podcastArtKey: 'artwork/sp1/oldhash.png',
        createdAt: new Date('2025-01-01T00:00:00Z'),
      }),
      isHost: true,
    });
    const res = await DELETE(del(), ctx);
    expect(res.status).toBe(200);
    expect(m.publishShowRecord).toHaveBeenCalledWith(
      expect.objectContaining({ hostDid: 'did:plc:host', spaceId: 'sp1', artKey: null })
    );
  });
});
