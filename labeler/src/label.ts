// Label signing and verification.
//
// A label binds a value to an AT URI at a point in time. The signed payload is
// the DRISL (deterministic CBOR) encoding of exactly three fields:
//
//   { src: <AT URI the label applies to>, cts: <ISO-8601 timestamp>, val: <value> }
//
// The signature is an Ed25519 signature over the SHA-256 digest of that
// encoding (see issue #1027). Signing the digest rather than the raw bytes
// keeps the signed message a fixed 32 bytes regardless of label size.
//
// The labeler's identity is carried by the key itself: a verifier resolves the
// labeler's DID document to obtain the public key and checks the signature
// against it. There is therefore no separate "who signed this" field in the
// signed payload — the key *is* the identity.

import { drislEncode } from './cbor.js';
import { sign as edSign, verify as edVerify } from './ed25519.js';

/** The three fields that make up a signed label. */
export interface LabelPayload {
  /** AT URI the label applies to, e.g. `at://did:plc:…/app.bsky.feed.post/3a`. */
  src: string;
  /** Creation time, ISO-8601 (RFC 3339) UTC. */
  cts: string;
  /** The label value, e.g. a moderation tag. */
  val: string;
}

export interface SignedLabel extends LabelPayload {
  /** Base64url Ed25519 signature over the DRISL encoding of the payload. */
  sig: string;
}

/**
 * Canonical byte form of a label payload: the DRISL encoding of the three
 * signed fields. This is the exact byte string that gets hashed and signed, so
 * it must be stable across implementations.
 */
export function encodeLabelPayload(label: LabelPayload): Uint8Array {
  return drislEncode({ src: label.src, cts: label.cts, val: label.val });
}

/** SHA-256 digest of the label's DRISL encoding, as a byte string. */
export async function labelDigest(label: LabelPayload): Promise<Uint8Array> {
  const encoded = encodeLabelPayload(label);
  const digest = await crypto.subtle.digest('SHA-256', encoded as BufferSource);
  return new Uint8Array(digest);
}

/**
 * Sign a label. Returns the signature as a base64url string (the form we store
 * and transmit). The caller supplies the private key.
 */
export async function signLabel(
  privateKey: CryptoKey,
  label: LabelPayload,
): Promise<string> {
  const digest = await labelDigest(label);
  const sig = await edSign(privateKey, digest);
  return bytesToBase64Url(sig);
}

/**
 * Verify a label's signature against a public key. Returns false (never throws)
 * on any mismatch, so callers can treat a bad signature as a plain negative.
 */
export async function verifyLabel(
  publicKey: CryptoKey,
  label: LabelPayload,
  signatureBase64Url: string,
): Promise<boolean> {
  let signature: Uint8Array;
  try {
    signature = base64UrlToBytes(signatureBase64Url);
  } catch {
    return false;
  }
  const digest = await labelDigest(label);
  return edVerify(publicKey, digest, signature);
}

// --- base64url helpers (WebCrypto/Workers have no btoa/atob guarantee) -------

const B64URL_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  // btoa is available in Workers and in the Node test runtime (via happy-dom /
  // global). Fall back to a manual encoder if it is ever missing.
  if (typeof btoa === 'function') {
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  let out = '';
  for (let i = 0; i < bin.length; i += 3) {
    const b1 = bin.charCodeAt(i);
    const b2 = i + 1 < bin.length ? bin.charCodeAt(i + 1) : 0;
    const b3 = i + 2 < bin.length ? bin.charCodeAt(i + 2) : 0;
    const triple = (b1 << 16) | (b2 << 8) | b3;
    out +=
      B64URL_ALPHABET[(triple >> 18) & 63] +
      B64URL_ALPHABET[(triple >> 12) & 63] +
      (i + 1 < bin.length ? B64URL_ALPHABET[(triple >> 6) & 63] : '') +
      (i + 2 < bin.length ? B64URL_ALPHABET[triple & 63] : '');
  }
  return out;
}

export function base64UrlToBytes(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  if (typeof atob === 'function') {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const idx = (c: string) => B64URL_ALPHABET.indexOf(c.replace('+', '-').replace('/', '_'));
  const out = new Uint8Array(b64.length * 0.75);
  let o = 0;
  for (let i = 0; i < b64.length; i += 4) {
    const n =
      (idx(b64[i]) << 18) |
      (idx(b64[i + 1]) << 12) |
      ((idx(b64[i + 2]) || 0) << 6) |
      (idx(b64[i + 3]) || 0);
    out[o++] = (n >> 16) & 0xff;
    if (i + 2 < b64.length) out[o++] = (n >> 8) & 0xff;
    if (i + 3 < b64.length) out[o++] = n & 0xff;
  }
  return out.slice(0, o);
}
