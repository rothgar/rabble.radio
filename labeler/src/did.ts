// DID document construction for the labeler's `did:web:` identity.
//
// The labeler's identity is a `did:web:` DID rooted at its own hostname, e.g.
//   did:web:labeler.rabble.radio  ->  https://labeler.rabble.radio/.well-known/did.json
//
// The document exposes the Ed25519 public key (so anyone can verify a label's
// signature) and a service pointing back at the labeler's XRPC endpoints.

/** Multicodec code for an Ed25519 public key (multicodec table, `ed25519-pub`). */
const ED25519_PUB_MULTICODEC = 0xed01;

/**
 * Encode a uint as an unsigned LEB128 varint (the multicodec/multibase
 * length-prefix encoding).
 */
export function encodeVarint(value: number): Uint8Array {
  const out: number[] = [];
  let v = value;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80; // more bytes follow
    out.push(b);
  } while (v !== 0);
  return Uint8Array.from(out);
}

/**
 * Multibase-encode (base64url, prefix `z`) an Ed25519 public key with its
 * multicodec prefix, as used in DID documents' `publicKeyMultibase`.
 */
export function ed25519Multibase(publicKeyRaw: Uint8Array): string {
  const prefix = encodeVarint(ED25519_PUB_MULTICODEC);
  const body = new Uint8Array(prefix.length + publicKeyRaw.length);
  body.set(prefix, 0);
  body.set(publicKeyRaw, prefix.length);
  return 'z' + base64UrlEncode(body);
}

function base64UrlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  if (typeof btoa === 'function') {
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  // Fallback (no btoa): manual base64url.
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = '';
  for (let i = 0; i < bin.length; i += 3) {
    const b1 = bin.charCodeAt(i);
    const b2 = i + 1 < bin.length ? bin.charCodeAt(i + 1) : 0;
    const b3 = i + 2 < bin.length ? bin.charCodeAt(i + 2) : 0;
    const t = (b1 << 16) | (b2 << 8) | b3;
    out +=
      A[(t >> 18) & 63] +
      A[(t >> 12) & 63] +
      (i + 1 < bin.length ? A[(t >> 6) & 63] : '') +
      (i + 2 < bin.length ? A[t & 63] : '');
  }
  return out;
}

export interface DidDocumentInput {
  /** The full DID, e.g. `did:web:labeler.rabble.radio`. */
  did: string;
  /** The 32-byte Ed25519 public key. */
  publicKeyRaw: Uint8Array;
  /** Base URL of the labeler service, e.g. `https://labeler.rabble.radio`. */
  serviceEndpoint: string;
}

export interface DidDocument {
  '@context': string[];
  id: string;
  verificationMethod: Array<Record<string, string>>;
  authentication: string[];
  assertionMethod: string[];
  service: Array<Record<string, string>>;
}

/**
 * Build the DID document served at `/.well-known/did.json`.
 *
 * The single verification method carries the Ed25519 public key; it is both an
 * authentication and assertion method because the labeler both authenticates
 * (its identity) and asserts (it issues the labels it signs).
 */
export function buildDidDocument(input: DidDocumentInput): DidDocument {
  const keyId = `${input.did}#key-1`;
  return {
    '@context': ['https://www.w3.org/ns/did/v1'],
    id: input.did,
    verificationMethod: [
      {
        id: keyId,
        type: 'Ed25519VerificationKey2022',
        controller: input.did,
        publicKeyMultibase: ed25519Multibase(input.publicKeyRaw),
      },
    ],
    authentication: [keyId],
    assertionMethod: [keyId],
    service: [
      {
        id: `${input.did}#labeler`,
        type: 'AtprotoLabelService',
        serviceEndpoint: input.serviceEndpoint,
      },
    ],
  };
}
