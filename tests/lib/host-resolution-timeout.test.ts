import { it, expect, vi, beforeEach } from 'vitest';

const { findUnique, findFirst, update } = vi.hoisted(() => ({
  findUnique: vi.fn(),
  findFirst: vi.fn(),
  update: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: { user: { findUnique, findFirst, update } },
}));

import { resolveHostByIdentifier, __resetHostResolutionCacheForTests } from '@/lib/hosts';

const MISSING_DID = 'did:plc:0000000000000000000000000000000000000000000000000000000000000001'; // resolves to no User row
const HUNG_DID   = 'did:plc:0000000000000000000000000000000000000000000000000000000000000002'; // its D1 query never settles

beforeEach(() => { vi.clearAllMocks(); __resetHostResolutionCacheForTests(); });

it('reports a timed-out resolution differently from a genuine miss', async () => {
  findUnique.mockImplementation(({ where }: { where: { did: string } }) => {
    if (where.did === HUNG_DID) return new Promise(() => {}); // never settles
    return Promise.resolve(null);                              // no such user
  });

  const miss     = await resolveHostByIdentifier(MISSING_DID); // -> null (no such host)
  const timedOut = await resolveHostByIdentifier(HUNG_DID);    // times out -> RESOLUTION_TIMEOUT

  // A timed-out lookup must be distinguishable from a genuine miss, so a
  // consumer can answer "try again" (503) rather than "no such host" (404).
  expect(timedOut).not.toEqual(miss);
}, 20000);
