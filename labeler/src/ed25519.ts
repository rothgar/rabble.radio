// Ed25519 primitives on top of WebCrypto (`crypto.subtle`).
//
// WebCrypto's Ed25519 support is available both in Cloudflare Workers and in
// the Node.js runtime used by the test suite, so the exact same code path runs
// in production and in tests. We deliberately avoid `node:crypto` so this
// module is isomorphic between the Worker and the test runner.

export interface KeyPair {
  privateKey: CryptoKey;
  publicKey: CryptoKey;
}

/** Generate a fresh Ed25519 key pair. */
export async function generateKeyPair(): Promise<KeyPair> {
  const pair = (await crypto.subtle.generateKey({ name: 'ED25519' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  return { privateKey: pair.privateKey, publicKey: pair.publicKey };
}

/**
 * Import a PKCS#8-encoded private key (the form a Worker secret holds).
 * `pkcs8` is the DER encoding as a Uint8Array.
 */
export async function importPrivateKey(
  pkcs8: Uint8Array,
): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'pkcs8',
    pkcs8 as BufferSource,
    { name: 'ED25519' },
    false, // not extractable: the secret never leaves the crypto boundary
    ['sign'],
  );
}

// The fixed SPKI DER envelope WebCrypto expects around an Ed25519 public key:
// SEQUENCE { SEQUENCE { OID 1.3.101.112 }, BIT STRING (empty) }. The 32-byte
// raw point is appended after this 12-byte prefix to form the full SPKI.
const ED25519_SPKI_PREFIX = new Uint8Array([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
]);

/**
 * Import a public key from its raw 32-byte Ed25519 point — the same form the
 * DID document and the `LABELER_PUBLIC_KEY` secret hold — wrapping it in the
 * SPKI DER envelope WebCrypto requires.
 */
export async function importPublicKey(
  rawPublic: Uint8Array,
): Promise<CryptoKey> {
  const spki = new Uint8Array(ED25519_SPKI_PREFIX.length + rawPublic.length);
  spki.set(ED25519_SPKI_PREFIX, 0);
  spki.set(rawPublic, ED25519_SPKI_PREFIX.length);
  return crypto.subtle.importKey(
    'spki',
    spki as BufferSource,
    { name: 'ED25519' },
    true,
    ['verify'],
  );
}

/**
 * Export a private key as PKCS#8 DER (for provisioning a Worker secret).
 * The key must have been generated or imported as extractable.
 */
export async function exportPrivateKeyPkcs8(
  key: CryptoKey,
): Promise<Uint8Array> {
  const der = await crypto.subtle.exportKey('pkcs8', key);
  return new Uint8Array(der);
}

/**
 * Export a public key as its raw 32-byte Ed25519 point (the form we put in the
 * DID document and the form a verifier needs to check a signature).
 */
export async function exportPublicKeyRaw(
  key: CryptoKey,
): Promise<Uint8Array> {
  // SPKI DER for an Ed25519 key is a fixed 44-byte envelope wrapping the 32
  // raw key bytes; the raw point is the final 32 bytes.
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', key));
  return spki.slice(spki.length - 32);
}

/** Sign `message` with a private key. Returns the 64-byte signature. */
export async function sign(
  privateKey: CryptoKey,
  message: Uint8Array,
): Promise<Uint8Array> {
  const sig = await crypto.subtle.sign(
    { name: 'ED25519' },
    privateKey,
    message as BufferSource,
  );
  return new Uint8Array(sig);
}

/** Verify a 64-byte `signature` over `message` with a public key. */
export async function verify(
  publicKey: CryptoKey,
  message: Uint8Array,
  signature: Uint8Array,
): Promise<boolean> {
  try {
    return await crypto.subtle.verify(
      { name: 'ED25519' },
      publicKey,
      signature as BufferSource,
      message as BufferSource,
    );
  } catch {
    // A malformed signature or key makes WebCrypto throw rather than return
    // false; treat any failure as "not verified".
    return false;
  }
}
