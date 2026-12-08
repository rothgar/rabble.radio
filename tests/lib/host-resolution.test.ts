// tests/lib/host-resolution.test.ts
//
// Issue #711: /hosts/<handle> identity resolution must be cached per
// identifier, bounded by a timeout, and must not re-resolve on every view.
//
// These tests pin the "Done when" of #711:
//   - repeated views of the same identifier inside the cache window make no
//     further network calls, and
//   - a hung identity endpoint cannot hang a page render forever.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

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

import {
  resolveHostByIdentifier,
  RESOLUTION_TIMEOUT,
  __resetHostResolutionCacheForTests,
  type ResolvedHost,
} from '@/lib/hosts';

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

// Security audit on #711: the per-identifier cache stores the in-flight
// promise, not just its eventual value. A caller's own wait on that promise
// is bounded (above), but without also evicting the entry, every other call
// for the same identifier inside the TTL would wait out the same timeout
// again and get the same stale null — a single dropped connection (or
// transient failure) turning into a standing 404 for the rest of the
// 5-minute window instead of costing only its own caller.
describe('resolveHostByIdentifier does not let a dead resolution poison the cache (security audit, issue #711)', () => {
  it('retries after an awaiter times out, rather than reusing the hung promise for the rest of the window', async () => {
    // Nothing bounds a D1 call itself (only the atproto fetches get a
    // timeout) — this simulates the originating request's own context
    // tearing down mid-query (issues #128/#214), leaving the promise
    // permanently unsettled.
    findUnique.mockImplementationOnce(
      () =>
        new Promise(() => {
          /* never settles */
        })
    );

    const first = await resolveHostByIdentifier(DID);
    // A timed-out resolution is a temporary failure, reported as such rather
    // than as a "no such host" null (issue #732).
    expect(first).toBe(RESOLUTION_TIMEOUT);

    // findUnique behaves normally again. Without eviction, this would still
    // be awaiting the first (hung) promise for the rest of the TTL.
    const spy = installNetworkSpy();
    const second = (await resolveHostByIdentifier(DID)) as ResolvedHost;
    expect(second?.user.did).toBe(DID);
    expect(spy.mock.calls.length).toBeGreaterThan(0);
  }, 20000);

  it('starts a fresh resolution rather than joining an in-flight entry older than a healthy chain (issue #732)', async () => {
    vi.useFakeTimers();
    try {
      // The first caller's D1 query hangs, leaving an in-flight entry that
      // never settles.
      findUnique.mockImplementationOnce(() => new Promise(() => {}));
      resolveHostByIdentifier(DID); // not awaited: starts the hung resolution

      // Move past the healthy-chain ceiling (2 x 5s = 10s) but stay under the
      // 12s awaiter timeout: the entry is now older than a healthy chain can
      // take, so a new caller must not join it.
      vi.advanceTimersByTime(11_000);

      // The network is available again, so a fresh resolution can complete.
      installNetworkSpy();

      // A caller arriving now must start its own resolution and settle on its
      // own, rather than waiting out the full 12s awaiter timeout on the hung
      // entry.
      const second = await resolveHostByIdentifier(DID);
      expect(second).not.toBe(RESOLUTION_TIMEOUT);
      expect(second).not.toBeNull();
      expect((second as ResolvedHost).user.did).toBe(DID);
    } finally {
      vi.useRealTimers();
    }
  }, 20000);

  it('retries after a step throws, rather than caching the failure for the rest of the window', async () => {
    // A transient failure (a network error, not a permanent "no such
    // handle") partway through the handle branch.
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.reject(new Error('network blip')));

    const first = await resolveHostByIdentifier(HANDLE);
    expect(first).toBeNull();

    // The endpoint recovers. A second view inside the cache window must
    // retry rather than serve the first failure's cached null for the rest
    // of the TTL.
    const spy = installNetworkSpy();
    const second = await resolveHostByIdentifier(HANDLE);
    expect(second).not.toBeNull();
    expect(spy.mock.calls.length).toBeGreaterThan(0);
  });
});

describe('resolveHostByIdentifier caches an authoritative "no such handle" (issue #731)', () => {
  it('caches the resolver\'s "no such handle" (HTTP 400) so repeat views make no further calls', async () => {
    let calls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      calls += 1;
      const url = String(input);
      if (url.includes('com.atproto.identity.resolveHandle')) {
        // The resolver's authoritative "no such handle" answer. Only the
        // `HandleNotFound` body is authoritative (issue #741); a bare
        // `InvalidRequest` is the resolver's own failed lookup, not a
        // confirmed negative.
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: 'HandleNotFound', message: 'Unable to resolve handle' }),
            { status: 400, headers: { 'content-type': 'application/json' } }
          )
        );
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    const first = await resolveHostByIdentifier('nobody.example.com');
    expect(first).toBeNull();
    const callsAfterFirst = calls;
    expect(callsAfterFirst).toBeGreaterThan(0);

    // A repeat view inside the cache window must not hit the resolver again.
    const second = await resolveHostByIdentifier('nobody.example.com');
    expect(second).toBeNull();
    expect(calls).toBe(callsAfterFirst);
  });
});

describe('resolveHostByIdentifier treats a non-authoritative 400 differently (issue #741)', () => {
  afterEach(() => vi.useRealTimers());

  it('does not hold a non-authoritative 400 (InvalidRequest) for the full window', async () => {
    vi.useFakeTimers();
    let calls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url.includes('com.atproto.identity.resolveHandle')) {
        calls += 1;
        // The resolver's own upstream lookup of a custom-domain handle failed:
        // a 400 that is *not* an authoritative "no such handle".
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: 'InvalidRequest', message: 'Unable to resolve handle' }),
            { status: 400, headers: { 'content-type': 'application/json' } }
          )
        );
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    const first = await resolveHostByIdentifier('host.custom-domain.example');
    expect(first).toBeNull();
    const callsAfterFirst = calls;
    expect(callsAfterFirst).toBeGreaterThan(0);

    // Advance just past the short negative window (30s) but well inside the
    // full five-minute window. A non-authoritative miss must have expired by
    // now, so a repeat view re-resolves (a new outbound call) — unlike the
    // authoritative case, which would still be served from cache.
    vi.advanceTimersByTime(31_000);
    const second = await resolveHostByIdentifier('host.custom-domain.example');
    expect(second).toBeNull();
    expect(calls).toBeGreaterThan(callsAfterFirst);
  });

  it('re-resolves a custom-domain handle once the resolver recovers', async () => {
    vi.useFakeTimers();
    let resolverHealthy = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url.includes('com.atproto.identity.resolveHandle')) {
        if (!resolverHealthy) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ error: 'InvalidRequest', message: 'Unable to resolve handle' }),
              { status: 400, headers: { 'content-type': 'application/json' } }
            )
          );
        }
        return Promise.resolve(jsonResponse({ did: DID }));
      }
      return Promise.resolve(jsonResponse({ id: DID, alsoKnownAs: [`at://${HANDLE}`] }));
    });

    // While the resolver's own lookup is failing, the view is a null miss.
    expect(await resolveHostByIdentifier('host.custom-domain.example')).toBeNull();

    // The resolver recovers. Once the short negative window has passed, a
    // repeat view re-resolves and finds the host again.
    resolverHealthy = true;
    let reResolved = false;
    for (let i = 0; i < 9 && !reResolved; i += 1) {
      vi.advanceTimersByTime(30_000);
      const result = await resolveHostByIdentifier('host.custom-domain.example');
      if (result !== null) reResolved = true;
    }
    expect(reResolved).toBe(true);
  });
});
