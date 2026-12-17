// tests/api/auth.test.ts
//
// Exercises the auth flow handlers with the OAuth client mocked. Confirms that
// - /api/auth/bluesky redirects to an authorize URL
// - /api/auth/bluesky/callback persists a User row and sets the session cookie
// - /api/auth/logout clears the cookie and redirects to "/"
// - /api/me returns the current user or 401

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { OAuthCallbackError } from '@atproto/oauth-client';
import { HandleNotFoundError } from '@/lib/atproto-runtime';

// Hoisted mocks
const {
  mockAuthorize,
  mockCallback,
  mockRevoke,
  mockRestore,
  mockUpsert,
  mockFindUnique,
  mockFindFirst,
  mockExecuteRaw,
  mockOAuthStateFindUnique,
  mockUserUpdateMany,
  mockGetProfile,
  mockResolveDidMigrationTarget,
  mockResolveHandleToDid,
  mockImportFollowsOnSignup,
} = vi.hoisted(() => {
  return {
    mockAuthorize: vi.fn(),
    mockCallback: vi.fn(),
    mockRevoke: vi.fn(),
    mockRestore: vi.fn(),
    mockUpsert: vi.fn(),
    mockFindUnique: vi.fn(),
    mockFindFirst: vi.fn(),
    mockExecuteRaw: vi.fn(),
    mockOAuthStateFindUnique: vi.fn(),
    mockUserUpdateMany: vi.fn(),
    mockGetProfile: vi.fn(),
    mockResolveDidMigrationTarget: vi.fn(),
    mockResolveHandleToDid: vi.fn(),
    mockImportFollowsOnSignup: vi.fn(),
  };
});

vi.mock('@/lib/follows', () => ({ warmFollowCache: vi.fn() }));
vi.mock('@/lib/follow-import', () => ({ importFollowsOnSignup: mockImportFollowsOnSignup }));
vi.mock('@/lib/feed-token', () => ({ getOrCreateFollowingFeedToken: vi.fn().mockResolvedValue('tok') }));
vi.mock('@/lib/host-follows', () => ({ getAllFollowedHostDids: vi.fn().mockResolvedValue([]) }));
vi.mock('@/lib/recording', () => ({ getPublishedEpisodesForFollowedHosts: vi.fn().mockResolvedValue([]) }));
vi.mock('@/lib/auth', () => {
  return {
    getOAuthClient: () => ({
      authorize: mockAuthorize,
      callback: mockCallback,
      revoke: mockRevoke,
      restore: mockRestore,
    }),
    oauthMode: () => 'loopback',
    appName: 'Rabble',
  };
});

vi.mock('@/lib/atproto-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/atproto-runtime')>();
  return {
    ...actual,
    resolveDidMigrationTarget: mockResolveDidMigrationTarget,
    resolveHandleToDid: mockResolveHandleToDid,
  };
});

vi.mock('@/lib/db', () => {
  const user = {
    upsert: mockUpsert,
    findUnique: mockFindUnique,
    findFirst: mockFindFirst,
    findMany: vi.fn(),
    create: vi.fn(),
    updateMany: mockUserUpdateMany,
  };
  const oAuthState = { findUnique: mockOAuthStateFindUnique };
  return {
    prisma: { user, oAuthState, $executeRaw: mockExecuteRaw },
  };
});

vi.mock('@atproto/api', () => {
  return {
    Agent: class {
      getProfile = mockGetProfile;
    },
  };
});

// Stub iron-session with an in-memory store so we can introspect saves.
const cookieJar = new Map<string, string>();
vi.mock('next/headers', () => {
  return {
    cookies: async () => {
      const read = (name: string) => {
        const value = cookieJar.get(name);
        return value ? { name, value } : undefined;
      };
      const write = (
        name: string,
        value: string,
        opts: { maxAge?: number; path?: string; httpOnly?: boolean; sameSite?: string; secure?: boolean } = {}
      ) => {
        if (!value) {
          cookieJar.delete(name);
          return;
        }
        cookieJar.set(name, value);
        void opts;
      };
      const all = () =>
        Array.from(cookieJar.entries()).map(([name, value]) => ({ name, value }));
      return {
        get: read,
        set: (cookie: { name: string; value: string }) =>
          write(cookie.name, cookie.value),
        delete: (name: string) => cookieJar.delete(name),
        getAll: all,
        has: (name: string) => cookieJar.has(name),
        [Symbol.iterator]: all()[Symbol.iterator],
      };
    },
  };
});

