// tests/lib/payments.test.ts
//
// src/lib/payments.ts builds a fetch-based Stripe client and verifies
// webhooks without node:crypto. The `stripe` package is mocked so these
// exercise our config/caching logic, not a real network call.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockCreate, mockConstructEventAsync, mockCreateFetchHttpClient, mockCreateSubtleCryptoProvider } = vi.hoisted(
  () => ({
    mockCreate: vi.fn(),
    mockConstructEventAsync: vi.fn(),
    mockCreateFetchHttpClient: vi.fn(() => ({ client: 'fetch' })),
    mockCreateSubtleCryptoProvider: vi.fn(() => ({ provider: 'subtle' })),
  })
);

vi.mock('stripe', () => {
  class MockStripe {
    checkout = { sessions: { create: mockCreate } };
    webhooks = { constructEventAsync: mockConstructEventAsync };
    static createFetchHttpClient = mockCreateFetchHttpClient;
    static createSubtleCryptoProvider = mockCreateSubtleCryptoProvider;
    constructor(public key: string) {}
  }
  return { default: MockStripe };
});

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.resetModules();
});

describe('tipsEnabled', () => {
  it('reflects whether STRIPE_SECRET_KEY is set', async () => {
    const { tipsEnabled } = await import('@/lib/payments');
    expect(tipsEnabled({})).toBe(false);
    expect(tipsEnabled({ STRIPE_SECRET_KEY: '  ' })).toBe(false);
    expect(tipsEnabled({ STRIPE_SECRET_KEY: 'sk_test_123' })).toBe(true);
  });
});

describe('getStripeClient', () => {
  it('throws PaymentsConfigError when STRIPE_SECRET_KEY is unset', async () => {
    const { getStripeClient, PaymentsConfigError } = await import('@/lib/payments');
    expect(() => getStripeClient({})).toThrow(PaymentsConfigError);
  });

  it('builds the client on Stripe.createFetchHttpClient()', async () => {
    const { getStripeClient } = await import('@/lib/payments');
    getStripeClient({ STRIPE_SECRET_KEY: 'sk_test_123' });
    expect(mockCreateFetchHttpClient).toHaveBeenCalledTimes(1);
  });
});

describe('createTipCheckoutSession', () => {
  it('creates a Checkout session and returns its id and url', async () => {
    mockCreate.mockResolvedValue({ id: 'cs_1', url: 'https://checkout.stripe.com/pay/cs_1' });
    const { createTipCheckoutSession } = await import('@/lib/payments');
    const result = await createTipCheckoutSession(
      {
        hostDid: 'did:plc:host',
        hostName: 'Host',
        amountCents: 500,
        successUrl: 'https://rabble.radio/show/sp1?tip=success',
        cancelUrl: 'https://rabble.radio/show/sp1?tip=cancelled',
      },
      { STRIPE_SECRET_KEY: 'sk_test_123' }
    );
    expect(result).toEqual({ id: 'cs_1', url: 'https://checkout.stripe.com/pay/cs_1' });
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'payment',
        success_url: 'https://rabble.radio/show/sp1?tip=success',
        cancel_url: 'https://rabble.radio/show/sp1?tip=cancelled',
        metadata: { hostDid: 'did:plc:host', spaceId: '' },
        line_items: [
          expect.objectContaining({
            quantity: 1,
            price_data: expect.objectContaining({ currency: 'usd', unit_amount: 500 }),
          }),
        ],
      })
    );
  });

  it('throws PaymentsConfigError when Stripe returns no Checkout URL', async () => {
    mockCreate.mockResolvedValue({ id: 'cs_1', url: null });
    const { createTipCheckoutSession, PaymentsConfigError } = await import('@/lib/payments');
    await expect(
      createTipCheckoutSession(
        { hostDid: 'd', hostName: 'H', amountCents: 500, successUrl: 'u', cancelUrl: 'u' },
        { STRIPE_SECRET_KEY: 'sk_test_123' }
      )
    ).rejects.toThrow(PaymentsConfigError);
  });
});

describe('constructWebhookEvent', () => {
  it('throws PaymentsConfigError when STRIPE_WEBHOOK_SECRET is unset', async () => {
    const { constructWebhookEvent, PaymentsConfigError } = await import('@/lib/payments');
    await expect(constructWebhookEvent('{}', 'sig', { STRIPE_SECRET_KEY: 'sk_test_123' })).rejects.toThrow(
      PaymentsConfigError
    );
  });

  it('verifies with the SubtleCrypto provider, not node:crypto', async () => {
    mockConstructEventAsync.mockResolvedValue({ type: 'checkout.session.completed' });
    const { constructWebhookEvent } = await import('@/lib/payments');
    const event = await constructWebhookEvent('{"id":"evt_1"}', 'sig', {
      STRIPE_SECRET_KEY: 'sk_test_123',
      STRIPE_WEBHOOK_SECRET: 'whsec_123',
    });
    expect(event).toEqual({ type: 'checkout.session.completed' });
    expect(mockConstructEventAsync).toHaveBeenCalledWith(
      '{"id":"evt_1"}',
      'sig',
      'whsec_123',
      undefined,
      { provider: 'subtle' }
    );
    expect(mockCreateSubtleCryptoProvider).toHaveBeenCalledTimes(1);
  });
});
