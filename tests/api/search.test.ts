// tests/api/search.test.ts — GET /api/search

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  searchSpaces: vi.fn(),
  decoratePublicSpaces: vi.fn(),
  getBlockedDids: vi.fn(),
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/spaces', () => ({
  searchSpaces: m.searchSpaces,
  originFromRequest: (request: Request) => new URL(request.url).origin,
  toPublicSpace: (s: { id: string; title: string }, origin: string) => ({
    id: s.id,
    title: s.title,
    shareableUrl: `${origin}/show/${s.id}`,
  }),
}));
vi.mock('@/lib/space-extras', () => ({ decoratePublicSpaces: m.decoratePublicSpaces }));
vi.mock('@/lib/blocks', () => ({ getBlockedDids: m.getBlockedDids }));

import { GET } from '@/app/api/search/route';

const req = (q?: string) =>
  new NextRequest(`https://rabble.rodeo/api/search${q !== undefined ? `?q=${encodeURIComponent(q)}` : ''}`);

beforeEach(() => {
  vi.clearAllMocks();
  m.decoratePublicSpaces.mockImplementation(async (spaces: unknown[]) =>
    spaces.map((s) => ({ ...(s as object), replay: null, reminded: false }))
  );
  m.getBlockedDids.mockResolvedValue(new Set());
});

describe('GET /api/search', () => {
  it('needs no session', async () => {
    m.getCurrentUser.mockResolvedValue(null);
    m.searchSpaces.mockResolvedValue([]);
    const res = await GET(req('jazz'));
    expect(res.status).toBe(200);
    expect(m.getBlockedDids).toHaveBeenCalledWith(null);
  });

  it('returns an empty list without querying when q is missing or blank', async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ query: '', spaces: [] });
    expect(m.searchSpaces).not.toHaveBeenCalled();

    const blank = await GET(req('   '));
    expect((await blank.json()).spaces).toEqual([]);
    expect(m.searchSpaces).not.toHaveBeenCalled();
  });

  it('rejects a query over the length limit', async () => {
    const res = await GET(req('x'.repeat(201)));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('validation_error');
    expect(m.searchSpaces).not.toHaveBeenCalled();
  });

  it('searches with the trimmed query, viewer DID and the viewer\'s blocked hosts, and returns decorated shows', async () => {
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:me', handle: 'me.test' });
    const blocked = new Set(['did:plc:blocked']);
    m.getBlockedDids.mockResolvedValue(blocked);
    m.searchSpaces.mockResolvedValue([{ id: 'sp1', title: 'Friday jazz hour' }]);

    const res = await GET(req('  jazz  '));
    expect(res.status).toBe(200);
    expect(m.getBlockedDids).toHaveBeenCalledWith('did:plc:me');
    // No cookie/header in the request, so the viewer's locale resolves to the
    // default ('en') and is passed through to the search (issue #1004).
    expect(m.searchSpaces).toHaveBeenCalledWith('jazz', 'did:plc:me', {
      blockedDids: blocked,
      locale: 'en',
    });

    const body = await res.json();
    expect(body.query).toBe('jazz');
    expect(body.spaces).toEqual([
      {
        id: 'sp1',
        title: 'Friday jazz hour',
        shareableUrl: 'https://rabble.rodeo/show/sp1',
        replay: null,
        reminded: false,
      },
    ]);
  });

  it('scopes results to the locale the request resolves to (issue #1004)', async () => {
    m.getCurrentUser.mockResolvedValue(null);
    m.getBlockedDids.mockResolvedValue(new Set());
    m.searchSpaces.mockResolvedValue([]);

    // An explicit ?locale= wins.
    const explicitLocaleReq = new NextRequest('https://rabble.rodeo/api/search?q=jazz&locale=ja');
    await GET(explicitLocaleReq);
    expect(m.searchSpaces).toHaveBeenLastCalledWith('jazz', null, {
      blockedDids: expect.any(Set),
      locale: 'ja',
    });

    // Without a query param, the NEXT_LOCALE cookie decides.
    const cookieReq = new NextRequest('https://rabble.rodeo/api/search?q=jazz');
    cookieReq.cookies.set('NEXT_LOCALE', 'ja');
    await GET(cookieReq);
    expect(m.searchSpaces).toHaveBeenLastCalledWith('jazz', null, {
      blockedDids: expect.any(Set),
      locale: 'ja',
    });
  });
});
