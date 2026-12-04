// tests/api/subscriptions-webhook.test.ts
//
// POST /api/subscriptions/webhook keeps the shared Subscription table in
// sync with Stripe (issue #482): create, upgrade, cancel-at-period-end,
// payment failed then recovered, deleted, and duplicate/out-of-order
// delivery. constructWebhookEvent and syncSubscription are mocked so this
// exercises only the route's own event-type dispatch, not Stripe's SDK or
// the upsert itself (covered by tests/lib/subscriptions.test.ts).
//
// Every mocked event carries its own `created` (Stripe's event timestamp,
// unix seconds): the route forwards `new Date(created * 1000)` to
// syncSubscription unchanged, in arrival order — it never reorders or
// filters; staleness protection lives in syncSubscription itself (security
// review, issue #482; see tests/lib/subscriptions.test.ts).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const { mockConstructWebhookEvent, mockSyncSubscription, mockSaveStripeCustomerId, PaymentsConfigError } = vi.hoisted(
  () => {
    class PaymentsConfigError extends Error {}
    return {
      mockConstructWebhookEvent: vi.fn(),
      mockSyncSubscription: vi.fn(async () => undefined),
      mockSaveStripeCustomerId: vi.fn(async () => undefined),
      PaymentsConfigError,
    };
  }
);

vi.mock('@/lib/payments', () => ({
  constructWebhookEvent: mockConstructWebhookEvent,
  PaymentsConfigError,
}));
vi.mock('@/lib/subscriptions', () => ({
  syncSubscription: mockSyncSubscription,
  saveStripeCustomerId: mockSaveStripeCustomerId,
}));

function post(body: unknown, signature = 'sig'): NextRequest {
  return new NextRequest('http://localhost/api/subscriptions/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': signature },
    body: JSON.stringify(body),
  });
}

