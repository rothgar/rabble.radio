import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  reminderFindMany: vi.fn(),
  reminderUpdateMany: vi.fn(),
  stageBlockFindMany: vi.fn(),
  showInviteFindUnique: vi.fn(),
  showInviteFindMany: vi.fn(),
  subFindMany: vi.fn(),
  subUpdate: vi.fn(),
  deviceFindMany: vi.fn(),
  userFindMany: vi.fn(),
  getPresentIdentities: vi.fn(async () => new Map<string, string[]>()),
  getFollowedDids: vi.fn(async () => new Set<string>()),
  buildPushPayload: vi.fn(),
  sendFcmMessage: vi.fn(),
  fcmConfigured: vi.fn(),
  resetHostFollowNotifications: vi.fn(async () => undefined),
  resetShowFollowNotifications: vi.fn(async () => undefined),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    showReminder: { findMany: m.reminderFindMany, updateMany: m.reminderUpdateMany },
    stageBlock: { findMany: m.stageBlockFindMany },
    showInvite: { findUnique: m.showInviteFindUnique, findMany: m.showInviteFindMany },
    pushSubscription: { findMany: m.subFindMany, update: m.subUpdate },
    deviceToken: { findMany: m.deviceFindMany },
    user: { findMany: m.userFindMany },
  },
}));
vi.mock('@/lib/follows', () => ({
  getPresentIdentities: m.getPresentIdentities,
  getFollowedDids: m.getFollowedDids,
}));
vi.mock('@/lib/host-follows', () => ({ resetHostFollowNotifications: m.resetHostFollowNotifications }));
vi.mock('@/lib/show-follows', () => ({ resetShowFollowNotifications: m.resetShowFollowNotifications }));
vi.mock('@block65/webcrypto-web-push', () => ({ buildPushPayload: m.buildPushPayload }));
vi.mock('@/lib/fcm', () => ({ sendFcmMessage: m.sendFcmMessage, fcmConfigured: m.fcmConfigured }));

import { pushRemindersOnAir } from '@/lib/push';

const ENV = { VAPID_SUBJECT: 'mailto:x@y', VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv' };
const SUB = { id: 's1', endpoint: 'https://push.example/abc', p256dh: 'p', auth: 'a', failures: 0 };
const N = 150;
const recipients = () => Array.from({ length: N }, (_, i) => ({ did: `did:r${i}` }));
const okFetch = vi.fn(async () => new Response(null, { status: 201 })) as unknown as typeof fetch;

beforeEach(() => {
  vi.clearAllMocks();
  m.buildPushPayload.mockResolvedValue({ method: 'POST', headers: {}, body: new Uint8Array() });
  m.reminderUpdateMany.mockResolvedValue({ count: 1 });
  m.subUpdate.mockResolvedValue({});
  m.subFindMany.mockResolvedValue([SUB]);
  m.deviceFindMany.mockResolvedValue([]);
  m.userFindMany.mockResolvedValue([]);
  m.stageBlockFindMany.mockResolvedValue([]);
  m.fcmConfigured.mockReturnValue(false);
});

describe('issue #756: restricted go-live fan-out access checks', () => {
  it('loads the invite list in one batched query, not one findUnique per recipient (invited)', async () => {
    m.reminderFindMany.mockResolvedValue(recipients());
    m.showInviteFindUnique.mockResolvedValue({ spaceId: 'sp1' });
    // The batched read under test: one findMany returning every invitee.
    m.showInviteFindMany.mockResolvedValue(recipients().map(({ did }) => ({ did })));
    const out = await pushRemindersOnAir(
      { id: 'sp1', hostId: 'did:host', audience: 'invited', title: 'T', host: { handle: 'h' } },
      'https://rabble.rodeo', ENV, okFetch,
    );
    expect(out.users).toBe(N);
    // Regression guard (issue #756): the invite list must be read in one
    // batched query, not one findUnique per recipient.
    expect(
      m.showInviteFindUnique.mock.calls.length,
      'invite list should be read in one batched query, not one findUnique per recipient',
    ).toBeLessThanOrEqual(1);
  });

  it('runs the per-recipient getFollowedDids checks with capped concurrency, not one awaited after another (followers)', async () => {
    m.reminderFindMany.mockResolvedValue(recipients());
    let inFlight = 0;
    let maxInFlight = 0;
    m.getFollowedDids.mockImplementation(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await Promise.resolve(); // yield so concurrent calls overlap in the counter
      inFlight -= 1;
      return new Set(['did:host']);
    });
    await pushRemindersOnAir(
      { id: 'sp1', hostId: 'did:host', audience: 'followers', title: 'T', host: { handle: 'h' } },
      'https://rabble.rodeo', ENV, okFetch,
    );
    // One getFollowedDids per recipient — N of them, each carrying its own
    // FOLLOWS_BUDGET_MS (1200ms) network budget on a cold cache — but run with
    // capped concurrency instead of one awaited after another: more than one
    // in flight at once, never more than FANOUT_FOLLOW_CHECK_CONCURRENCY (8).
    expect(m.getFollowedDids.mock.calls.length).toBe(N);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(8);
  });
});
