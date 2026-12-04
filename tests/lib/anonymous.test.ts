// tests/lib/anonymous.test.ts

import { describe, expect, it } from 'vitest';
import {
  anonymousListenerLimit,
  isAnonymousIdentity,
  newAnonymousIdentity,
} from '@/lib/anonymous';

describe('anonymousListenerLimit', () => {
  it.each([
    [0, 1],
    [9, 1],
    [10, 1],
    [19, 1],
    [20, 2],
    [100, 10],
  ])('admits %i guests for %i signed-in listeners', (signedIn, expected) => {
    expect(anonymousListenerLimit(signedIn)).toBe(expected);
  });
});

describe('isAnonymousIdentity / newAnonymousIdentity', () => {
  it('mints identities isAnonymousIdentity recognizes', () => {
    expect(isAnonymousIdentity(newAnonymousIdentity())).toBe(true);
  });

  it('does not treat a signed-in DID as anonymous', () => {
    expect(isAnonymousIdentity('did:plc:abc123')).toBe(false);
  });
});
