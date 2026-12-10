// tests/lib/anonymous.test.ts

import { describe, expect, it } from 'vitest';
import {
  identityForSecret,
  isAnonSecret,
  isAnonymousIdentity,
  newAnonSecret,
} from '@/lib/anonymous';

describe('isAnonymousIdentity / identityForSecret', () => {
  it('derives identities isAnonymousIdentity recognizes', async () => {
    expect(await isAnonymousIdentity(await identityForSecret(newAnonSecret()))).toBe(true);
  });

  it('does not treat a signed-in DID as anonymous', () => {
    expect(isAnonymousIdentity('did:plc:abc123')).toBe(false);
  });

  it('derives a stable, prefixed identity from a secret', async () => {
    const a = await identityForSecret('a'.repeat(32));
    const b = await identityForSecret('a'.repeat(32));
    const c = await identityForSecret('b'.repeat(32));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^anon:[0-9a-f]{64}$/);
  });

  it('accepts only well-formed cookie secrets', () => {
    expect(isAnonSecret(newAnonSecret())).toBe(true);
    expect(isAnonSecret('anon:existing-uuid')).toBe(false);
    expect(isAnonSecret('not-a-secret')).toBe(false);
    expect(isAnonSecret('a'.repeat(31))).toBe(false);
  });
});
