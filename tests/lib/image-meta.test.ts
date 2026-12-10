// tests/lib/image-meta.test.ts
//
// imageMeta sniffs a PNG/JPEG's type and dimensions straight off the bytes
// (no decoding dependency). These fixtures are hand-built byte buffers, so the
// test pins the exact header layout the parser relies on.

import { describe, it, expect } from 'vitest';
import { imageMeta } from '@/lib/image-meta';

/** Build a minimal but well-formed-enough PNG: 8-byte signature + IHDR chunk. */
function png(width: number, height: number): Uint8Array {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0); // PNG signature
  b.set([0x00, 0x00, 0x00, 0x0d], 8); // IHDR chunk length (13)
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

/** Build a minimal JPEG: SOI + a SOF0 marker carrying height/width. */
function jpeg(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xc0, // SOF0 marker
    0x00, 0x11, // segment length (not validated by the parser)
    0x08, // precision
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
  ]);
}

describe('imageMeta', () => {
  it('reads a square PNG', () => {
    expect(imageMeta(png(1400, 1400))).toEqual({ type: 'png', width: 1400, height: 1400 });
  });

  it('reads a JPEG and reports its real (non-square) dimensions', () => {
    expect(imageMeta(jpeg(2000, 1500))).toEqual({ type: 'jpeg', width: 2000, height: 1500 });
  });

  it('reports a non-square PNG as-is (squareness is the caller’s job)', () => {
    expect(imageMeta(png(1000, 500))).toEqual({ type: 'png', width: 1000, height: 500 });
  });

  it('reads a 1399px PNG — just under the 1400px minimum', () => {
    expect(imageMeta(png(1399, 1399))).toEqual({ type: 'png', width: 1399, height: 1399 });
  });

  it('reads a 3001px PNG — just over the 3000px maximum', () => {
    expect(imageMeta(png(3001, 3001))).toEqual({ type: 'png', width: 3001, height: 3001 });
  });

  it('returns null for a truncated PNG (fewer than 24 bytes)', () => {
    expect(imageMeta(png(1400, 1400).slice(0, 20))).toBeNull();
  });

  it('returns null when the first PNG chunk is not IHDR (lying/corrupt file)', () => {
    const b = png(1400, 1400);
    b[12] = 0x58; // corrupt the "I" of "IHDR"
    expect(imageMeta(b)).toBeNull();
  });

  it('returns null for a JPEG whose SOF is truncated', () => {
    // SOI + SOF0 marker but no room for the height/width fields.
    expect(imageMeta(jpeg(1400, 1400).slice(0, 7))).toBeNull();
  });

  it('returns null for a foreign format (GIF)', () => {
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]); // "GIF89a"
    expect(imageMeta(gif)).toBeNull();
  });
});