// We also need to stub iron-session itself because Next's cookies stub doesn't
// implement the sealed cookie store it expects. We use a Proxy so the route
// handler can read/write arbitrary keys (e.g. `oauthState`, `bluesky`).
vi.mock('iron-session', () => {
  return {
    getIronSession: async () => {
      const SESSION_KEY = 'bs_spaces_session';
      const raw = cookieJar.get(SESSION_KEY);
      let data: Record<string, unknown> = {};
      if (raw) {
        try {
          data = JSON.parse(
            Buffer.from(raw, 'base64').toString('utf8')
          ) as Record<string, unknown>;
        } catch {
          data = {};
        }
      }
      const persist = () => {
        cookieJar.set(
          SESSION_KEY,
          Buffer.from(JSON.stringify(data), 'utf8').toString('base64')
        );
      };
      const handler: ProxyHandler<Record<string, unknown>> = {
        get(_target, prop) {
          if (prop === 'save') return persist;
          if (prop === 'destroy') {
            return () => {
              data = {};
              cookieJar.delete(SESSION_KEY);
            };
          }
          if (typeof prop === 'string') {
            return data[prop];
          }
          return undefined;
        },
        set(_target, prop, value) {
          if (typeof prop === 'string') {
            data[prop] = value;
          }
          return true;
        },
        deleteProperty(_target, prop) {
          if (typeof prop === 'string') {
            delete data[prop];
          }
          return true;
        },
        has(_target, prop) {
          return typeof prop === 'string' && prop in data;
        },
      };
      const session = new Proxy<Record<string, unknown>>({}, handler);
      // Auto-persist on mutations performed via simple assignment.
      // The Proxy `set` trap mutates `data`, so we wrap save() to also be called
      // when the handler sets properties by re-reading from `data`. To keep
      // test ergonomics simple, we just expose `save` explicitly.
      void session;
      // Return the proxy directly; callers either use the explicit `save()`
      // method or use a typed session.
      return new Proxy(
        {
          save: persist,
          destroy: () => {
            data = {};
            cookieJar.delete(SESSION_KEY);
          },
        },
        handler
      );
    },
  };
});

