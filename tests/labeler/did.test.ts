import { describe, it, expect } from 'vitest';
import {
  buildDidDocument,
  ed25519Multibase,
  encodeVarint,
} from '../../labeler/src/did.js';

describe('DID document', () => {
  const pubKey = new Uint8Array(32).fill(0xab);

  it('encodes the ed25519-pub multicodec varint correctly', () => {
    // multicodec 0xed01 (ed25519-pub) as unsigned LEB128
    expect(Array.from(encodeVarint(0xed01))).toEqual([0x81, 0xda, 0x03]);
  });

  it('builds a publicKeyMultibase with the base64url "z" prefix', () => {
    const mb = ed25519Multibase(pubKey);
    expect(mb.startsWith('z')).toBe(true);
    // Decoding the multibase body must yield the varint prefix + the raw key.
    const body = Buffer.from(mb.slice(1), 'base64url');
    expect(Array.from(body.slice(0, 3))).toEqual([0x81, 0xda, 0x03]);
    expect(Buffer.from(body.slice(3)).equals(Buffer.from(pubKey))).toBe(true);
  });

  it('builds a well-formed DID document', () => {
    const doc = buildDidDocument({
      did: 'did:web:labeler.rabble.radio',
      publicKeyRaw: pubKey,
      serviceEndpoint: 'https://labeler.rabble.radio',
    });

    expect(doc.id).toBe('did:web:labeler.rabble.radio');
    expect(doc['@context']).toContain('https://www.w3.org/ns/did/v1');

    const [vm] = doc.verificationMethod;
    expect(vm.id).toBe('did:web:labeler.rabble.radio#key-1');
    expect(vm.type).toBe('Ed25519VerificationKey2022');
    expect(vm.controller).toBe('did:web:labeler.rabble.radio');
    expect(vm.publicKeyMultibase).toBe(ed25519Multibase(pubKey));

    expect(doc.authentication).toContain(vm.id);
    expect(doc.assertionMethod).toContain(vm.id);

    expect(doc.service).toHaveLength(1);
    expect(doc.service[0].type).toBe('AtprotoLabelService');
    expect(doc.service[0].serviceEndpoint).toBe('https://labeler.rabble.radio');
  });
});
