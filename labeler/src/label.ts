// Label signing and verification.
//
// A label binds a value to an AT URI at a point in time. What gets signed is
// the DRISL (deterministic CBOR) encoding of the *canonical* label object —
// the full `com.atproto.label.defs#label` shape, minus the signature:
//
//   { src: <labeler DID>, uri: <AT URI>, val: <value>, cts: <ISO-8601>, ver: 1 }
//
// Signing the canonical object (not an internal representation) is what makes
// the signature verifiable by any spec-compliant client: a verifier
// reconstructs the same object from the label it received and checks the
// signature against the labeler's public key.
//
// The labeler signs the SHA-256 digest of that DRISL encoding with a secp256k1
// ECDSA key (one of the two key types atproto accepts for labelers, alongside
// P-256). The signature is the 64-byte compact (r||s) form with low-S
// normalisation, base64url-encoded for storage and transport.
//
// The labeler's identity is a dedicated Bluesky account (a `did:plc` DID). Its
// public key is published in that account's DID document, so a verifier
// resolves the labeler's DID, reads the public key, and checks the signature
// against it.

import {
  Secp256k1Keypair,
  formatDidKey,
  verifySignature,
} from '@atproto/crypto';
import { drislEncode } from './cbor.js';

/**
 * The fields of a label that get signed. These map onto the canonical
 * `com.atproto.label.defs#label` object: `did` becomes the label's `src`
 * (the labeler), `uri` is the AT URI the label applies to, and `ver` (default
 * 1) is the label version.
 *
 * The signed object is the *whole* label minus its signature — every field a
 * verifier will see on the wire must be in the signed set, otherwise a
 * spec-compliant verifier (which recomputes the bytes from the received label)
 * would reconstruct different bytes and reject the signature. In particular
 * `neg` is always present (defaulting to `false`), matching how the reference
 * implementations coerce it (`neg: !!label.neg`).
 */
export interface LabelPayload {
  /** The labeler's DID — becomes the label's `src` field. */
  did: string;
  /** AT URI the label applies to, e.g. `at://did:plc:…/app.bsky.feed.post/3a`. */
  uri: string;
  /** The label value, e.g. a moderation tag. */
  val: string;
  /** Creation time, ISO-8601 (RFC 3339) UTC. */
  cts: string;
  /** Whether this is a negation (retraction) label. Defaults to `false`. */
  neg?: boolean;
  /** Label version; defaults to 1. */
  ver?: number;
}

export interface SignedLabel extends LabelPayload {
  /** Base64url secp256k1 signature over the SHA-256 of the DRISL encoding. */
  sig: string;
}

/**
 * Canonical byte form of a label: the DRISL encoding of the full
 * `com.atproto.label.defs#label` object (minus the signature). This is the
 * exact byte string that gets hashed (SHA-256) and signed, so it must match
 * what any verifier reconstructs from the label it receives.
 *
 * The signed object is the *whole* label minus `sig`: every field a verifier
 * will see on the wire (`src`, `uri`, `val`, `cts`, `ver`, `neg`) is included
 * so that a spec-compliant verifier — which recomputes the bytes from the
 * received label — reconstructs the identical byte string. `neg` is always
 * present (coerced to a boolean) to match the reference implementations, which
 * sign `excludeNullish({ …label, ver: 1, neg: !!label.neg })`.
 */
export function encodeLabelPayload(label: LabelPayload): Uint8Array {
  return drislEncode({
    src: label.did,
    uri: label.uri,
    val: label.val,
    cts: label.cts,
    ver: label.ver ?? 1,
    neg: label.neg ?? false,
  });
}

/**
 * Sign a label with a secp256k1 key pair. Returns the signature as a base64url
 * string (the form we store and transmit).
 *
 * The DRISL encoding is hashed with SHA-256 and the digest is signed; the
 * result is a 64-byte compact (r||s) signature with low-S normalisation.
 */
export async function signLabel(
  keypair: Secp256k1Keypair,
  label: LabelPayload,
): Promise<string> {
  const sig = await keypair.sign(encodeLabelPayload(label));
  return bytesToBase64Url(sig);
}

/**
 * Verify a label's signature against a secp256k1 public key. Returns false
 * (never throws) on any mismatch, so callers can treat a bad signature as a
 * plain negative.
 *
 * `publicKey` is the labeler's public key (compressed or uncompressed SEC1
 * encoding) as published in its DID document.
 */
export async function verifyLabel(
  publicKey: Uint8Array,
  label: LabelPayload,
  signatureBase64Url: string,
): Promise<boolean> {
  let signature: Uint8Array;
  try {
    signature = base64UrlToBytes(signatureBase64Url);
  } catch {
    return false;
  }
  try {
    // Drive verification through @atproto/crypto's standard path by wrapping
    // the raw public key in a did:key.
    const did = formatDidKey('ES256K', publicKey);
    return await verifySignature(did, encodeLabelPayload(label), signature);
  } catch {
    return false;
  }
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

/**
 * Standard base64 (RFC 4648, `+`/`/` and `=` padding). This is the encoding the
 * XRPC JSON form of a `bytes` field uses inside `{"$bytes": …}` — as opposed to
 * the base64url form used to *store* signatures in D1.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  // btoa is available in Workers and in the Node test runtime; fall back to a
  // manual encoder if it is ever missing.
  if (typeof btoa === 'function') return btoa(bin);
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bin.length; i += 3) {
    const b1 = bin.charCodeAt(i);
    const b2 = i + 1 < bin.length ? bin.charCodeAt(i + 1) : 0;
    const b3 = i + 2 < bin.length ? bin.charCodeAt(i + 2) : 0;
    const triple = (b1 << 16) | (b2 << 8) | b3;
    out +=
      A[(triple >> 18) & 63] +
      A[(triple >> 12) & 63] +
      (i + 1 < bin.length ? A[(triple >> 6) & 63] : '=') +
      (i + 2 < bin.length ? A[triple & 63] : '=');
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
  const idx = (c: string) =>
    B64URL_ALPHABET.indexOf(c.replace('+', '-').replace('/', '_'));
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
