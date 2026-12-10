// src/lib/image-meta.ts
//
// Read a PNG's or JPEG's intrinsic dimensions and type straight off the bytes,
// with no image-decoding dependency (a Worker has no image pipeline, and we
// only need the header, not the pixels). Used to validate an uploaded album
// cover (issue #857): it must be a square PNG or JPEG.
//
// This sniffs the *bytes*, never the request's declared content-type, so a
// client that lies about its Content-Type is caught: the returned `type` is
// what the bytes actually are, and the caller compares it to what was declared.

export interface ImageMeta {
  /** What the bytes actually are, sniffed from the magic bytes. */
  type: 'png' | 'jpeg';
  width: number;
  height: number;
}

// PNG signature: 89 50 4E 47 0D 0A 1A 0A.
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function isPng(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

/**
 * Read a PNG's width and height from its IHDR chunk, which is always the first
 * chunk after the 8-byte signature. Returns null when the bytes are not a
 * well-formed-enough PNG to trust (truncated, or the first chunk isn't IHDR).
 */
function pngMeta(bytes: Uint8Array): { width: number; height: number } | null {
  // Signature (8) + IHDR length (4) + "IHDR" (4) + width (4) + height (4).
  if (bytes.length < 24) return null;
  // The first chunk must be IHDR; its four ASCII tag bytes sit at 12..15.
  if (
    bytes[12] !== 0x49 || // 'I'
    bytes[13] !== 0x48 || // 'H'
    bytes[14] !== 0x44 || // 'D'
    bytes[15] !== 0x52 // 'R'
  ) {
    return null;
  }
  // Big-endian 32-bit unsigned reads, assembled by multiplication so a high
  // bit never flips the sign the way a `<< 24` would.
  const width =
    bytes[16] * 0x1000000 + bytes[17] * 0x10000 + bytes[18] * 0x100 + bytes[19];
  const height =
    bytes[20] * 0x1000000 + bytes[21] * 0x10000 + bytes[22] * 0x100 + bytes[23];
  return { width, height };
}

/**
 * Read a JPEG's width and height from its first SOFn (start of frame) marker.
 * SOFn markers are 0xC0–0xCF except 0xC4 (DHT), 0xC8 (JPG) and 0xCC (DAC),
 * which carry no image dimensions. Returns null when no SOFn is found.
 */
function jpegMeta(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i + 1 < bytes.length) {
    if (bytes[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = bytes[i + 1];
    // Standalone markers carry no length field and no payload.
    if (
      marker === 0xd8 ||
      marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd9)
    ) {
      i += 2;
      continue;
    }
    if (marker === 0xd9) break; // end of image
    const isSofn =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;
    if (isSofn) {
      // SOFn layout after the marker: length (2), precision (1), height (2),
      // width (2). So height/width sit 5 and 7 bytes past the marker byte.
      if (i + 8 >= bytes.length) return null;
      return {
        height: (bytes[i + 5] << 8) | bytes[i + 6],
        width: (bytes[i + 7] << 8) | bytes[i + 8],
      };
    }
    // Skip this segment: its 2-byte length counts the length field itself.
    const length = (bytes[i + 2] << 8) | bytes[i + 3];
    if (length < 2) return null; // malformed; don't trust it
    i += 2 + length;
  }
  return null;
}

/**
 * Sniff a PNG or JPEG's type and dimensions from its bytes. Returns null for
 * anything that isn't a well-formed-enough PNG or JPEG (truncated, a different
 * format, or a file that claims to be one of these but isn't).
 */
export function imageMeta(bytes: Uint8Array): ImageMeta | null {
  if (isPng(bytes)) {
    const dims = pngMeta(bytes);
    if (dims) return { type: 'png', ...dims };
    return null;
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    const dims = jpegMeta(bytes);
    if (dims) return { type: 'jpeg', ...dims };
    return null;
  }
  return null;
}
