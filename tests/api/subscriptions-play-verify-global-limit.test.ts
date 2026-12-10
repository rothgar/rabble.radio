// tests/api/subscriptions-play-verify-global-limit.test.ts — POST /api/subscriptions/play/verify
//
// Guards the hard deployment-wide ceiling on verify calls: no matter how many
// accounts take part, the calls that can reach Google in a minute stay bounded
// by MAX_GOOGLE_CALLS_PER_MINUTE, so a fleet of throwaway accounts cannot spend
// the shared Android Publisher quota. Part of the bound is reserved for
// accounts with no recent refused attempt, so a fleet of looping accounts
// cannot starve an honest buyer out of verification (issue #901).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { m, GooglePlayConfigError, GooglePlayApiError, state } = vi.hoisted(() => {
  class GooglePlayConfigError extends Error {}
  class GooglePlayApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  }
  return {
    m: {
      getCurrentUser: vi.fn(),
      playConfigured: vi.fn(),
      getSubscriptionV2: vi.fn(),
      acknowledgeSubscription: vi.fn(async () => undefined),
      planForProductId: vi.fn(),
      syncPlaySubscription: vi.fn(async () => undefined),
      getOrCreatePlayAccountId: vi.fn(),
      testPurchasesAllowed: vi.fn(),
    },
    GooglePlayConfigError,
    GooglePlayApiError,
    state: {
      perAccountFailures: {} as Record<string, number>,
      callsByDid: {} as Record<string, number>,
    },
  };
});

vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/google-play', () => ({
  playConfigured: m.playConfigured,
  getSubscriptionV2: m.getSubscriptionV2,
  acknowledgeSubscription: m.acknowledgeSubscription,
  planForProductId: m.planForProductId,
  testPurchasesAllowed: m.testPurchasesAllowed,
  GooglePlayConfigError,
  GooglePlayApiError,
}));
vi.mock('@/lib/subscriptions', () => ({
  syncPlaySubscription: m.syncPlaySubscription,
  getOrCreatePlayAccountId: m.getOrCreatePlayAccountId,
}));
vi.mock('@/lib/db', () => ({
  toSqliteIso: (d: Date) => d.toISOString().replace('Z', '+00:00'),
  prisma: {
    playVerifyFailure: {
      count: vi.fn(async (arg: { where: { did?: string } }) =>
        arg.where.did ? state.perAccountFailures[arg.where.did] ?? 0 : 0
      ),
      create: vi.fn(async ({ data }: { data: { did: string } }) => {
        state.perAccountFailures[data.did] = (state.perAccountFailures[data.did] ?? 0) + 1;
        return {};
      }),
    },
    $executeRaw: vi.fn(async (_s: TemplateStringsArray, ...args: unknown[]) => {
      // Emulate the atomic INSERT ... SELECT ... WHERE. The bound numbers are
      // the per-account limit, the full ceiling, and the reduced ceiling; the
      // SQL's CASE picks the full ceiling only for a clean account (no prior
      // call and no recorded refusal).
      const did = args[1] as string;
      const [perAccountLimit, fullCeiling, reducedCeiling] = args.filter((a) => typeof a === 'number') as [number, number, number];
      const priorCalls = state.callsByDid[did] ?? 0;
      const clean = priorCalls === 0 && (state.perAccountFailures[did] ?? 0) === 0;
      const ceiling = clean ? fullCeiling : reducedCeiling;
      if (priorCalls >= perAccountLimit) return 0;
      const totalCalls = Object.values(state.callsByDid).reduce((a, b) => a + b, 0);
      if (totalCalls >= ceiling) return 0;
      state.callsByDid[did] = priorCalls + 1;
      return 1;
    }),
  },
}));

import { POST } from '@/app/api/subscriptions/play/verify/route';
import { MAX_GOOGLE_CALLS_PER_MINUTE } from '@/lib/play-verify-limit';

function post(purchaseToken: string): NextRequest {
  return new NextRequest('http://localhost/api/subscriptions/play/verify', {
    method: 'POST',
    body: JSON.stringify({ purchaseToken }),
    headers: { 'content-type': 'application/json' },
  });
}

function subscription() {
  return {
    subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE',
    lineItems: [{ productId: 'plus', expiryTime: '2027-01-04T12:00:00Z' }],
    acknowledgementState: 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
    externalAccountIdentifiers: { obfuscatedExternalAccountId: 'account-1' },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.perAccountFailures = {};
  state.callsByDid = {};
  m.playConfigured.mockReturnValue(true);
  m.getOrCreatePlayAccountId.mockResolvedValue('account-1');
  m.planForProductId.mockReturnValue('plus');
  m.testPurchasesAllowed.mockReturnValue(false);
});

