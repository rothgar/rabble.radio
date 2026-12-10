import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaySubscriptionV2 } from '@/lib/google-play';

const {
  mockFindFirstSubscription,
  mockCreateSubscription,
  mockUpdateManySubscription,
  mockFindUniqueUser,
  mockUpdateManyUser,
} = vi.hoisted(() => ({
  mockFindFirstSubscription: vi.fn(),
  mockCreateSubscription: vi.fn(async () => undefined),
  mockUpdateManySubscription: vi.fn(async () => ({ count: 1 })),
  mockFindUniqueUser: vi.fn(),
  mockUpdateManyUser: vi.fn(async () => ({ count: 1 })),
}));

vi.mock('stripe', () => {
  class MockStripe {
    static createFetchHttpClient = vi.fn(() => ({ client: 'fetch' }));
    static createSubtleCryptoProvider = vi.fn(() => ({ provider: 'subtle' }));
    constructor(public key: string) {}
  }
  return { default: MockStripe };
});

vi.mock('@/lib/db', () => ({
  prisma: {
    subscription: { findFirst: mockFindFirstSubscription, create: mockCreateSubscription, updateMany: mockUpdateManySubscription },
    user: { findUnique: mockFindUniqueUser, updateMany: mockUpdateManyUser, findFirst: vi.fn() },
  },
}));

vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

const ENV = { GOOGLE_PLAY_PRODUCT_PLUS: 'plus', GOOGLE_PLAY_PRODUCT_PRO: 'pro' };

function testPurchaseSubscription(overrides: Partial<PlaySubscriptionV2> = {}): PlaySubscriptionV2 {
  return {
    subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE',
    lineItems: [{ productId: 'plus', expiryTime: '2027-01-04T12:00:00.000Z', autoRenewingPlan: { autoRenewEnabled: true } }],
    acknowledgementState: 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
    testPurchase: true,
    ...overrides,
  } as PlaySubscriptionV2;
}

const T1 = new Date('2026-12-01T00:00:00Z');

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { vi.resetModules(); });

describe('syncPlaySubscription with a licence-tester purchase (testPurchase)', () => {
  it('does not grant a plan when the deployment has not opted in', async () => {
    mockFindFirstSubscription.mockResolvedValueOnce(null);
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription('did:plc:tester', 'token-test', testPurchaseSubscription(), T1, ENV);
    expect(mockCreateSubscription).not.toHaveBeenCalled();
    expect(mockUpdateManySubscription).not.toHaveBeenCalled();
  });

  it('grants the plan when the deployment opts in', async () => {
    mockFindFirstSubscription.mockResolvedValueOnce(null);
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription(
      'did:plc:tester',
      'token-test',
      testPurchaseSubscription(),
      T1,
      { ...ENV, GOOGLE_PLAY_ALLOW_TEST_PURCHASES: 'true' }
    );
    expect(mockCreateSubscription).toHaveBeenCalledTimes(1);
  });
});
