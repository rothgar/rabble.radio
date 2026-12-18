#!/usr/bin/env node
//
// Generate an Ed25519 key pair for the Rabble atproto labeler and print the
// values to provision as Cloudflare Worker secrets:
//
//   LABELER_PRIVATE_KEY  — PKCS#8 DER (base64), the signing key (SECRET)
//   LABELER_PUBLIC_KEY   — raw 32-byte public key (base64), for the DID doc
//
// Usage:
//   node scripts/labeler-gen-keys.mjs
//
// Then, on the machine with wrangler + Cloudflare access:
//   wrangler secret put LABELER_PRIVATE_KEY --config labeler/wrangler.jsonc
//   wrangler secret put LABELER_PUBLIC_KEY  --config labeler/wrangler.jsonc
//
// The private key is printed ONCE to stdout. Store it securely; it cannot be
// recovered from the public key.

const { subtle } = globalThis.crypto;

async function main() {
  const pair = await subtle.generateKey({ name: 'ED25519' }, true, [
    'sign',
    'verify',
  ]);

  const pkcs8 = await subtle.exportKey('pkcs8', pair.privateKey);
  const spki = await subtle.exportKey('spki', pair.publicKey);

  const privB64 = Buffer.from(pkcs8).toString('base64');
  // SPKI for an Ed25519 key is a fixed 44-byte envelope; the raw 32-byte
  // public point is the final 32 bytes.
  const pubRaw = Buffer.from(spki).subarray(spki.byteLength - 32);
  const pubB64 = Buffer.from(pubRaw).toString('base64');

  console.log('# Rabble labeler key pair');
  console.log('#');
  console.log('# Set these as Worker secrets (see labeler/README.md):');
  console.log('');
  console.log('LABELER_PRIVATE_KEY=' + privB64);
  console.log('');
  console.log('LABELER_PUBLIC_KEY=' + pubB64);
  console.log('');
  console.log('# Verify with:');
  console.log('#   wrangler secret put LABELER_PRIVATE_KEY --config labeler/wrangler.jsonc');
  console.log('#   wrangler secret put LABELER_PUBLIC_KEY  --config labeler/wrangler.jsonc');
}

main().catch((err) => {
  console.error('key generation failed:', err);
  process.exit(1);
});
