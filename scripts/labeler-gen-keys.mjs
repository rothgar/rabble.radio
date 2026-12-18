#!/usr/bin/env node
//
// Generate a secp256k1 key pair for the Rabble atproto labeler and print the
// values to provision:
//
//   LABELER_PRIVATE_KEY  — base64 of the 32-byte private scalar (SECRET)
//
// The public key is printed for reference: it belongs in the labeler account's
// DID document (the `#atproto_label` verification method), not as a Worker
// secret. See docs/LABELER.md for the full setup.
//
// Usage:
//   node scripts/labeler-gen-keys.mjs
//
// The private key is printed ONCE to stdout. Store it securely; it cannot be
// recovered from the public key.

import { Secp256k1Keypair } from '@atproto/crypto';

async function main() {
  const kp = await Secp256k1Keypair.create({ exportable: true });
  const priv = await kp.export();
  const pub = kp.publicKeyBytes();

  console.log('# Rabble labeler key pair (secp256k1)');
  console.log('#');
  console.log('# Set the private key as a Worker secret:');
  console.log('#   wrangler secret put LABELER_PRIVATE_KEY --config labeler/wrangler.jsonc');
  console.log('');
  console.log('LABELER_PRIVATE_KEY=' + Buffer.from(priv).toString('base64'));
  console.log('');
  console.log('# Public key (for the DID document / PLC update, NOT a Worker secret):');
  console.log('#   hex:    ' + Buffer.from(pub).toString('hex'));
  console.log('#   base64: ' + Buffer.from(pub).toString('base64'));
}

main().catch((err) => {
  console.error('key generation failed:', err);
  process.exit(1);
});