beforeEach(() => {
  cookieJar.clear();
  vi.clearAllMocks();
  process.env.SESSION_SECRET =
    process.env.SESSION_SECRET ?? 'a'.repeat(64);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /api/auth/bluesky', () => {
  it('redirects to an authorize URL on success', async () => {
    const targetUrl = new URL('https://pds.local/authorize?x=1');
    mockAuthorize.mockResolvedValueOnce(targetUrl);

    const { GET } = await import('@/app/api/auth/bluesky/route');
    const req = new NextRequest('http://localhost/api/auth/bluesky?handle=alice.bsky.social');
    const res = await GET(req);

    expect(mockAuthorize).toHaveBeenCalledOnce();
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(targetUrl.toString());
  });

  it('returns 400 when handle is missing', async () => {
    const { GET } = await import('@/app/api/auth/bluesky/route');
    const req = new NextRequest('http://localhost/api/auth/bluesky');
    const res = await GET(req);
    expect(res.status).toBe(400);
  });

  it('returns 400 when handle contains invalid characters', async () => {
    const { GET } = await import('@/app/api/auth/bluesky/route');
    const req = new NextRequest(
      'http://localhost/api/auth/bluesky?handle=' + encodeURIComponent('bad space')
    );
    const res = await GET(req);
    expect(res.status).toBe(400);
  });

  it('answers 404 and logs a warn (not an error) when the handle does not exist', async () => {
    // The OAuth client wraps our resolver's HandleNotFoundError in its own
    // OAuthResolverError, so the HandleNotFoundError sits one link down the
    // cause chain — exactly the shape of the production stack.
    const notFound = new HandleNotFoundError('test.bsky.social');
    const wrapped = new Error('Failed to resolve identity: test.bsky.social');
    wrapped.cause = notFound;
    mockAuthorize.mockRejectedValueOnce(wrapped);

    const emitted: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      emitted.push(args.map(String).join(' '));
    });

    const { GET } = await import('@/app/api/auth/bluesky/route');
    const req = new NextRequest(
      'http://localhost/api/auth/bluesky?handle=test.bsky.social'
    );
    const res = await GET(req);
    spy.mockRestore();

    // A handle the resolver confirms does not exist is the visitor's input,
    // not a fault of ours: a 404, not a 500.
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toBe('handle_not_found');

    // It is logged at warn, so the log scanner (which keeps only error-level
    // lines) never sees it: no error-level line may be emitted for this.
    const records = emitted
      .map((line) => {
        try {
          return JSON.parse(line) as { level?: string; event?: string; handle?: string };
        } catch {
          return null;
        }
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);
    expect(records.some((r) => r.level === 'error')).toBe(false);
    const warn = records.find((r) => r.event === 'oauth.authorize.handle_not_found');
    expect(warn?.level).toBe('warn');
    expect(warn?.handle).toBe('test.bsky.social');
  });

  it('still logs an error and answers 500 for a genuine server-side failure', async () => {
    // A failure that is NOT a "no such handle" (e.g. the resolver is
    // unreachable) is a real server fault and must stay an error.
    mockAuthorize.mockRejectedValueOnce(new Error('resolver unreachable'));

    const emitted: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      emitted.push(args.map(String).join(' '));
    });

    const { GET } = await import('@/app/api/auth/bluesky/route');
    const req = new NextRequest(
      'http://localhost/api/auth/bluesky?handle=alice.bsky.social'
    );
    const res = await GET(req);
    spy.mockRestore();

    expect(res.status).toBe(500);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toBe('oauth_authorize_failed');

    const records = emitted
      .map((line) => {
        try {
          return JSON.parse(line) as { level?: string; event?: string };
        } catch {
          return null;
        }
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);
    const failed = records.find((r) => r.event === 'oauth.authorize.failed');
    expect(failed?.level).toBe('error');
  });
});

