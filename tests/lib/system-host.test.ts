// tests/lib/system-host.test.ts
//
// Unit tests for the reserved system host (issue #265).

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockUserUpsert } = vi.hoisted(() => ({ mockUserUpsert: vi.fn() }));

vi.mock('@/lib/db', () => ({
  prisma: { user: { upsert: mockUserUpsert } },
}));

import {
  ensureSystemHostUser,
  isSystemHost,
  SYSTEM_HOST_DID,
  SYSTEM_HOST_HANDLE,
} from '@/lib/system-host';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('isSystemHost', () => {
  it('matches only the reserved DID', () => {
    expect(isSystemHost(SYSTEM_HOST_DID)).toBe(true);
    expect(isSystemHost('did:plc:someone')).toBe(false);
  });
});

describe('ensureSystemHostUser', () => {
  it('upserts the reserved User row, idempotently', async () => {
    await ensureSystemHostUser();
    expect(mockUserUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { did: SYSTEM_HOST_DID },
        create: expect.objectContaining({ did: SYSTEM_HOST_DID, handle: SYSTEM_HOST_HANDLE }),
        update: {},
      })
    );
  });
});
