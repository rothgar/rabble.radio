// tests/lib/artwork.test.ts
//
// The album-art serving path (issue #857): artworkFromPath is the strict gate
// that decides which R2 keys the /artwork/* fast path may touch, and
// serveArtwork is what both the custom-worker fast path and the dev/test route
// call to stream one.

import { describe, it, expect, vi } from 'vitest';
import { artworkFromPath, serveArtwork } from '@/lib/artwork';

const FILE = '0123456789abcdef0123456789abcdef.png';
const KEY = `artwork/sp1/${FILE}`;

describe('artworkFromPath', () => {
  it('parses a well-formed png path', () => {
    expect(artworkFromPath(`/artwork/abc12345/${FILE}`)).toEqual({
      spaceId: 'abc12345',
      file: FILE,
    });
  });

  it('parses a .jpg path', () => {
    expect(
      artworkFromPath('/artwork/abc12345/0123456789abcdef0123456789abcdef.jpg')
    ).toEqual({ spaceId: 'abc12345', file: '0123456789abcdef0123456789abcdef.jpg' });
  });

  it('rejects a recording key', () => {
    expect(artworkFromPath('/recordings/egress123/segment.mp4')).toBeNull();
  });

  it('rejects a build key', () => {
    expect(artworkFromPath('/builds/abc12345/output.png')).toBeNull();
  });

  it('rejects a music key', () => {
    expect(artworkFromPath('/music/carefree.mp3')).toBeNull();
  });

  it('rejects a path traversal', () => {
    expect(artworkFromPath('/artwork/abc12345/../../etc/passwd.png')).toBeNull();
  });

  it('rejects a space id that is too short', () => {
    expect(artworkFromPath('/artwork/abc1234/0123456789abcdef0123456789abcdef.png')).toBeNull();
  });

  it('rejects a digest that is one hex digit too long', () => {
    // 33 hex chars: the regex anchors on exactly 32, so this must not match.
    expect(
      artworkFromPath('/artwork/abc12345/0123456789abcdef0123456789abcdef1.png')
    ).toBeNull();
  });

  it('rejects a digest with a non-hex character', () => {
    expect(
      artworkFromPath('/artwork/abc12345/gggg456789abcdef0123456789abcdef.png')
    ).toBeNull();
  });

  it('rejects an unsupported image extension', () => {
    expect(
      artworkFromPath('/artwork/abc12345/0123456789abcdef0123456789abcdef.gif')
    ).toBeNull();
  });
});

describe('serveArtwork', () => {
  it('503s when the R2 bucket is unavailable', async () => {
    const res = await serveArtwork('sp1', FILE, 'GET', undefined);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'storage_unavailable' });
  });

  it('404s when the object is missing', async () => {
    const bucket = { head: vi.fn(async () => null), get: vi.fn(async () => null) };
    const res = await serveArtwork('sp1', FILE, 'GET', bucket);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });

  it('serves the object with immutable caching on GET', async () => {
    const body = new ReadableStream();
    const bucket = {
      head: vi.fn(async () => ({ size: 1234 })),
      get: vi.fn(async () => ({ body, size: 1234, httpEtag: '"abc"' })),
    };
    const res = await serveArtwork('sp1', FILE, 'GET', bucket);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('content-length')).toBe('1234');
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(res.headers.get('etag')).toBe('"abc"');
    expect(bucket.get).toHaveBeenCalledWith(KEY);
    // A GET streams the body.
    expect(res.body).toBe(body);
  });

  it('serves a .jpg with a jpeg content type', async () => {
    const file = '0123456789abcdef0123456789abcdef.jpg';
    const bucket = {
      head: vi.fn(async () => ({ size: 10 })),
      get: vi.fn(async () => ({ body: new ReadableStream(), size: 10, httpEtag: '"e"' })),
    };
    const res = await serveArtwork('sp1', file, 'GET', bucket);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
  });

  it('answers HEAD with headers but no body', async () => {
    const bucket = {
      head: vi.fn(async () => ({ size: 1234 })),
      get: vi.fn(async () => ({
        body: new ReadableStream(),
        size: 1234,
        httpEtag: '"abc"',
      })),
    };
    const res = await serveArtwork('sp1', FILE, 'HEAD', bucket);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe('1234');
    expect(res.body).toBeNull();
  });

  // A lapsed Pro's art keeps serving: serveArtwork has no plan gate, so a
  // lapsed host's already-uploaded cover stays reachable even though they can
  // no longer upload a new one (the PUT route is the one that is plan-gated).
  it('serves without any plan check (a lapsed Pro’s art keeps serving)', async () => {
    const bucket = {
      head: vi.fn(async () => ({ size: 5 })),
      get: vi.fn(async () => ({ body: new ReadableStream(), size: 5, httpEtag: '"e"' })),
    };
    const res = await serveArtwork('sp1', FILE, 'GET', bucket);
    expect(res.status).toBe(200);
  });

  it('504s when R2 stalls past the timeout', async () => {
    vi.useFakeTimers();
    try {
      const bucket = {
        head: vi.fn(async (): Promise<{ size: number } | null> => {
          await new Promise(() => {}); // never settles
          return null;
        }),
        get: vi.fn(),
      };
      const pending = serveArtwork('sp1', FILE, 'GET', bucket);
      await vi.advanceTimersByTimeAsync(10_000);
      const res = await pending;
      expect(res.status).toBe(504);
      expect(await res.json()).toEqual({ error: 'storage_timeout' });
    } finally {
      vi.useRealTimers();
    }
  });
});