describe('GET /api/auth/bluesky/callback', () => {
  it('upserts the user and sets the session cookie', async () => {
    mockCallback.mockResolvedValueOnce({
      session: { sub: 'did:plc:abc', did: () => 'did:plc:abc' },
      state: null,
    });
    mockGetProfile.mockResolvedValueOnce({
      data: {
        did: 'did:plc:abc',
        handle: 'alice.bsky.social',
        displayName: 'Alice',
        avatar: 'https://cdn.local/avatar.png',
      },
    });
    mockUpsert.mockResolvedValueOnce({
      id: 'u1',
      did: 'did:plc:abc',
      handle: 'alice.bsky.social',
      displayName: 'Alice',
      avatarUrl: 'https://cdn.local/avatar.png',
    });
    // The claimed handle genuinely resolves back to this DID.
    mockResolveHandleToDid.mockResolvedValueOnce('did:plc:abc');

    const { GET } = await import('@/app/api/auth/bluesky/callback/route');
    const req = new NextRequest(
      'http://localhost/api/auth/bluesky/callback?code=abc&state=s1'
    );
    const res = await GET(req);

    expect(mockCallback).toHaveBeenCalledOnce();
    expect(mockUpsert).toHaveBeenCalledOnce();
    expect(mockUpsert.mock.calls[0][0]).toMatchObject({
      where: { did: 'did:plc:abc' },
      create: {
        did: 'did:plc:abc',
        handle: 'alice.bsky.social',
        displayName: 'Alice',
        avatarUrl: 'https://cdn.local/avatar.png',
      },
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://rabble.invalid/');
    expect(cookieJar.get('bs_spaces_session')).toBeTruthy();
    // Brand-new account: silently imports their Bluesky follows (issue #240).
    expect(mockImportFollowsOnSignup).toHaveBeenCalledWith('did:plc:abc');
  });

  it('does not re-import follows for an ordinary re-login', async () => {
    mockCallback.mockResolvedValueOnce({
      session: { sub: 'did:plc:abc', did: () => 'did:plc:abc' },
      state: null,
    });
    mockGetProfile.mockResolvedValueOnce({
      data: { did: 'did:plc:abc', handle: 'alice.bsky.social', displayName: 'Alice' },
    });
    // A User row already exists under this DID.
    mockFindUnique.mockResolvedValueOnce({ did: 'did:plc:abc', handle: 'alice.bsky.social' });
    mockUpsert.mockResolvedValueOnce({
      id: 'u1',
      did: 'did:plc:abc',
      handle: 'alice.bsky.social',
      displayName: 'Alice',
      avatarUrl: null,
    });
    mockResolveHandleToDid.mockResolvedValueOnce('did:plc:abc');

    const { GET } = await import('@/app/api/auth/bluesky/callback/route');
    const req = new NextRequest(
      'http://localhost/api/auth/bluesky/callback?code=abc&state=s1'
    );
    const res = await GET(req);

    expect(res.status).toBe(302);
    expect(mockImportFollowsOnSignup).not.toHaveBeenCalled();
  });

  it('refuses to start a session for a banned account', async () => {
    mockCallback.mockResolvedValueOnce({
      session: { sub: 'did:plc:banned', did: () => 'did:plc:banned' },
      state: null,
    });
    mockGetProfile.mockResolvedValueOnce({
      data: { did: 'did:plc:banned', handle: 'bad.bsky.social' },
    });
    mockUpsert.mockResolvedValueOnce({
      id: 'u2',
      did: 'did:plc:banned',
      handle: 'bad.bsky.social',
      bannedAt: new Date('2026-11-18T00:00:00Z'),
    });
    mockResolveHandleToDid.mockResolvedValueOnce('did:plc:banned');

    const { GET } = await import('@/app/api/auth/bluesky/callback/route');
    const req = new NextRequest(
      'http://localhost/api/auth/bluesky/callback?code=abc&state=s1'
    );
    const res = await GET(req);

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe('account_banned');
    expect(cookieJar.has('bs_spaces_session')).toBe(false);
  });

  it('treats a sign-in cancelled at Bluesky as a client mistake, not a server error', async () => {
    // Bluesky's authorization server answers the "Cancel" button with
    // ?error=access_denied&error_description=The+user+rejected+the+request,
    // which @atproto/oauth-client surfaces as a thrown OAuthCallbackError
    // whose message defaults to that description.
    const rejected = new OAuthCallbackError(
      new URLSearchParams({
        error: 'access_denied',
        error_description: 'The user rejected the request',
      })
    );
    mockCallback.mockRejectedValueOnce(rejected);
    // `state=s1` is a login attempt this app actually started and hasn't
    // consumed yet — the row the OAuth client's own state store would read.
    mockOAuthStateFindUnique.mockResolvedValueOnce({ createdAt: new Date() });

    // What the log scanner reads: every level:"error" line this request emits.
    const emitted: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      emitted.push(args.map(String).join(' '));
    });

    const { GET } = await import('@/app/api/auth/bluesky/callback/route');
    const req = new NextRequest(
      'http://localhost/api/auth/bluesky/callback?error=access_denied&error_description=' +
        encodeURIComponent('The user rejected the request') +
        '&state=s1'
    );
    const res = await GET(req);
    spy.mockRestore();

    // The cancelled sign-in is the visitor's choice, so nothing about this
    // request may reach the error logs the log scanner reads.
    const errorLines = emitted
      .map((line) => {
        try {
          return JSON.parse(line) as { level?: string; event?: string };
        } catch {
          return null;
        }
      })
      .filter((record) => record?.level === 'error');
    expect(errorLines).toEqual([]);

    // Back to the sign-in form instead of a raw JSON error page in the browser.
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://rabble.invalid/login?cancelled=1');
  });

  it('still logs a forged or replayed state as an error, even with ?error=access_denied tacked on', async () => {
    // A `state` this app never issued (forged) or already consumed
    // (replayed) is not a row our own OAuthState table still has — even
    // though the query string itself claims access_denied, and even if the
    // attacker crafts error_description to copy the library's own
    // "Unknown authorization session" message verbatim, since nothing here
    // trusts that string.
    const forged = new OAuthCallbackError(
      new URLSearchParams({ error: 'access_denied', state: 'bogus' }),
      'Unknown authorization session "bogus"'
    );
    mockCallback.mockRejectedValueOnce(forged);
    mockOAuthStateFindUnique.mockResolvedValueOnce(undefined);

    const emitted: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      emitted.push(args.map(String).join(' '));
    });

    const { GET } = await import('@/app/api/auth/bluesky/callback/route');
    const req = new NextRequest(
      'http://localhost/api/auth/bluesky/callback?error=access_denied&state=bogus'
    );
    const res = await GET(req);
    spy.mockRestore();

    const errorLines = emitted
      .map((line) => {
        try {
          return JSON.parse(line) as { level?: string; event?: string };
        } catch {
          return null;
        }
      })
      .filter((record) => record?.level === 'error');
    expect(errorLines).not.toEqual([]);
    expect(res.status).toBe(400);
  });

  it('returns 400 when state does not match', async () => {
    // Pre-populate the session with a different state
    cookieJar.set(
      'bs_spaces_session',
      Buffer.from(JSON.stringify({ oauthState: 'expected' }), 'utf8').toString('base64')
    );

    const { GET } = await import('@/app/api/auth/bluesky/callback/route');
    const req = new NextRequest(
      'http://localhost/api/auth/bluesky/callback?code=abc&state=wrong'
    );
    const res = await GET(req);
    expect(res.status).toBe(400);
  });

  it('re-points a migrated host onto their new DID instead of creating a second account', async () => {
    mockCallback.mockResolvedValueOnce({
      session: { sub: 'did:plc:new', did: () => 'did:plc:new' },
      state: null,
    });
    mockGetProfile.mockResolvedValueOnce({
      data: { did: 'did:plc:new', handle: 'alice.bsky.social', displayName: 'Alice' },
    });
    // No User row yet under the new DID.
    mockFindUnique.mockResolvedValueOnce(undefined);
    // The same handle already belongs to a User under the old DID.
    mockFindFirst.mockResolvedValueOnce({ did: 'did:plc:old' });
    // The old DID's own PLC log records a pointer to the new DID.
    mockResolveDidMigrationTarget.mockResolvedValueOnce('did:plc:new');
    mockExecuteRaw.mockResolvedValue(1);
    mockUpsert.mockResolvedValueOnce({
      id: 'u1',
      did: 'did:plc:new',
      handle: 'alice.bsky.social',
      displayName: 'Alice',
      avatarUrl: null,
    });
    mockResolveHandleToDid.mockResolvedValueOnce('did:plc:new');

    const { GET } = await import('@/app/api/auth/bluesky/callback/route');
    const req = new NextRequest(
      'http://localhost/api/auth/bluesky/callback?code=abc&state=s1'
    );
    const res = await GET(req);

    expect(mockExecuteRaw).toHaveBeenCalled();
    expect(mockUpsert).toHaveBeenCalledOnce();
    expect(mockUpsert.mock.calls[0][0]).toMatchObject({ where: { did: 'did:plc:new' } });
    expect(res.status).toBe(302);
  });

  it('does not reassign a recycled handle with no recorded migration pointer', async () => {
    mockCallback.mockResolvedValueOnce({
      session: { sub: 'did:plc:new', did: () => 'did:plc:new' },
      state: null,
    });
    mockGetProfile.mockResolvedValueOnce({
      data: { did: 'did:plc:new', handle: 'alice.bsky.social', displayName: 'Alice' },
    });
    mockFindUnique.mockResolvedValueOnce(undefined);
    // A stale row shares the handle, but it's an unrelated account: its old
    // DID's PLC log has no pointer to this new DID (e.g. the handle was
    // simply released and reclaimed).
    mockFindFirst.mockResolvedValueOnce({ did: 'did:plc:old' });
    mockResolveDidMigrationTarget.mockResolvedValueOnce(null);
    mockUpsert.mockResolvedValueOnce({
      id: 'u2',
      did: 'did:plc:new',
      handle: 'alice.bsky.social',
      displayName: 'Alice',
      avatarUrl: null,
    });
    mockResolveHandleToDid.mockResolvedValueOnce('did:plc:new');

    const { GET } = await import('@/app/api/auth/bluesky/callback/route');
    const req = new NextRequest(
      'http://localhost/api/auth/bluesky/callback?code=abc&state=s1'
    );
    const res = await GET(req);

    expect(mockExecuteRaw).not.toHaveBeenCalled();
    expect(res.status).toBe(302);
  });

  it('does not persist a PDS-claimed handle that does not forward-resolve to the signed-in DID (issue #714)', async () => {
    // A malicious or compromised PDS can answer getProfile with any handle
    // it likes for the DID that just completed OAuth with it — the session
    // only proves control of the DID, not of the claimed handle.
    mockCallback.mockResolvedValueOnce({
      session: { sub: 'did:plc:attacker', did: () => 'did:plc:attacker' },
      state: null,
    });
    mockGetProfile.mockResolvedValueOnce({
      data: { did: 'did:plc:attacker', handle: 'victim.bsky.social', displayName: 'Victim' },
    });
    mockFindUnique.mockResolvedValueOnce(undefined);
    mockFindFirst.mockResolvedValueOnce(null);
    mockUpsert.mockResolvedValueOnce({
      id: 'u3',
      did: 'did:plc:attacker',
      handle: 'handle.invalid',
      displayName: 'Victim',
      avatarUrl: null,
    });
    // The real victim.bsky.social resolves to someone else's DID, not the
    // attacker's.
    mockResolveHandleToDid.mockResolvedValueOnce('did:plc:victim-actual');

    const { GET } = await import('@/app/api/auth/bluesky/callback/route');
    const req = new NextRequest(
      'http://localhost/api/auth/bluesky/callback?code=abc&state=s1'
    );
    const res = await GET(req);

    expect(mockResolveHandleToDid).toHaveBeenCalledWith('victim.bsky.social');
    expect(mockUpsert.mock.calls[0][0]).toMatchObject({
      where: { did: 'did:plc:attacker' },
      create: { handle: 'handle.invalid' },
      update: { handle: 'handle.invalid' },
    });
    const sealed = cookieJar.get('bs_spaces_session');
    const sessionData = JSON.parse(Buffer.from(sealed!, 'base64').toString('utf8')) as {
      bluesky?: { handle?: string };
    };
    expect(sessionData.bluesky?.handle).toBe('handle.invalid');
    expect(res.status).toBe(302);
  });

  it('falls back to no handle claim when the forward lookup itself cannot be checked', async () => {
    mockCallback.mockResolvedValueOnce({
      session: { sub: 'did:plc:flaky', did: () => 'did:plc:flaky' },
      state: null,
    });
    mockGetProfile.mockResolvedValueOnce({
      data: { did: 'did:plc:flaky', handle: 'someone.bsky.social', displayName: null },
    });
    mockFindUnique.mockResolvedValueOnce(undefined);
    mockFindFirst.mockResolvedValueOnce(null);
    mockUpsert.mockResolvedValueOnce({
      id: 'u4',
      did: 'did:plc:flaky',
      handle: 'handle.invalid',
      displayName: null,
      avatarUrl: null,
    });
    mockResolveHandleToDid.mockRejectedValueOnce(new Error('resolver unreachable'));

    const { GET } = await import('@/app/api/auth/bluesky/callback/route');
    const req = new NextRequest(
      'http://localhost/api/auth/bluesky/callback?code=abc&state=s1'
    );
    const res = await GET(req);

    expect(mockUpsert.mock.calls[0][0]).toMatchObject({
      create: { handle: 'handle.invalid' },
    });
    expect(res.status).toBe(302);
  });

  it('returns a structured 500 instead of throwing when the migration check fails', async () => {
    mockCallback.mockResolvedValueOnce({
      session: { sub: 'did:plc:new', did: () => 'did:plc:new' },
      state: null,
    });
    mockGetProfile.mockResolvedValueOnce({
      data: { did: 'did:plc:new', handle: 'alice.bsky.social', displayName: 'Alice' },
    });
    mockFindUnique.mockRejectedValueOnce(new Error('D1 unavailable'));

    const { GET } = await import('@/app/api/auth/bluesky/callback/route');
    const req = new NextRequest(
      'http://localhost/api/auth/bluesky/callback?code=abc&state=s1'
    );
    const res = await GET(req);

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe('did_migration_failed');
    expect(mockUpsert).not.toHaveBeenCalled();
  });
});