const CREATED = 1_800_000_000;
const CREATED_AT = new Date(CREATED * 1000);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('POST /api/subscriptions/webhook', () => {
  it('rejects events that fail signature verification', async () => {
    mockConstructWebhookEvent.mockRejectedValueOnce(new Error('bad signature'));
    const { POST } = await import('@/app/api/subscriptions/webhook/route');
    const res = await POST(post({ type: 'customer.subscription.updated' }, 'bad'));
    expect(res.status).toBe(401);
    expect(mockSyncSubscription).not.toHaveBeenCalled();
  });

  it('500s when Stripe is misconfigured', async () => {
    mockConstructWebhookEvent.mockRejectedValueOnce(new PaymentsConfigError('no secret'));
    const { POST } = await import('@/app/api/subscriptions/webhook/route');
    const res = await POST(post({ type: 'customer.subscription.updated' }));
    expect(res.status).toBe(500);
  });

  it('acknowledges and ignores event types it does not handle', async () => {
    mockConstructWebhookEvent.mockResolvedValueOnce({
      type: 'payment_intent.created',
      created: CREATED,
      data: { object: {} },
    });
    const { POST } = await import('@/app/api/subscriptions/webhook/route');
    const res = await POST(post({ type: 'payment_intent.created' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, ignored: 'payment_intent.created' });
  });

  it('ignores a completed Checkout session that is not a subscription', async () => {
    mockConstructWebhookEvent.mockResolvedValueOnce({
      type: 'checkout.session.completed',
      created: CREATED,
      data: { object: { mode: 'payment', id: 'cs_1' } },
    });
    const { POST } = await import('@/app/api/subscriptions/webhook/route');
    const res = await POST(post({ type: 'checkout.session.completed' }));
    expect(res.status).toBe(200);
    expect(mockSaveStripeCustomerId).not.toHaveBeenCalled();
  });

  it('creates: a completed subscription Checkout saves the customer id; the paired subscription.created event writes the row', async () => {
    mockConstructWebhookEvent.mockResolvedValueOnce({
      type: 'checkout.session.completed',
      created: CREATED,
      data: {
        object: {
          mode: 'subscription',
          id: 'cs_1',
          client_reference_id: 'did:plc:alice',
          customer: 'cus_1',
        },
      },
    });
    const { POST } = await import('@/app/api/subscriptions/webhook/route');
    const res = await POST(post({ type: 'checkout.session.completed' }));
    expect(res.status).toBe(200);
    expect(mockSaveStripeCustomerId).toHaveBeenCalledWith('did:plc:alice', 'cus_1');

    mockConstructWebhookEvent.mockResolvedValueOnce({
      type: 'customer.subscription.created',
      created: CREATED,
      data: { object: { id: 'sub_1', status: 'active' } },
    });
    const res2 = await POST(post({ type: 'customer.subscription.created' }));
    expect(res2.status).toBe(200);
    expect(mockSyncSubscription).toHaveBeenCalledWith({ id: 'sub_1', status: 'active' }, CREATED_AT);
  });

  it('upgrade/cancel-at-period-end/past_due: customer.subscription.updated syncs from its own payload and event timestamp', async () => {
    mockConstructWebhookEvent.mockResolvedValueOnce({
      type: 'customer.subscription.updated',
      created: CREATED,
      data: { object: { id: 'sub_1', status: 'past_due', cancel_at_period_end: true } },
    });
    const { POST } = await import('@/app/api/subscriptions/webhook/route');
    const res = await POST(post({ type: 'customer.subscription.updated' }));
    expect(res.status).toBe(200);
    expect(mockSyncSubscription).toHaveBeenCalledWith(
      { id: 'sub_1', status: 'past_due', cancel_at_period_end: true },
      CREATED_AT
    );
  });

  it('recovered: a later customer.subscription.updated back to active syncs again', async () => {
    mockConstructWebhookEvent.mockResolvedValueOnce({
      type: 'customer.subscription.updated',
      created: CREATED,
      data: { object: { id: 'sub_1', status: 'active' } },
    });
    const { POST } = await import('@/app/api/subscriptions/webhook/route');
    const res = await POST(post({ type: 'customer.subscription.updated' }));
    expect(res.status).toBe(200);
    expect(mockSyncSubscription).toHaveBeenCalledWith({ id: 'sub_1', status: 'active' }, CREATED_AT);
  });

  it('deleted: customer.subscription.deleted syncs from its own payload', async () => {
    mockConstructWebhookEvent.mockResolvedValueOnce({
      type: 'customer.subscription.deleted',
      created: CREATED,
      data: { object: { id: 'sub_1', status: 'canceled' } },
    });
    const { POST } = await import('@/app/api/subscriptions/webhook/route');
    const res = await POST(post({ type: 'customer.subscription.deleted' }));
    expect(res.status).toBe(200);
    expect(mockSyncSubscription).toHaveBeenCalledWith({ id: 'sub_1', status: 'canceled' }, CREATED_AT);
  });

  it('payment failed: invoice.payment_failed is acknowledged without touching the table (the paired subscription.updated event does that)', async () => {
    mockConstructWebhookEvent.mockResolvedValueOnce({
      type: 'invoice.payment_failed',
      created: CREATED,
      data: { object: { id: 'in_1', parent: { subscription_details: { subscription: 'sub_1' } } } },
    });
    const { POST } = await import('@/app/api/subscriptions/webhook/route');
    const res = await POST(post({ type: 'invoice.payment_failed' }));
    expect(res.status).toBe(200);
    expect(mockSyncSubscription).not.toHaveBeenCalled();
  });

  it('tolerates invoice.payment_failed with no subscription attached', async () => {
    mockConstructWebhookEvent.mockResolvedValueOnce({
      type: 'invoice.payment_failed',
      created: CREATED,
      data: { object: { id: 'in_1', parent: null } },
    });
    const { POST } = await import('@/app/api/subscriptions/webhook/route');
    const res = await POST(post({ type: 'invoice.payment_failed' }));
    expect(res.status).toBe(200);
  });

  it('duplicate delivery: redelivering the same event syncs again, harmlessly (syncSubscription itself is the idempotent upsert)', async () => {
    mockConstructWebhookEvent.mockResolvedValue({
      type: 'customer.subscription.updated',
      created: CREATED,
      data: { object: { id: 'sub_1', status: 'active' } },
    });
    const { POST } = await import('@/app/api/subscriptions/webhook/route');
    await POST(post({ type: 'customer.subscription.updated' }));
    await POST(post({ type: 'customer.subscription.updated' }));
    expect(mockSyncSubscription).toHaveBeenCalledTimes(2);
    expect(mockSyncSubscription.mock.calls[0]).toEqual(mockSyncSubscription.mock.calls[1]);
  });

  it('out-of-order delivery: the route never reorders or filters — it forwards each payload and its own event timestamp, in arrival order', async () => {
    const earlierEventCreated = CREATED - 3600;
    mockConstructWebhookEvent
      .mockResolvedValueOnce({
        type: 'customer.subscription.updated',
        created: CREATED,
        data: { object: { id: 'sub_1', status: 'active' } },
      })
      .mockResolvedValueOnce({
        type: 'customer.subscription.updated',
        created: earlierEventCreated,
        data: { object: { id: 'sub_1', status: 'past_due' } },
      });
    const { POST } = await import('@/app/api/subscriptions/webhook/route');
    await POST(post({ type: 'customer.subscription.updated' }));
    await POST(post({ type: 'customer.subscription.updated' }));
    expect(mockSyncSubscription).toHaveBeenNthCalledWith(1, { id: 'sub_1', status: 'active' }, CREATED_AT);
    expect(mockSyncSubscription).toHaveBeenNthCalledWith(
      2,
      { id: 'sub_1', status: 'past_due' },
      new Date(earlierEventCreated * 1000)
    );
  });
});
