// tests/api/hosts-tip.test.ts — POST /api/hosts/[did]/tip

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { m, TipValidationError, PaymentsConfigError } = vi.hoisted(() => {
  class TipValidationError extends Error {}
  class PaymentsConfigError extends Error {}
  return {
    m: {
      getCurrentUser: vi.fn(),
      getUserByDid: vi.fn(),
      startTip: vi.fn(),
      tipsEnabled: vi.fn(),
    },
    TipValidationError,
    PaymentsConfigError,
  };
});

vi.mock('@/lib/session', () => ({
  getCurrentUser: m.getCurrentUser,
  isSafeRedirectPath: (next: string) => next.startsWith('/') && !next.startsWith('//'),
}));
vi.mock('@/lib/users', () => ({ getUserByDid: m.getUserByDid }));
vi.mock('@/lib/tips', () => ({ startTip: m.startTip, TipValidationError }));
vi.mock('@/lib/payments', () => ({ tipsEnabled: m.tipsEnabled, PaymentsConfigError }));
vi.mock('@/lib/spaces', () => ({ originFromRequest: () => 'https://rabble.radio' }));

import { POST as tipPost } from '@/app/api/hosts/[did]/tip/route';

const ctx = { params: Promise.resolve({ did: 'did:plc:host' }) };
const VIEWER = { did: 'did:plc:a', handle: 'alice.test' };
const HOST = { did: 'did:plc:host', handle: 'host.test', displayName: 'Host', avatarUrl: null };

function post(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/hosts/did:plc:host/tip', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.tipsEnabled.mockReturnValue(true);
  m.getCurrentUser.mockResolvedValue(VIEWER);
  m.getUserByDid.mockResolvedValue(HOST);
});

describe('POST /api/hosts/[did]/tip', () => {
  it('503s while Stripe is not configured', async () => {
    m.tipsEnabled.mockReturnValue(false);
    const res = await tipPost(post({ amountCents: 500 }), ctx);
    expect(res.status).toBe(503);
    expect(m.startTip).not.toHaveBeenCalled();
  });

  it('404s for an unknown host', async () => {
    m.getUserByDid.mockResolvedValue(null);
    const res = await tipPost(post({ amountCents: 500 }), ctx);
    expect(res.status).toBe(404);
  });

  it('rejects tipping yourself', async () => {
    m.getCurrentUser.mockResolvedValue({ ...VIEWER, did: HOST.did });
    const res = await tipPost(post({ amountCents: 500 }), ctx);
    expect(res.status).toBe(400);
    expect(m.startTip).not.toHaveBeenCalled();
  });

  it('works for an anonymous (signed-out) listener', async () => {
    m.getCurrentUser.mockResolvedValue(null);
    m.startTip.mockResolvedValue({ url: 'https://checkout.stripe.com/pay/cs_1' });
    const res = await tipPost(post({ amountCents: 500 }), ctx);
    expect(res.status).toBe(200);
  });

  it('falls back to /hosts for a missing or unsafe returnPath', async () => {
    m.startTip.mockResolvedValue({ url: 'https://checkout.stripe.com/pay/cs_1' });
    await tipPost(post({ amountCents: 500, returnPath: '//evil.com' }), ctx);
    expect(m.startTip).toHaveBeenCalledWith(
      expect.objectContaining({
        successUrl: 'https://rabble.radio/hosts?tip=success',
        cancelUrl: 'https://rabble.radio/hosts?tip=cancelled',
      })
    );
  });

  it('builds success/cancel URLs from a safe returnPath and forwards the amount and space', async () => {
    m.startTip.mockResolvedValue({ url: 'https://checkout.stripe.com/pay/cs_1' });
    const res = await tipPost(post({ amountCents: 500, spaceId: 'sp1', returnPath: '/show/sp1' }), ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: 'https://checkout.stripe.com/pay/cs_1' });
    expect(m.startTip).toHaveBeenCalledWith({
      hostDid: 'did:plc:host',
      hostName: 'Host',
      spaceId: 'sp1',
      amountCents: 500,
      successUrl: 'https://rabble.radio/show/sp1?tip=success',
      cancelUrl: 'https://rabble.radio/show/sp1?tip=cancelled',
    });
  });

  it('maps TipValidationError to 400 and PaymentsConfigError to 503', async () => {
    m.startTip.mockRejectedValueOnce(new TipValidationError('too small'));
    expect((await tipPost(post({ amountCents: 1 }), ctx)).status).toBe(400);

    m.startTip.mockRejectedValueOnce(new PaymentsConfigError('not configured'));
    expect((await tipPost(post({ amountCents: 500 }), ctx)).status).toBe(503);
  });

  it('400s invalid JSON', async () => {
    const res = await tipPost(post('{nope'), ctx);
    expect(res.status).toBe(400);
  });
});
