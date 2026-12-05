// tests/api/me-locale.test.ts — POST /api/me/locale

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  setUserLocale: vi.fn(),
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/users', () => ({ setUserLocale: m.setUserLocale }));

import { POST } from '@/app/api/me/locale/route';

const USER = { did: 'did:plc:a', handle: 'alice.test', displayName: null, locale: 'en' };

function req(body?: unknown): NextRequest {
  return new NextRequest('http://localhost/api/me/locale', {
    method: 'POST',
    ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.getCurrentUser.mockResolvedValue(USER);
  m.setUserLocale.mockResolvedValue(undefined);
});

describe('POST /api/me/locale', () => {
  it('requires a session', async () => {
    m.getCurrentUser.mockResolvedValue(null);
    expect((await POST(req({ locale: 'ja' }))).status).toBe(401);
    expect(m.setUserLocale).not.toHaveBeenCalled();
  });

  it('stores the chosen locale', async () => {
    const res = await POST(req({ locale: 'ja' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ locale: 'ja' });
    expect(m.setUserLocale).toHaveBeenCalledWith('did:plc:a', 'ja');
  });

  it('rejects an unsupported or missing locale', async () => {
    expect((await POST(req({ locale: 'fr' }))).status).toBe(400);
    expect((await POST(req({}))).status).toBe(400);
    expect((await POST(new NextRequest('http://localhost/x', { method: 'POST', body: '{' }))).status).toBe(400);
    expect(m.setUserLocale).not.toHaveBeenCalled();
  });

  it('rejects a JSON null body as a validation error, not a crash', async () => {
    const res = await POST(req(null));
    expect(res.status).toBe(400);
    expect(m.setUserLocale).not.toHaveBeenCalled();
  });
});
