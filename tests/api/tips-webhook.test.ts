// tests/api/tips-webhook.test.ts
//
// POST /api/tips/webhook flips a Tip to paid/expired once Stripe confirms
// it. constructWebhookEvent is mocked so signature handling is exercised
// without real Stripe keys.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const { mockConstructWebhookEvent, mockMarkTipPaid, mockExpireTip, PaymentsConfigError } = vi.hoisted(() => {
  class PaymentsConfigError extends Error {}
  return {
    mockConstructWebhookEvent: vi.fn(),
    mockMarkTipPaid: vi.fn(async () => undefined),
    mockExpireTip: vi.fn(async () => undefined),
    PaymentsConfigError,
  };
});

vi.mock('@/lib/payments', () => ({
  constructWebhookEvent: mockConstructWebhookEvent,
  PaymentsConfigError,
}));
vi.mock('@/lib/tips', () => ({ markTipPaid: mockMarkTipPaid, expireTip: mockExpireTip }));

function post(body: unknown, signature = 'sig'): NextRequest {
  return new NextRequest('http://localhost/api/tips/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': signature },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('POST /api/tips/webhook', () => {
  it('rejects events that fail signature verification', async () => {
    mockConstructWebhookEvent.mockRejectedValueOnce(new Error('bad signature'));
    const { POST } = await import('@/app/api/tips/webhook/route');
    const res = await POST(post({ type: 'checkout.session.completed' }, 'bad'));
    expect(res.status).toBe(401);
    expect(mockMarkTipPaid).not.toHaveBeenCalled();
  });

  it('500s when Stripe is misconfigured', async () => {
    mockConstructWebhookEvent.mockRejectedValueOnce(new PaymentsConfigError('no secret'));
    const { POST } = await import('@/app/api/tips/webhook/route');
    const res = await POST(post({ type: 'checkout.session.completed' }));
    expect(res.status).toBe(500);
  });

  it('acknowledges and ignores event types it does not handle', async () => {
    mockConstructWebhookEvent.mockResolvedValueOnce({ type: 'payment_intent.created', data: { object: {} } });
    const { POST } = await import('@/app/api/tips/webhook/route');
    const res = await POST(post({ type: 'payment_intent.created' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, ignored: 'payment_intent.created' });
  });

  it('marks the tip paid once a completed Checkout session actually paid', async () => {
    mockConstructWebhookEvent.mockResolvedValueOnce({
      type: 'checkout.session.completed',
      data: { object: { id: 'cs_1', payment_status: 'paid', payment_intent: 'pi_1' } },
    });
    const { POST } = await import('@/app/api/tips/webhook/route');
    const res = await POST(post({ type: 'checkout.session.completed' }));
    expect(res.status).toBe(200);
    expect(mockMarkTipPaid).toHaveBeenCalledWith('cs_1', 'pi_1');
  });

  it('does not mark a session paid when Stripe says it is not', async () => {
    mockConstructWebhookEvent.mockResolvedValueOnce({
      type: 'checkout.session.completed',
      data: { object: { id: 'cs_1', payment_status: 'unpaid', payment_intent: null } },
    });
    const { POST } = await import('@/app/api/tips/webhook/route');
    const res = await POST(post({ type: 'checkout.session.completed' }));
    expect(res.status).toBe(200);
    expect(mockMarkTipPaid).not.toHaveBeenCalled();
  });

  it('expires the tip when the Checkout session expires', async () => {
    mockConstructWebhookEvent.mockResolvedValueOnce({
      type: 'checkout.session.expired',
      data: { object: { id: 'cs_1' } },
    });
    const { POST } = await import('@/app/api/tips/webhook/route');
    const res = await POST(post({ type: 'checkout.session.expired' }));
    expect(res.status).toBe(200);
    expect(mockExpireTip).toHaveBeenCalledWith('cs_1', 'expired');
  });

  it('fails the tip when a delayed payment method fails', async () => {
    mockConstructWebhookEvent.mockResolvedValueOnce({
      type: 'checkout.session.async_payment_failed',
      data: { object: { id: 'cs_1' } },
    });
    const { POST } = await import('@/app/api/tips/webhook/route');
    const res = await POST(post({ type: 'checkout.session.async_payment_failed' }));
    expect(res.status).toBe(200);
    expect(mockExpireTip).toHaveBeenCalledWith('cs_1', 'failed');
  });
});
