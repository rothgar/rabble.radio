// tests/api/subscriptions-portal.test.ts — POST /api/subscriptions/portal

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  findUniqueUser: vi.fn(),
  createCustomerPortalSession: vi.fn(),
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/db', () => ({ prisma: { user: { findUnique: m.findUniqueUser } } }));
vi.mock('@/lib/subscriptions', () => ({ createCustomerPortalSession: m.createCustomerPortalSession }));
vi.mock('@/lib/spaces', () => ({ originFromRequest: () => 'https://rabble.radio' }));

import { POST } from '@/app/api/subscriptions/portal/route';

const VIEWER = { did: 'did:plc:alice', handle: 'alice.test', displayName: 'Alice' };

function post(): NextRequest {
  return new NextRequest('http://localhost/api/subscriptions/portal', { method: 'POST' });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.getCurrentUser.mockResolvedValue(VIEWER);
});

describe('POST /api/subscriptions/portal', () => {
  it('401s when signed out', async () => {
    m.getCurrentUser.mockResolvedValue(null);
    const res = await POST(post());
    expect(res.status).toBe(401);
  });

  it('404s for someone who has never subscribed', async () => {
    m.findUniqueUser.mockResolvedValue({ stripeCustomerId: null });
    const res = await POST(post());
    expect(res.status).toBe(404);
    expect(m.createCustomerPortalSession).not.toHaveBeenCalled();
  });

  it('opens a portal session for the existing Stripe customer', async () => {
    m.findUniqueUser.mockResolvedValue({ stripeCustomerId: 'cus_1' });
    m.createCustomerPortalSession.mockResolvedValue({ url: 'https://billing.stripe.com/session/xyz' });
    const res = await POST(post());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: 'https://billing.stripe.com/session/xyz' });
    expect(m.createCustomerPortalSession).toHaveBeenCalledWith('cus_1', 'https://rabble.radio/plans');
  });
});
