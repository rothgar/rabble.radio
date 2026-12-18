import { describe, it, expect } from 'vitest';
import {
  generateKeyPair,
  exportPrivateKeyPkcs8,
  exportPublicKeyRaw,
  importPrivateKey,
  importPublicKey,
} from '../../labeler/src/ed25519.js';
import {
  signLabel,
  verifyLabel,
  encodeLabelPayload,
  type LabelPayload,
} from '../../labeler/src/label.js';

const LABEL: LabelPayload = {
  src: 'at://did:plc:abc123/app.bsky.feed.post/3abc',
  cts: '2026-01-01T00:00:00.000Z',
  val: 'rabble:moderated',
};

describe('label sign/verify round-trip (issue #1027 "Done when")', () => {
  it('signs a label and verifies it against the public key', async () => {
    const { privateKey, publicKey } = await generateKeyPair();
    const sig = await signLabel(privateKey, LABEL);
    expect(sig).toMatch(/^[A-Za-z0-9_-]+$/); // base64url, no padding
    await expect(verifyLabel(publicKey, LABEL, sig)).resolves.toBe(true);
  });

  it('rejects a label whose value was tampered with', async () => {
    const { privateKey, publicKey } = await generateKeyPair();
    const sig = await signLabel(privateKey, LABEL);
    const tampered: LabelPayload = { ...LABEL, val: 'something-else' };
    await expect(verifyLabel(publicKey, tampered, sig)).resolves.toBe(false);
  });

  it('rejects a signature made by a different key', async () => {
    const a = await generateKeyPair();
    const b = await generateKeyPair();
    const sig = await signLabel(a.privateKey, LABEL);
    await expect(verifyLabel(b.publicKey, LABEL, sig)).resolves.toBe(false);
  });

  it('round-trips through PKCS8 import, as a Worker would load its keys', async () => {
    const { privateKey, publicKey } = await generateKeyPair();
    const pkcs8 = await exportPrivateKeyPkcs8(privateKey);
    const pubRaw = await exportPublicKeyRaw(publicKey);

    // Re-import from the serialized forms, as the Worker does from its secrets.
    const priv = await importPrivateKey(pkcs8);
    const pub = await importPublicKey(pubRaw);

    const sig = await signLabel(priv, LABEL);
    await expect(verifyLabel(pub, LABEL, sig)).resolves.toBe(true);
  });

  it('produces a deterministic digest for a given payload', async () => {
    // The signed digest depends only on the payload, so two encodings of the
    // same label must be byte-identical regardless of key insertion order.
    const a = encodeLabelPayload({ src: 'x', cts: 'c', val: 'v' });
    const b = encodeLabelPayload({ val: 'v', cts: 'c', src: 'x' });
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });
});