describe('GET /api/auth/logout', () => {
  it('clears the session cookie and redirects to /', async () => {
    cookieJar.set(
      'bs_spaces_session',
      Buffer.from(JSON.stringify({ bluesky: { did: 'did:plc:abc' } }), 'utf8').toString('base64')
    );

    const { GET } = await import('@/app/api/auth/logout/route');
    const req = new NextRequest('http://localhost/api/auth/logout');
    const res = await GET(req);

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('http://localhost/');
    expect(cookieJar.has('bs_spaces_session')).toBe(false);
    // Sign-out flags the user as signed out so the follow-resync cron skips
    // them (issue #997). The OAuth session itself is left in place on purpose:
    // the PDS copy and end-of-show teardown still need it after sign-out.
    expect(mockUserUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { did: 'did:plc:abc' } })
    );
    expect(mockUserUpdateMany.mock.calls[0][0].data.signedOutAt).toBeInstanceOf(Date);
  });

  it('still clears the cookie and redirects when the signed-out flag fails to write', async () => {
    cookieJar.set(
      'bs_spaces_session',
      Buffer.from(JSON.stringify({ bluesky: { did: 'did:plc:abc' } }), 'utf8').toString('base64')
    );
    mockUserUpdateMany.mockRejectedValueOnce(new Error('D1 unavailable'));

    const { GET } = await import('@/app/api/auth/logout/route');
    const req = new NextRequest('http://localhost/api/auth/logout');
    const res = await GET(req);

    // A failed DB write must not leave the cookie in place: that would fail
    // open and keep the user signed in on a shared device (issue #997).
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('http://localhost/');
    expect(cookieJar.has('bs_spaces_session')).toBe(false);
  });
});

