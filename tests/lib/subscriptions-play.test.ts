// tests/lib/subscriptions-play.test.ts
//
// syncPlaySubscription (src/lib/subscriptions.ts, issue #484): writing the
// shared Subscription table from a verified Play subscriptionsv2 response —
// purchase, renew, cancel-at-period-end, grace period, on-hold, expire, revoke,
// and duplicate/stale delivery. Each purchase token keeps its OWN row (keyed by
// the token), so one token's renewal/expiry/revoke never touches another token's
// plan. Also covers getOrCreatePlayAccountId/didForPlayAccountId, the did <->
// obfuscatedAccountId glue the verify and RTDN routes both use.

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

function playSubscription(overrides: Partial<PlaySubscriptionV2> = {}): PlaySubscriptionV2 {
  return {
    subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE',
    lineItems: [{ productId: 'plus', expiryTime: '2027-01-04T12:00:00.000Z', autoRenewingPlan: { autoRenewEnabled: true } }],
    acknowledgementState: 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
    ...overrides,
  };
}

const T1 = new Date('2026-12-01T00:00:00Z');
const T2 = new Date('2026-12-02T00:00:00Z');

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.resetModules();
});

describe('syncPlaySubscription', () => {
  it('purchase: creates the row when there is none for this token yet', async () => {
    mockFindFirstSubscription.mockResolvedValueOnce(null); // no row for this token yet
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription('did:plc:alice', 'token-1', playSubscription(), T1, ENV);
    expect(mockCreateSubscription).toHaveBeenCalledWith({
      data: {
        did: 'did:plc:alice',
        plan: 'plus',
        status: 'active',
        currentPeriodEnd: new Date('2027-01-04T12:00:00.000Z'),
        cancelAtPeriodEnd: false,
        lastEventAt: T1,
        provider: 'play',
        externalId: 'token-1',
      },
    });
  });

  it('skips a subscription on a product with no known plan', async () => {
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription(
      'did:plc:alice',
      'token-1',
      playSubscription({ lineItems: [{ productId: 'unknown' }] }),
      T1,
      ENV
    );
    expect(mockCreateSubscription).not.toHaveBeenCalled();
    expect(mockUpdateManySubscription).not.toHaveBeenCalled();
    expect(mockFindFirstSubscription).not.toHaveBeenCalled();
  });

  it('a new token for a did that already has a Play row gets its own row, leaving the other token alone', async () => {
    // token-2 arrives while token-1 already has a row: token-2 must get its OWN
    // row, not overwrite token-1's row in place.
    mockFindFirstSubscription.mockResolvedValueOnce(null); // no row for token-2 yet
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription(
      'did:plc:alice',
      'token-2',
      playSubscription({ lineItems: [{ productId: 'pro', expiryTime: '2027-02-04T12:00:00.000Z' }] }),
      T2,
      ENV
    );
    expect(mockCreateSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ externalId: 'token-2', plan: 'pro', did: 'did:plc:alice' }) })
    );
    expect(mockUpdateManySubscription).not.toHaveBeenCalled();
  });

  it('a new token with no row of its own creates one, and retires the linked (replaced) token', async () => {
    mockFindFirstSubscription.mockResolvedValueOnce(null); // no row for token-2 yet
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription('did:plc:alice', 'token-2', playSubscription({ linkedPurchaseToken: 'token-1' }), T2, ENV);
    // token-2 gets its own row...
    expect(mockCreateSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ externalId: 'token-2' }) })
    );
    // ...and the token it replaced (token-1) is retired.
    expect(mockUpdateManySubscription).toHaveBeenCalledWith({
      where: { provider: 'play', externalId: 'token-1', status: { notIn: ['canceled', 'incomplete_expired'] } },
      data: { status: 'canceled', cancelAtPeriodEnd: true, lastEventAt: T2 },
    });
  });

  it('two different tokens for the same did each keep their own row (no reconciliation)', async () => {
    // A second, independent token for the same did is a legitimate second
    // subscription: it creates its own row and never touches the first token's row.
    mockFindFirstSubscription.mockResolvedValueOnce(null); // no row for token-B yet
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription('did:plc:alice', 'token-B', playSubscription(), T1, ENV);
    expect(mockCreateSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ externalId: 'token-B' }) })
    );
    expect(mockUpdateManySubscription).not.toHaveBeenCalled();
  });

  it('a concurrent delivery of the same token that loses the create race reconciles against the winning row', async () => {
    mockFindFirstSubscription.mockResolvedValueOnce(null); // no row seen yet
    mockCreateSubscription.mockRejectedValueOnce({ code: 'P2002' }); // lost the create race
    mockUpdateManySubscription.mockResolvedValueOnce({ count: 1 }); // reconcile against the winner
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription('did:plc:alice', 'token-1', playSubscription(), T1, ENV);
    expect(mockCreateSubscription).toHaveBeenCalledTimes(1);
    expect(mockUpdateManySubscription).toHaveBeenCalledWith({
      where: expect.objectContaining({
        provider: 'play',
        externalId: 'token-1',
        status: { notIn: ['canceled', 'incomplete_expired'] },
      }),
      data: expect.objectContaining({ plan: 'plus' }),
    });
  });

  it('cancel: SUBSCRIPTION_STATE_CANCELED still grants (status active) but records cancelAtPeriodEnd', async () => {
    mockFindFirstSubscription.mockResolvedValueOnce(null);
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription('did:plc:alice', 'token-1', playSubscription({ subscriptionState: 'SUBSCRIPTION_STATE_CANCELED' }), T1, ENV);
    expect(mockCreateSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'active', cancelAtPeriodEnd: true }) })
    );
  });

  it('grace period: maps to past_due, still granting', async () => {
    mockFindFirstSubscription.mockResolvedValueOnce(null);
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription(
      'did:plc:alice',
      'token-1',
      playSubscription({ subscriptionState: 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD' }),
      T1,
      ENV
    );
    expect(mockCreateSubscription).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'past_due' }) }));
  });

  it('on hold: maps to unpaid, not granting', async () => {
    mockFindFirstSubscription.mockResolvedValueOnce(null);
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription('did:plc:alice', 'token-1', playSubscription({ subscriptionState: 'SUBSCRIPTION_STATE_ON_HOLD' }), T1, ENV);
    expect(mockCreateSubscription).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'unpaid' }) }));
  });

  it('expire: terminal, matching Stripe\'s terminal "canceled" so it is never resurrected', async () => {
    mockUpdateManySubscription.mockResolvedValueOnce({ count: 0 }); // no row holds this token yet
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription('did:plc:alice', 'token-1', playSubscription({ subscriptionState: 'SUBSCRIPTION_STATE_EXPIRED' }), T1, ENV);
    expect(mockCreateSubscription).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'canceled' }) }));
  });

  it('revoke: terminal the same way expire is', async () => {
    mockUpdateManySubscription.mockResolvedValueOnce({ count: 0 }); // no row holds this token yet
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription('did:plc:alice', 'token-1', playSubscription({ subscriptionState: 'SUBSCRIPTION_STATE_REVOKED' }), T1, ENV);
    expect(mockCreateSubscription).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'canceled' }) }));
  });

  it('applies a terminal event by token alone, reaching a row a did-based lookup would never pick (security audit)', async () => {
    mockUpdateManySubscription.mockResolvedValueOnce({ count: 1 });
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription('did:plc:alice', 'token-stranded', playSubscription({ subscriptionState: 'SUBSCRIPTION_STATE_EXPIRED' }), T2, ENV);
    // Keyed on the token alone — no did, no row id — so it reaches a row a
    // did-based lookup would never pick.
    expect(mockUpdateManySubscription).toHaveBeenCalledWith({
      where: { provider: 'play', externalId: 'token-stranded', status: { notIn: ['canceled', 'incomplete_expired'] } },
      data: expect.objectContaining({ status: 'canceled' }),
    });
  });

  it('never moves a row out of a terminal status', async () => {
    mockFindFirstSubscription.mockResolvedValueOnce({ id: 'row-1', status: 'canceled', lastEventAt: T1, externalId: 'token-1' });
    mockUpdateManySubscription.mockResolvedValueOnce({ count: 0 }); // guard rejects: row is terminal
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription('did:plc:alice', 'token-1', playSubscription({ subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE' }), T2, ENV);
    expect(mockCreateSubscription).not.toHaveBeenCalled();
  });

  it('skips a stale event older than the row\'s own last-applied event', async () => {
    mockFindFirstSubscription.mockResolvedValueOnce({ id: 'row-1', status: 'active', lastEventAt: T2, externalId: 'token-1' });
    mockUpdateManySubscription.mockResolvedValueOnce({ count: 0 }); // guard rejects: event older than lastEventAt
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription('did:plc:alice', 'token-1', playSubscription(), T1, ENV);
    expect(mockCreateSubscription).not.toHaveBeenCalled();
  });

  it('a new token for a did whose other token is terminal gets its own fresh row', async () => {
    // token-1's row is terminal; a brand-new token-2 gets its OWN row, not a
    // revival of token-1's terminal row.
    mockFindFirstSubscription.mockResolvedValueOnce(null); // no row for token-2 yet
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription('did:plc:alice', 'token-2', playSubscription(), T2, ENV);
    expect(mockCreateSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ externalId: 'token-2', status: 'active' }) })
    );
  });

  it('a terminal event for a token only ever writes that token\'s own row', async () => {
    mockUpdateManySubscription.mockResolvedValue({ count: 0 }); // token-1's row is already terminal: the guarded update matches nothing
    mockCreateSubscription.mockRejectedValueOnce({ code: 'P2002' }); // the token's row already exists
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription(
      'did:plc:alice',
      'token-1',
      playSubscription({ subscriptionState: 'SUBSCRIPTION_STATE_EXPIRED' }),
      T1,
      ENV
    );
    // Every write is keyed on token-1 itself: a terminal event for one token
    // never touches another token's row.
    expect(mockUpdateManySubscription).toHaveBeenCalledTimes(2);
    expect(mockUpdateManySubscription).toHaveBeenNthCalledWith(1, {
      where: { provider: 'play', externalId: 'token-1', status: { notIn: ['canceled', 'incomplete_expired'] } },
      data: expect.objectContaining({ status: 'canceled' }),
    });
    expect(mockUpdateManySubscription).toHaveBeenNthCalledWith(2, {
      where: { provider: 'play', externalId: 'token-1', status: { notIn: ['canceled', 'incomplete_expired'] } },
      data: expect.objectContaining({ status: 'canceled' }),
    });
  });

  it('a terminal event for the old token never cancels a row a concurrent sync has moved to the new token', async () => {
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    mockUpdateManySubscription.mockResolvedValue({ count: 1 });
    await syncPlaySubscription(
      'did:plc:alice',
      'token-t',
      playSubscription({ subscriptionState: 'SUBSCRIPTION_STATE_EXPIRED' }),
      T2,
      ENV
    );
    // The terminal path performs no read, so a concurrent sync cannot move the
    // row between a read and a write: the write is a single conditional update
    // keyed on the token itself.
    expect(mockFindFirstSubscription).not.toHaveBeenCalled();
    const terminalWrite = (
      mockUpdateManySubscription.mock.calls as unknown as Array<[{ where: unknown; data: { status?: string } }]>
    )
      .map(([args]) => args)
      .find((call) => call.data?.status === 'canceled');
    expect(terminalWrite).toBeDefined();
    expect(terminalWrite?.where).toEqual(expect.objectContaining({ externalId: 'token-t' }));
  });

  it("retires the linked token's row even when it belongs to a different did than the one being updated (security audit)", async () => {
    mockFindFirstSubscription.mockResolvedValueOnce({ id: 'row-bob', status: 'active', lastEventAt: T1, externalId: 'token-bob-new' });
    mockUpdateManySubscription.mockResolvedValueOnce({ count: 1 }); // main write to Bob's token row
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription('did:plc:bob', 'token-bob-new', playSubscription({ linkedPurchaseToken: 'token-alice' }), T2, ENV);
    expect(mockFindFirstSubscription).toHaveBeenCalledTimes(1);
    expect(mockUpdateManySubscription).toHaveBeenCalledTimes(2);
    // Main write is keyed on the token itself, not a row id.
    expect(mockUpdateManySubscription).toHaveBeenNthCalledWith(1, {
      where: expect.objectContaining({
        provider: 'play',
        externalId: 'token-bob-new',
        status: { notIn: ['canceled', 'incomplete_expired'] },
      }),
      data: expect.objectContaining({ did: 'did:plc:bob' }),
    });
    // The replaced token (alice's) is retired.
    expect(mockUpdateManySubscription).toHaveBeenNthCalledWith(2, {
      where: { provider: 'play', externalId: 'token-alice', status: { notIn: ['canceled', 'incomplete_expired'] } },
      data: { status: 'canceled', cancelAtPeriodEnd: true, lastEventAt: T2 },
    });
  });

  it("never retires the linked token's row when the main write was itself dropped as stale", async () => {
    mockFindFirstSubscription.mockResolvedValueOnce({ id: 'row-bob', status: 'active', lastEventAt: T2, externalId: 'token-bob-new' });
    mockUpdateManySubscription.mockResolvedValueOnce({ count: 0 }); // guard rejects: event older than lastEventAt
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription('did:plc:bob', 'token-bob-new', playSubscription({ linkedPurchaseToken: 'token-alice' }), T1, ENV);
    expect(mockUpdateManySubscription).toHaveBeenCalledTimes(1); // only the (rejected) main write; no retire call
  });

  it('duplicate: redelivering the same (idempotent) state writes it again harmlessly', async () => {
    mockFindFirstSubscription.mockResolvedValue({ id: 'row-1', status: 'active', lastEventAt: T1, externalId: 'token-1' });
    mockUpdateManySubscription.mockResolvedValueOnce({ count: 1 });
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription('did:plc:alice', 'token-1', playSubscription(), T1, ENV);
    expect(mockUpdateManySubscription).toHaveBeenCalledTimes(1);
  });

  // ---- Two concurrent tokens for one account (issue #912) ----

  it('two concurrent tokens for one did each keep their own row, so both keep granting', async () => {
    // First token (plus) lands...
    mockFindFirstSubscription.mockResolvedValueOnce(null); // no row for token-plus yet
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription(
      'did:plc:alice',
      'token-plus',
      playSubscription({ lineItems: [{ productId: 'plus', expiryTime: '2027-01-04T12:00:00.000Z', autoRenewingPlan: { autoRenewEnabled: true } }] }),
      T1,
      ENV
    );
    // ...then a second, independent token (pro) arrives for the same did.
    mockFindFirstSubscription.mockResolvedValueOnce(null); // no row for token-pro yet
    await syncPlaySubscription(
      'did:plc:alice',
      'token-pro',
      playSubscription({ lineItems: [{ productId: 'pro', expiryTime: '2027-02-04T12:00:00.000Z', autoRenewingPlan: { autoRenewEnabled: true } }] }),
      T2,
      ENV
    );
    // Both tokens got their own row; neither write touched the other token.
    expect(mockCreateSubscription).toHaveBeenCalledTimes(2);
    expect(mockCreateSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ externalId: 'token-plus', plan: 'plus' }) })
    );
    expect(mockCreateSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ externalId: 'token-pro', plan: 'pro' }) })
    );
    // No cross-token update: a second token never rewrites the first token's row.
    expect(mockUpdateManySubscription).not.toHaveBeenCalled();
  });

  it("expiring one token does not touch the other token's still-active row", async () => {
    // token-plus and token-pro both exist and are active; now token-plus expires.
    mockUpdateManySubscription.mockResolvedValueOnce({ count: 1 }); // only token-plus's own row matches
    const { syncPlaySubscription } = await import('@/lib/subscriptions');
    await syncPlaySubscription('did:plc:alice', 'token-plus', playSubscription({ subscriptionState: 'SUBSCRIPTION_STATE_EXPIRED' }), T2, ENV);
    // The terminal write is scoped to token-plus alone — token-pro's row is untouched.
    expect(mockUpdateManySubscription).toHaveBeenCalledWith({
      where: { provider: 'play', externalId: 'token-plus', status: { notIn: ['canceled', 'incomplete_expired'] } },
      data: expect.objectContaining({ status: 'canceled' }),
    });
  });
});

