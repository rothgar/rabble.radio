// tests/lib/tips.test.ts
//
// src/lib/tips.ts validates the tip amount, starts the Stripe Checkout
// session and the pending Tip row, then flips it to paid/expired from the
// webhook and stamps the host's first tip (User.firstTipAt).

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  createTipCheckoutSession: vi.fn(),
  tipCreate: vi.fn(),
  tipFindUnique: vi.fn(),
  tipUpdate: vi.fn(),
  tipUpdateMany: vi.fn(),
  userUpdateMany: vi.fn(),
}));

vi.mock('@/lib/payments', () => ({
  createTipCheckoutSession: m.createTipCheckoutSession,
  TIP_MIN_CENTS: 100,
  TIP_MAX_CENTS: 50_000,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    tip: { create: m.tipCreate, findUnique: m.tipFindUnique, update: m.tipUpdate, updateMany: m.tipUpdateMany },
    user: { updateMany: m.userUpdateMany },
  },
}));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { startTip, markTipPaid, expireTip, TipValidationError } from '@/lib/tips';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('startTip', () => {
  it('rejects a non-integer or out-of-range amount without calling Stripe', async () => {
    const base = { hostDid: 'did:h', hostName: 'Host', successUrl: 'u', cancelUrl: 'u' };
    await expect(startTip({ ...base, amountCents: 50 })).rejects.toThrow(TipValidationError);
    await expect(startTip({ ...base, amountCents: 12.5 })).rejects.toThrow(TipValidationError);
    await expect(startTip({ ...base, amountCents: 100_000 })).rejects.toThrow(TipValidationError);
    await expect(startTip({ ...base, amountCents: 'lots' })).rejects.toThrow(TipValidationError);
    expect(m.createTipCheckoutSession).not.toHaveBeenCalled();
    expect(m.tipCreate).not.toHaveBeenCalled();
  });

  it('creates the Checkout session and the pending Tip row', async () => {
    m.createTipCheckoutSession.mockResolvedValue({ id: 'cs_1', url: 'https://checkout.stripe.com/pay/cs_1' });
    const result = await startTip({
      hostDid: 'did:h',
      hostName: 'Host',
      spaceId: 'sp1',
      amountCents: 500,
      successUrl: 'https://rabble.radio/show/sp1?tip=success',
      cancelUrl: 'https://rabble.radio/show/sp1?tip=cancelled',
    });
    expect(result).toEqual({ url: 'https://checkout.stripe.com/pay/cs_1' });
    expect(m.tipCreate).toHaveBeenCalledWith({
      data: { hostDid: 'did:h', spaceId: 'sp1', amountCents: 500, stripeCheckoutSessionId: 'cs_1' },
    });
  });
});

describe('markTipPaid', () => {
  it('ignores an unrecognised Checkout session id', async () => {
    m.tipFindUnique.mockResolvedValue(null);
    await markTipPaid('cs_unknown', 'pi_1');
    expect(m.tipUpdate).not.toHaveBeenCalled();
    expect(m.userUpdateMany).not.toHaveBeenCalled();
  });

  it('is idempotent once already paid', async () => {
    m.tipFindUnique.mockResolvedValue({ id: 't1', hostDid: 'did:h', status: 'paid' });
    await markTipPaid('cs_1', 'pi_1');
    expect(m.tipUpdate).not.toHaveBeenCalled();
  });

  it('marks the tip paid and stamps the host’s first tip', async () => {
    m.tipFindUnique.mockResolvedValue({ id: 't1', hostDid: 'did:h', status: 'pending' });
    await markTipPaid('cs_1', 'pi_1');
    expect(m.tipUpdate).toHaveBeenCalledWith({
      where: { id: 't1' },
      data: { status: 'paid', paidAt: expect.any(Date), stripePaymentIntentId: 'pi_1' },
    });
    expect(m.userUpdateMany).toHaveBeenCalledWith({
      where: { did: 'did:h', firstTipAt: null },
      data: { firstTipAt: expect.any(Date) },
    });
  });
});

describe('expireTip', () => {
  it('only touches a tip still pending', async () => {
    await expireTip('cs_1', 'expired');
    expect(m.tipUpdateMany).toHaveBeenCalledWith({
      where: { stripeCheckoutSessionId: 'cs_1', status: 'pending' },
      data: { status: 'expired' },
    });
  });

  it('records a failed delayed payment method', async () => {
    await expireTip('cs_2', 'failed');
    expect(m.tipUpdateMany).toHaveBeenCalledWith({
      where: { stripeCheckoutSessionId: 'cs_2', status: 'pending' },
      data: { status: 'failed' },
    });
  });
});
