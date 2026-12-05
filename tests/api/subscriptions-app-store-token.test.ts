// tests/api/subscriptions-app-store-token.test.ts — POST /api/subscriptions/app-store/token

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  createToken: vi.fn(),
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/db', () => ({ prisma: { appStoreAccountToken: { create: m.createToken } } }));

import { POST } from '@/app/api/subscriptions/app-store/token/route';

const VIEWER = { did: 'did:plc:alice', handle: 'alice.test', displayName: 'Alice' };

beforeEach(() => {
  vi.clearAllMocks();
  m.getCurrentUser.mockResolvedValue(VIEWER);
  m.createToken.mockResolvedValue(undefined);
});

describe('POST /api/subscriptions/app-store/token', () => {
  it('401s when signed out', async () => {
    m.getCurrentUser.mockResolvedValue(null);
    const res = await POST();
    expect(res.status).toBe(401);
    expect(m.createToken).not.toHaveBeenCalled();
  });

  it('issues a fresh token tied to the signed-in did', async () => {
    const res = await POST();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { token: string };
    expect(typeof body.token).toBe('string');
    expect(body.token.length).toBeGreaterThan(0);
    expect(m.createToken).toHaveBeenCalledWith({ data: { token: body.token, did: 'did:plc:alice' } });
  });

  it('issues a different token on each call', async () => {
    const first = (await (await POST()).json()) as { token: string };
    const second = (await (await POST()).json()) as { token: string };
    expect(first.token).not.toBe(second.token);
  });
});