describe('GET /api/me', () => {
  it('returns the authenticated user', async () => {
    cookieJar.set(
      'bs_spaces_session',
      Buffer.from(
        JSON.stringify({ bluesky: { did: 'did:plc:abc', handle: 'alice.bsky.social' } }),
        'utf8'
      ).toString('base64')
    );

    const findUnique = (await import('@/lib/db')).prisma.user.findUnique as ReturnType<typeof vi.fn>;
    findUnique.mockResolvedValueOnce({
      id: 'u1',
      did: 'did:plc:abc',
      handle: 'alice.bsky.social',
      displayName: 'Alice',
      avatarUrl: 'https://cdn.local/avatar.png',
    });

    const { GET } = await import('@/app/api/me/route');
    const res = await GET(new NextRequest('http://localhost/api/me'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      did: 'did:plc:abc',
      handle: 'alice.bsky.social',
      displayName: 'Alice',
    });
  });

  it('returns 401 for a banned account even with a valid session cookie', async () => {
    cookieJar.set(
      'bs_spaces_session',
      Buffer.from(
        JSON.stringify({ bluesky: { did: 'did:plc:abc', handle: 'alice.bsky.social' } }),
        'utf8'
      ).toString('base64')
    );

    const findUnique = (await import('@/lib/db')).prisma.user.findUnique as ReturnType<typeof vi.fn>;
    findUnique.mockResolvedValueOnce({
      id: 'u1',
      did: 'did:plc:abc',
      handle: 'alice.bsky.social',
      bannedAt: new Date('2026-11-18T00:00:00Z'),
    });

    const { GET } = await import('@/app/api/me/route');
    const res = await GET(new NextRequest('http://localhost/api/me'));
    expect(res.status).toBe(401);
  });

  it('returns 401 when no session', async () => {
    const { GET } = await import('@/app/api/me/route');
    const res = await GET(new NextRequest('http://localhost/api/me'));
    expect(res.status).toBe(401);
  });
});