describe('POST /api/subscriptions/play/verify global limit', () => {
  it('bounds the calls reaching Google however many accounts take part', async () => {
    // 1000 distinct accounts x 5 calls each = 5000 attempts in one minute,
    // every one of them a valid purchase. The hard ceiling, not the number of
    // accounts, decides how many of them reach Google.
    m.getSubscriptionV2.mockResolvedValue(subscription());
    for (let a = 0; a < 1000; a++) {
      const did = `did:plc:attacker-${a}`;
      m.getCurrentUser.mockResolvedValue({ did, handle: `a${a}.test`, displayName: 'A' });
      for (let i = 0; i < 5; i++) {
        await POST(post(`tok-${a}-${i}`));
      }
    }
    const reached = m.getSubscriptionV2.mock.calls.length;
    expect(reached).toBeLessThanOrEqual(MAX_GOOGLE_CALLS_PER_MINUTE);
    expect(reached).toBeGreaterThan(0);
  });

  it('an honest buyer still gets through after a fleet of looping junk has run', async () => {
    // A fleet of looping accounts, each presenting a token Google rejects.
    // 100 accounts x 3 effective calls (backed off after 3) = 300 potential
    // calls, which presses the 200 ceiling a refused account draws from;
    // without the buyer-reserved share the fleet would fill the whole ceiling
    // and lock the buyer out, so this only passes with the reservation in
    // place. The reservation binds accounts that already have a recorded
    // refusal (the looping accounts here); a fleet of *fresh* first-attempts
    // is a documented, accepted limitation (see REVIEW.md, play-verify-limit).
    m.getSubscriptionV2.mockRejectedValue(new GooglePlayApiError('rejected by Google', 404));
    for (let a = 0; a < 100; a++) {
      const did = `did:plc:attacker-${a}`;
      m.getCurrentUser.mockResolvedValue({ did, handle: `a${a}.test`, displayName: 'A' });
      for (let i = 0; i < 5; i++) {
        await POST(post(`tok-${a}-${i}`));
      }
    }

    // Now an honest buyer arrives. Their token verifies, so they have no
    // recorded refusals and draw from the part of the ceiling reserved for
    // accounts with no recent refused attempt.
    m.getSubscriptionV2.mockResolvedValue(subscription());
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:buyer', handle: 'buyer.test', displayName: 'B' });
    const res = await POST(post('tok-buyer'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, plan: 'plus' });

    // The fleet, by contrast, is still throttled: a further call from a
    // backed-off attacker is refused, so the buyer gets through precisely
    // because the junk fleet is held to its (smaller) share of the ceiling.
    m.getSubscriptionV2.mockRejectedValue(new GooglePlayApiError('rejected by Google', 404));
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:attacker-0', handle: 'a0.test', displayName: 'A' });
    const refused = await POST(post('tok-refused'));
    expect(refused.status).toBe(429);
  });

  it('rejects an oversized token at validation so a fleet cannot fill the ceiling', async () => {
    // A token longer than any real purchase token is rejected at validation,
    // before it can reach Google or spend a slot. Without that check it would
    // fail at the transport level (a plain Error, not a GooglePlayApiError),
    // record no refusal, and a fleet of such accounts would fill the whole
    // ceiling and starve an honest buyer.
    const oversized = 'x'.repeat(2048);
    // If it ever did reach Google it would fail at the transport level, not as
    // a GooglePlayApiError — this is what the pre-fix path saw.
    m.getSubscriptionV2.mockRejectedValue(new Error('request entity too large'));
    for (let a = 0; a < 60; a++) {
      const did = `did:plc:attacker-${a}`;
      m.getCurrentUser.mockResolvedValue({ did, handle: `a${a}.test`, displayName: 'A' });
      for (let i = 0; i < 5; i++) {
        const res = await POST(post(oversized));
        expect(res.status).toBe(400);
      }
    }
    // Nothing reached Google, so no slot was spent and the ceiling is intact.
    expect(m.getSubscriptionV2).not.toHaveBeenCalled();

    // An honest buyer still gets through: the oversized tokens consumed no
    // share of the ceiling.
    m.getSubscriptionV2.mockResolvedValue(subscription());
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:buyer', handle: 'buyer.test', displayName: 'B' });
    const res = await POST(post('tok-buyer'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, plan: 'plus' });
  });

  it('rejects a lone-surrogate token at validation so a fleet cannot fill the ceiling', async () => {
    // A lone surrogate is not valid UTF-16: encodeURIComponent throws a
    // URIError (a plain Error, not a GooglePlayApiError) before the request
    // reaches Google, so no refusal would be recorded and a fleet of such
    // accounts would hold the whole ceiling for free. It must be rejected at
    // validation instead.
    const loneSurrogate = String.fromCharCode(0xd800);
    // If it ever did reach Google it would fail at the transport level, not as
    // a GooglePlayApiError — this is what the pre-fix path saw.
    m.getSubscriptionV2.mockRejectedValue(new Error('URIError: URI malformed'));
    for (let a = 0; a < 60; a++) {
      const did = `did:plc:attacker-${a}`;
      m.getCurrentUser.mockResolvedValue({ did, handle: `a${a}.test`, displayName: 'A' });
      for (let i = 0; i < 5; i++) {
        const res = await POST(post(loneSurrogate));
        expect(res.status).toBe(400);
      }
    }
    // Nothing reached Google, so no slot was spent and the ceiling is intact.
    expect(m.getSubscriptionV2).not.toHaveBeenCalled();

    // An honest buyer still gets through: the fleet of malformed tokens
    // consumed no share of the ceiling.
    m.getSubscriptionV2.mockResolvedValue(subscription());
    m.getCurrentUser.mockResolvedValue({ did: 'did:plc:buyer', handle: 'buyer.test', displayName: 'B' });
    const res = await POST(post('tok-buyer'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, plan: 'plus' });
  });
});
