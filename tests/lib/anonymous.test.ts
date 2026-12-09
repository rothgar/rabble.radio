// tests/lib/anonymous.test.ts

import { describe, expect, it } from 'vitest';
import { isAnonymousIdentity, newAnonymousIdentity } from '@/lib/anonymous';

describe('isAnonymousIdentity / newAnonymousIdentity', () => {
  it('mints identities isAnonymousIdentity recognizes', () => {
    expect(isAnonymousIdentity(newAnonymousIdentity())).toBe(true);
  });

  it('does not treat a signed-in DID as anonymous', () => {
    expect(isAnonymousIdentity('did:plc:abc123')).toBe(false);
  });
});
