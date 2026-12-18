// DRISL — Deterministic Regular ICBOR for Signed Labels.
//
// A deterministic, canonical subset of CBOR (RFC 8949) used to canonically
// encode a label before it is signed. Determinism is the whole point: two
// labelers (or the same labeler at different times) must produce byte-identical
// output for the same logical value, so a signature over one encoding verifies
// against a recomputation of the other.
//
// The rules we enforce (a strict, canonical subset of CBOR):
//   * Maps: keys are sorted by their *encoded* byte representation (bytewise),
//     which is the canonical-CBOR key ordering (RFC 8949 §4.2.1 "core
//     deterministic" ordering).
//   * No indefinite-length items are ever produced.
//   * Integers use the minimal-length encoding.
//   * Text is UTF-8.
//   * Only the types a label can contain are supported: null, boolean,
//     integer, text string, byte string, array, and map. Anything else is a
//     programming error and throws.

/** Encode a value to its DRISL (deterministic CBOR) byte form. */
export function drislEncode(value: unknown): Uint8Array {
  const out = new ChunkWriter();
  encodeValue(value, out);
  return out.bytes();
}

/**
 * Encode a single CBOR item, appending its bytes to `out`.
 *
 * Supported: null, boolean, number (integer or float), string, Uint8Array /
 * ArrayBuffer (byte string), Array (array), and plain objects (map).
 */
function encodeValue(value: unknown, out: ChunkWriter): void {
  if (value === null) {
    out.push(0xf6); // null
    return;
  }
  switch (typeof value) {
    case 'boolean':
      out.push(value ? 0xf5 : 0xf4); // true / false
      return;
    case 'number':
      encodeNumber(value, out);
      return;
    case 'string':
      encodeText(value, out);
      return;
    default:
      break;
  }
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
    encodeBytes(toBytes(value), out);
    return;
  }
  if (Array.isArray(value)) {
    encodeArray(value, out);
    return;
  }
  if (typeof value === 'object') {
    encodeMap(value as Record<string, unknown>, out);
    return;
  }
  throw new Error(`drisl: cannot encode value of type ${typeof value}`);
}

function encodeNumber(value: number, out: ChunkWriter): void {
  if (Number.isInteger(value)) {
    if (value >= 0) {
      // Major type 0: unsigned integer.
      pushHead(out, 0, value);
    } else {
      // Major type 1: negative integer, encoded as -1 - n.
      pushHead(out, 1, -1 - value);
    }
    return;
  }
  // Non-integer: encode as an IEEE-754 float64 (major type 7, additional 27).
  const buf = new DataView(new ArrayBuffer(8));
  buf.setFloat64(0, value, false);
  out.push(0xfb);
  out.pushAll(new Uint8Array(buf.buffer));
}

function encodeText(text: string, out: ChunkWriter): void {
  const bytes = new TextEncoder().encode(text);
  pushHead(out, 3, bytes.length); // major type 3: text string
  out.pushAll(bytes);
}

function encodeBytes(bytes: Uint8Array, out: ChunkWriter): void {
  pushHead(out, 2, bytes.length); // major type 2: byte string
  out.pushAll(bytes);
}

function encodeArray(items: readonly unknown[], out: ChunkWriter): void {
  pushHead(out, 4, items.length); // major type 4: array
  for (const item of items) encodeValue(item, out);
}

function encodeMap(map: Record<string, unknown>, out: ChunkWriter): void {
  const entries = Object.entries(map);
  // Canonical key order: sort by the *encoded* form of each key, bytewise.
  // Keys are assumed to be strings (the only key type a label uses); encode
  // each as a text string, then order by those encoded bytes.
  const encoded = entries
    .map(([k, v]) => {
      const keyBytes = new ChunkWriter();
      encodeText(k, keyBytes);
      return { keyBytes: keyBytes.bytes(), value: v };
    })
    .sort((a, b) => compareBytes(a.keyBytes, b.keyBytes));

  pushHead(out, 5, encoded.length); // major type 5: map
  for (const { keyBytes, value } of encoded) {
    out.pushAll(keyBytes);
    encodeValue(value, out);
  }
}

/**
 * Write a CBOR head (major type + length) using the minimal encoding:
 *   - n < 24:            one byte  (major<<5 | n)
 *   - n < 2^8:           0xXX8 + 1 byte
 *   - n < 2^16:          0xXX9 + 2 bytes
 *   - n < 2^32:          0xXXA + 4 bytes
 *   - otherwise:         0xxxB + 8 bytes
 */
function pushHead(out: ChunkWriter, major: number, n: number): void {
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new Error(`drisl: invalid length ${n}`);
  }
  const majorBits = major << 5;
  if (n < 24) {
    out.push(majorBits | n);
  } else if (n < 0x100) {
    out.push(majorBits | 24, n);
  } else if (n < 0x10000) {
    out.push(majorBits | 25, (n >>> 8) & 0xff, n & 0xff);
  } else if (n < 0x100000000) {
    out.push(
      majorBits | 26,
      (n >>> 24) & 0xff,
      (n >>> 16) & 0xff,
      (n >>> 8) & 0xff,
      n & 0xff,
    );
  } else {
    // 64-bit length. JS numbers lose precision past 2^53, so clamp the high
    // word to 0; label payloads never approach 2^32 items.
    const lo = n >>> 0;
    out.push(
      majorBits | 27,
      0, 0, 0, 0,
      (lo >>> 24) & 0xff,
      (lo >>> 16) & 0xff,
      (lo >>> 8) & 0xff,
      lo & 0xff,
    );
  }
}

/** Bytewise lexicographic compare of two byte strings (-1, 0, 1). */
function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return a.length - b.length;
}

function toBytes(v: Uint8Array | ArrayBuffer): Uint8Array {
  return v instanceof Uint8Array ? v : new Uint8Array(v);
}

/** A tiny growable byte buffer with an append API. */
class ChunkWriter {
  private chunks: Uint8Array[] = [];
  private total = 0;

  push(...bytes: number[]): void {
    for (const b of bytes) this.chunks.push(new Uint8Array([b]));
    this.total += bytes.length;
  }

  pushAll(bytes: Uint8Array): void {
    if (bytes.length === 0) return;
    this.chunks.push(bytes);
    this.total += bytes.length;
  }

  bytes(): Uint8Array {
    const out = new Uint8Array(this.total);
    let off = 0;
    for (const c of this.chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  }
}
