// tests/lib/host-resolution.test.ts
//
// Issue #711: /hosts/<handle> identity resolution must be cached per
// identifier, bounded by a timeout, and must not re-resolve on every view.
//
// These tests pin the "Done when" of #711:
//   - repeated views of the same identifier inside the cache window make no
//     further network calls, and
//   - a hung identity endpoint cannot hang a page render forever.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { findUnique, findFirst, update } = vi.hoisted(() => ({
  findUnique: vi.fn(),
  findFirst: vi.fn(),
  update: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    user: { findUnique, findFirst, update },
  },
}));

import { resolveHostByIdentifier, __resetHostResolutionCacheForTests } from '@/lib/hosts';

const DID = 'did:plc:abc123';
const HANDLE = 'host.bsky.social';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function userRow() {
  return {
    did: DID,
    handle: HANDLE,
    displayName: 'Host',
    avatarUrl: null,
    firstTipAt: null,
  };
}

/** Counting fetch: handle lookup -> DID, DID document -> the host's handle. */
function installNetworkSpy() {
  const spy = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('com.atproto.identity.resolveHandle')) {
        return Promise.resolve(jsonResponse({ did: DID }));
      }
      return Promise.resolve(
        jsonResponse({ id: DID, alsoKnownAs: [`at://${HANDLE}`] })
      );
    });
  return spy;
}

beforeEach(() => {
  vi.clearAllMocks();
  findUnique.mockResolvedValue(userRow());
  findFirst.mockResolvedValue(null);
  update.mockResolvedValue({});
  __resetHostResolutionCacheForTests();
});

describe('resolveHostByIdentifier caching', () => {
  it('makes no further network calls for a repeat view of the same identifier', async () => {
    const spy = installNetworkSpy();

    const first = await resolveHostByIdentifier(HANDLE);
    expect(first).not.toBeNull();
    const afterFirstView = spy.mock.calls.length;
    expect(afterFirstView).toBeGreaterThan(0);

    // A second view of the same identifier inside the cache window must not
    // hit the network again.
    await resolveHostByIdentifier(HANDLE);
    expect(spy.mock.calls.length).toBe(afterFirstView);
  });
});

describe('resolveHostByIdentifier timeouts', () => {
  it('settles when the identity endpoint never responds', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>(() => {
          /* never settles */
        })
    );

    const settled = await Promise.race([
      resolveHostByIdentifier(HANDLE).then(
        () => 'resolved',
        () => 'rejected'
      ),
      new Promise<'timed-out'>((resolve) =>
        setTimeout(() => resolve('timed-out'), 8000)
      ),
    ]);

    expect(settled).not.toBe('timed-out');
  }, 20000);
});