describe('getOrCreatePlayAccountId', () => {
  it('mints and saves a new id once, reusing it after', async () => {
    mockFindUniqueUser.mockResolvedValueOnce({ playAccountId: null });
    mockUpdateManyUser.mockResolvedValueOnce({ count: 1 });
    const { getOrCreatePlayAccountId } = await import('@/lib/subscriptions');
    const id = await getOrCreatePlayAccountId('did:plc:alice');
    expect(id).toBeTruthy();
    expect(mockUpdateManyUser).toHaveBeenCalledWith({
      where: { did: 'did:plc:alice', playAccountId: null },
      data: { playAccountId: id },
    });
  });

  it('returns the existing id without writing again', async () => {
    mockFindUniqueUser.mockResolvedValueOnce({ playAccountId: 'existing-id' });
    const { getOrCreatePlayAccountId } = await import('@/lib/subscriptions');
    await expect(getOrCreatePlayAccountId('did:plc:alice')).resolves.toBe('existing-id');
    expect(mockUpdateManyUser).not.toHaveBeenCalled();
  });

  it("a lost claim race re-reads the winner's id instead of overwriting it", async () => {
    mockFindUniqueUser
      .mockResolvedValueOnce({ playAccountId: null }) // first read: not minted yet
      .mockResolvedValueOnce({ playAccountId: 'winner-id' }); // re-read after losing the claim
    mockUpdateManyUser.mockResolvedValueOnce({ count: 0 }); // another isolate claimed it first
    const { getOrCreatePlayAccountId } = await import('@/lib/subscriptions');
    await expect(getOrCreatePlayAccountId('did:plc:alice')).resolves.toBe('winner-id');
  });
});

describe('didForPlayAccountId', () => {
  it('resolves the did behind an obfuscated account id, or null if it names no one', async () => {
    const { prisma } = await import('@/lib/db');
    vi.mocked(prisma.user.findFirst).mockResolvedValueOnce({ did: 'did:plc:alice' } as never);
    const { didForPlayAccountId } = await import('@/lib/subscriptions');
    await expect(didForPlayAccountId('account-1')).resolves.toBe('did:plc:alice');

    vi.mocked(prisma.user.findFirst).mockResolvedValueOnce(null);
    await expect(didForPlayAccountId('unknown')).resolves.toBeNull();
  });
});
