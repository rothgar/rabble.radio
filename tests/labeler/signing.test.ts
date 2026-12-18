import { describe, it, expect } from 'vitest';
import { Secp256k1Keypair, verifySignature } from '@atproto/crypto';
import {
  signLabel,
  verifyLabel,
  encodeLabelPayload,
  base64UrlToBytes,
  type LabelPayload,
} from '../../labeler/src/label.js';

const LABEL: LabelPayload = {
  did: 'did:plc:abc123',
  uri: 'at://did:plc:abc123/app.bsky.feed.post/3abc',
  cts: '2026-01-01T00:00:00.000Z',
  val: 'rabble:moderated',
};

describe('label sign/verify round-trip (secp256k1)', () => {
  it('signs a label and verifies it against the public key', async () => {
    const kp = await Secp256k1Keypair.create();
    const sig = await signLabel(kp, LABEL);
    expect(sig).toMatch(/^[A-Za-z0-9_-]+$/); // base64url, no padding
    await expect(verifyLabel(kp.publicKeyBytes(), LABEL, sig)).resolves.toBe(true);
  });

  it('rejects a label whose value was tampered with', async () => {
    const kp = await Secp256k1Keypair.create();
    const sig = await signLabel(kp, LABEL);
    const tampered: LabelPayload = { ...LABEL, val: 'something-else' };
    await expect(verifyLabel(kp.publicKeyBytes(), tampered, sig)).resolves.toBe(false);
  });

  it('rejects a signature made by a different key', async () => {
    const a = await Secp256k1Keypair.create();
    const b = await Secp256k1Keypair.create();
    const sig = await signLabel(a, LABEL);
    await expect(verifyLabel(b.publicKeyBytes(), LABEL, sig)).resolves.toBe(false);
  });

  it('round-trips through the private-key import path, as a Worker would load its key', async () => {
    const kp = await Secp256k1Keypair.create({ exportable: true });
    const priv = await kp.export();
    // Re-import from the raw scalar, as the Worker does from its secret.
    const reimported = await Secp256k1Keypair.import(priv);

    const sig = await signLabel(reimported, LABEL);
    await expect(verifyLabel(reimported.publicKeyBytes(), LABEL, sig)).resolves.toBe(true);
  });

  it('produces a deterministic digest for a given payload', async () => {
    // The signed digest depends only on the payload, so two encodings of the
    // same label must be byte-identical regardless of key insertion order.
    const a = encodeLabelPayload({ did: 'd', uri: 'u', cts: 'c', val: 'v' });
    const b = encodeLabelPayload({ val: 'v', cts: 'c', uri: 'u', did: 'd' });
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });

  it('verifies a Worker-signed label with @atproto/crypto directly', async () => {
    // Sign through the Worker's own signing path, then verify the result with
    // @atproto/crypto's own verifier — proving the two agree on the format.
    const kp = await Secp256k1Keypair.create();
    const sig = await signLabel(kp, LABEL);
    const sigBytes = base64UrlToBytes(sig);
    const data = encodeLabelPayload(LABEL);

    // The did:key form of the public key, as a verifier would resolve it.
    await expect(verifySignature(kp.did(), data, sigBytes)).resolves.toBe(true);

    // A tampered payload must not verify.
    await expect(
      verifySignature(kp.did(), encodeLabelPayload({ ...LABEL, val: 'x' }), sigBytes),
    ).resolves.toBe(false);
  });
});

describe('known-answer: pinned DRISL encoding and signature', () => {
  // A fixed label and a fixed (test-only) private key, so the expected bytes
  // are stable. If the DRISL encoding or the signing pipeline ever drifts,
  // these pinned values stop matching and the test fails.
  const FIXED_LABEL: LabelPayload = {
    did: 'did:plc:abc',
    uri: 'at://x',
    val: 'v',
    cts: '2026-01-01T00:00:00.000Z',
    ver: 1,
  };
  // Test-only key (bytes 0x01..0x20); not a secret, safe to pin in a test.
  const FIXED_PRIV = new Uint8Array(Array.from({ length: 32 }, (_, i) => i + 1));

  it('encodes the canonical label to the pinned DRISL byte string', () => {
    // DRISL (deterministic CBOR) of {src,uri,val,cts,ver,neg}, keys sorted bytewise.
    expect(Buffer.from(encodeLabelPayload(FIXED_LABEL)).toString('hex')).toBe(
      'a6636374737818323032362d30312d30315430303a30303a30302e3030305a636e6567f4' +
        '637372636b6469643a706c633a616263637572696661743a2f2f786376616c61766376657201',
    );
  });

  it('signs the pinned label to the pinned secp256k1 signature', async () => {
    const kp = await Secp256k1Keypair.import(FIXED_PRIV);
    expect(await signLabel(kp, FIXED_LABEL)).toBe(
      'J1IK06Tw1VJu5UgoUZTRpSYUt3I3L-D9VpAvr0BZGaoT6txg47r6k_eM26QsZz0aHV5IGsBddCscDP8iyL_ZlQ',
    );
  });
});
