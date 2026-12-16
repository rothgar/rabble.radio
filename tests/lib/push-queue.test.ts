// tests/lib/push-queue.test.ts
//
// Covers the queue-based fan-out (issue #972): paging a large fan-out across
// queue messages, redelivery idempotency, the access filter, and which
// fan-outs a show event triggers.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  // prisma
  reminderFindMany: vi.fn(),
  reminderUpdateMany: vi.fn(),
  hostFollowFindMany: vi.fn(),
  hostFollowUpdateMany: vi.fn(),
  showFollowFindMany: vi.fn(),
  showFollowUpdateMany: vi.fn(),
  subFindMany: vi.fn(),
  deviceFindMany: vi.fn(),
  // spaces
  getSpaceById: vi.fn(),
  defaultPublicOrigin: vi.fn(() => 'https://rabble.rodeo'),
  // follows / users
  getPresentIdentities: vi.fn(async () => new Map<string, string[]>()),
  getUserLocales: vi.fn(async () => new Map<string, string>()),
  // push
  filterAccessibleRecipients: vi.fn(async (_s: unknown, r: { did: string }[]) => r),
  onAirTextByLocale: vi.fn(),
  // Bare vi.fn() (no inline implementation) keeps the mock's inferred type
  // the default any-args Procedure, so mock.calls stays indexable without
  // an explicit `any` cast; beforeEach sets the default resolved value.
  sendToSubscription: vi.fn(),
  sendToDevice: vi.fn(),
  // workers queue context
  cfEnv: {} as Record<string, unknown>,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    showReminder: { findMany: m.reminderFindMany, updateMany: m.reminderUpdateMany },
    hostFollow: { findMany: m.hostFollowFindMany, updateMany: m.hostFollowUpdateMany },
    showFollow: { findMany: m.showFollowFindMany, updateMany: m.showFollowUpdateMany },
    pushSubscription: { findMany: m.subFindMany },
    deviceToken: { findMany: m.deviceFindMany },
  },
}));
vi.mock('@/lib/spaces', () => ({
  getSpaceById: m.getSpaceById,
  defaultPublicOrigin: m.defaultPublicOrigin,
}));
vi.mock('@/lib/follows', () => ({ getPresentIdentities: m.getPresentIdentities }));
vi.mock('@/lib/users', () => ({ getUserLocales: m.getUserLocales }));
vi.mock('@/lib/push', () => ({
  filterAccessibleRecipients: m.filterAccessibleRecipients,
  onAirTextByLocale: m.onAirTextByLocale,
  sendToSubscription: m.sendToSubscription,
  sendToDevice: m.sendToDevice,
}));
vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => ({ env: m.cfEnv }),
}));

import {
  PUSH_PAGE_SIZE,
  enqueueFanoutMessage,
  enqueuePushEvent,
  planFanouts,
  processFanoutPage,
  type PushEventMessage,
  type PushFanoutMessage,
} from '@/lib/push-queue';

const SPACE = {
  id: 'sp1',
  hostId: 'did:host',
  audience: 'public',
  title: 'Test Show',
  scheduledAt: null,
  host: { did: 'did:host', handle: 'host.test', displayName: 'Host' },
};

const EVENT_TIME = 1_700_000_000_000;

function baseMsg(over: Partial<PushEventMessage> = {}): PushEventMessage {
  return {
    kind: 'on_air',
    spaceId: 'sp1',
    eventTime: EVENT_TIME,
    hostDid: 'did:host',
    hostHandle: 'host.test',
    hostDisplayName: null,
    ...over,
  };
}

/** A fan-out page message for a given fan-out and cursor. */
function pageMsg(fanout: PushFanoutMessage['fanout'], afterDid: string | null): PushFanoutMessage {
  return { ...baseMsg(), fanout, afterDid };
}

/**
 * Drive processFanoutPage to exhaustion, feeding each page's cursor back in,
 * the way the queue consumer (custom-worker.ts -> /api/push/fanout) does.
 */
async function drain(fanout: PushFanoutMessage['fanout']): Promise<number> {
  let afterDid: string | null = null;
  let pages = 0;
  for (;;) {
    const r = await processFanoutPage({ ...pageMsg(fanout, afterDid) });
    pages += 1;
    if (!r.hasMore) return pages;
    afterDid = r.lastDid;
    if (pages > 1000) throw new Error('runaway paging in test');
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  m.cfEnv = {};
  m.getSpaceById.mockResolvedValue(SPACE);
  m.getPresentIdentities.mockResolvedValue(new Map());
  m.getUserLocales.mockResolvedValue(new Map());
  m.subFindMany.mockResolvedValue([]);
  m.deviceFindMany.mockResolvedValue([]);
  m.sendToSubscription.mockResolvedValue(true);
  m.sendToDevice.mockResolvedValue(true);
  // Default: every recipient is accessible (the restricted/blocked test
  // overrides this per-test).
  m.filterAccessibleRecipients.mockImplementation(async (_s, r) => r);
  // One 'en' entry is enough: every recipient falls back to DEFAULT_LOCALE.
  m.onAirTextByLocale.mockImplementation(async (build) => {
    const t = (key: string, params?: Record<string, unknown>) => `${key}:${params?.title ?? ''}`;
    return new Map([['en', build(t)]]);
  });
});

describe('planFanouts', () => {
  it('on-air: reminders always, host/show followers only when the audience admits them', async () => {
    m.getSpaceById.mockResolvedValue({ ...SPACE, audience: 'public' });
    await expect(planFanouts(baseMsg())).resolves.toEqual([
      'reminders',
      'host_follows',
      'show_follows',
    ]);
  });

  it('on-air: a followers/following audience also gets the follower fan-outs', async () => {
    m.getSpaceById.mockResolvedValue({ ...SPACE, audience: 'followers' });
    await expect(planFanouts(baseMsg())).resolves.toEqual([
      'reminders',
      'host_follows',
      'show_follows',
    ]);
  });

  it('on-air: an "invited"-only audience gets reminders only', async () => {
    m.getSpaceById.mockResolvedValue({ ...SPACE, audience: 'invited' });
    await expect(planFanouts(baseMsg())).resolves.toEqual(['reminders']);
  });

  it('on-air: an audience this build does not recognise fails closed to reminders only', async () => {
    m.getSpaceById.mockResolvedValue({ ...SPACE, audience: 'public,streaming' });
    await expect(planFanouts(baseMsg())).resolves.toEqual(['reminders']);
  });

  it('scheduled: only the host-follower fan-out', async () => {
    m.getSpaceById.mockResolvedValue(SPACE);
    await expect(planFanouts(baseMsg({ kind: 'scheduled' }))).resolves.toEqual([
      'scheduled_host_follows',
    ]);
  });

  it('a missing space fans out to nothing', async () => {
    m.getSpaceById.mockResolvedValue(null);
    await expect(planFanouts(baseMsg())).resolves.toEqual([]);
  });
});

describe('processFanoutPage paging', () => {
  it('notifies everyone exactly once across pages when there are more recipients than one page', async () => {
    const N = 250; // > PUSH_PAGE_SIZE, so it spans multiple pages
    const all = Array.from({ length: N }, (_, i) => `did:u${String(i).padStart(3, '0')}`);
    const notified = new Set<string>();

    // Simulate the DB: "due" = not yet marked, ordered by did, past the cursor.
    m.hostFollowFindMany.mockImplementation(({ where, take }) => {
      const after: string | null = where.did?.gt ?? null;
      const due = all.filter((d) => !notified.has(d) && (after === null || d > after));
      return Promise.resolve(due.slice(0, take).map((did) => ({ did })));
    });
    m.hostFollowUpdateMany.mockImplementation(({ where }) => {
      for (const d of where.did.in) notified.add(d);
      return Promise.resolve({ count: where.did.in.length });
    });
    // One browser subscription per recipient.
    m.subFindMany.mockImplementation(({ where }) =>
      Promise.resolve(
        where.did.in.map((d: string) => ({
          id: `sub-${d}`,
          endpoint: `https://push/${d}`,
          p256dh: 'p',
          auth: 'a',
          failures: 0,
          did: d,
        }))
      )
    );

    const pages = await drain('host_follows');

    // 250 recipients at 100/page is 3 pages (100 + 100 + 50).
    expect(pages).toBe(3);
    // Every recipient was marked exactly once.
    const marked = m.hostFollowUpdateMany.mock.calls.flatMap((c) => c[0].where.did.in);
    expect(marked).toHaveLength(N);
    expect(new Set(marked).size).toBe(N);
    expect([...marked].sort()).toEqual([...all].sort());
    // And every one of them was actually sent to.
    expect(m.sendToSubscription).toHaveBeenCalledTimes(N);
  });

  it('a redelivered page sends nothing a second time', async () => {
    const all = Array.from({ length: 50 }, (_, i) => `did:u${String(i).padStart(3, '0')}`);
    const notified = new Set<string>();
    m.hostFollowFindMany.mockImplementation(({ where }) => {
      const after: string | null = where.did?.gt ?? null;
      const due = all.filter((d) => !notified.has(d) && (after === null || d > after));
      return Promise.resolve(due.slice(0, PUSH_PAGE_SIZE + 1).map((did) => ({ did })));
    });
    m.hostFollowUpdateMany.mockImplementation(({ where }) => {
      for (const d of where.did.in) notified.add(d);
      return Promise.resolve({ count: where.did.in.length });
    });
    m.subFindMany.mockImplementation(({ where }) =>
      Promise.resolve(
        where.did.in.map((d: string) => ({
          id: `sub-${d}`,
          endpoint: `https://push/${d}`,
          p256dh: 'p',
          auth: 'a',
          failures: 0,
          did: d,
        }))
      )
    );

    const first = await processFanoutPage(pageMsg('host_follows', null));
    expect(first.delivered).toBe(50);
    expect(m.sendToSubscription).toHaveBeenCalledTimes(50);

    // The queue redelivers the same page: everyone is already marked, so
    // nothing is due and nothing is sent a second time.
    const again = await processFanoutPage(pageMsg('host_follows', null));
    expect(again).toEqual({ hasMore: false, lastDid: null, users: 0, delivered: 0 });
    expect(m.sendToSubscription).toHaveBeenCalledTimes(50); // still 50, not 100
  });

  it('excludes recipients the access filter rejects, and does not mark them', async () => {
    // Three due followers; the filter drops the middle one (blocked/restricted).
    m.hostFollowFindMany.mockResolvedValue([
      { did: 'did:a' },
      { did: 'did:b' },
      { did: 'did:c' },
    ]);
    m.filterAccessibleRecipients.mockImplementation(async (_s, r) =>
      r.filter((x) => x.did !== 'did:b')
    );
    m.subFindMany.mockImplementation(({ where }) =>
      Promise.resolve(
        where.did.in.map((d: string) => ({
          id: `sub-${d}`,
          endpoint: `https://push/${d}`,
          p256dh: 'p',
          auth: 'a',
          failures: 0,
          did: d,
        }))
      )
    );

    const out = await processFanoutPage(pageMsg('host_follows', null));
    expect(out.users).toBe(2);
    expect(out.delivered).toBe(2);

    // Only the two accessible recipients were sent to and marked; did:b was not.
    const sentDids = m.sendToSubscription.mock.calls
      .map((c) => c[0].did)
      .sort();
    expect(sentDids).toEqual(['did:a', 'did:c']);
    expect(m.hostFollowUpdateMany).toHaveBeenCalledTimes(1);
    expect(m.hostFollowUpdateMany.mock.calls[0][0].where.did.in.sort()).toEqual([
      'did:a',
      'did:c',
    ]);
  });

  it('skips recipients already present in the room for host/show followers', async () => {
    m.hostFollowFindMany.mockResolvedValue([
      { did: 'did:present' },
      { did: 'did:away' },
    ]);
    m.getPresentIdentities.mockResolvedValue(new Map([['sp1', ['did:present']]]));
    m.subFindMany.mockImplementation(({ where }) =>
      Promise.resolve(
        where.did.in.map((d: string) => ({
          id: `sub-${d}`,
          endpoint: `https://push/${d}`,
          p256dh: 'p',
          auth: 'a',
          failures: 0,
          did: d,
        }))
      )
    );

    const out = await processFanoutPage(pageMsg('host_follows', null));
    expect(out.users).toBe(1);
    // Only the absent follower is sent to and marked.
    const sentDids = m.sendToSubscription.mock.calls.map((c) => c[0].did);
    expect(sentDids).toEqual(['did:away']);
    expect(m.hostFollowUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { hostDid: 'did:host', did: { in: ['did:away'] } } })
    );
  });

  it('scheduled_host_follows is fire-and-forget: it notifies but never marks notifiedAt', async () => {
    m.hostFollowFindMany.mockResolvedValue([{ did: 'did:a' }, { did: 'did:b' }]);
    m.subFindMany.mockImplementation(({ where }) =>
      Promise.resolve(
        where.did.in.map((d: string) => ({
          id: `sub-${d}`,
          endpoint: `https://push/${d}`,
          p256dh: 'p',
          auth: 'a',
          failures: 0,
          did: d,
        }))
      )
    );

    const out = await processFanoutPage(pageMsg('scheduled_host_follows', null));
    expect(out.users).toBe(2);
    expect(out.delivered).toBe(2);
    // Fire-and-forget: no notifiedAt is written for a scheduled-show notice.
    expect(m.hostFollowUpdateMany).not.toHaveBeenCalled();
  });

  it('never throws: a DB failure yields an empty result, not a throw', async () => {
    m.getSpaceById.mockRejectedValueOnce(new Error('d1 down'));
    const out = await processFanoutPage(pageMsg('host_follows', null));
    expect(out).toEqual({ hasMore: false, lastDid: null, users: 0, delivered: 0 });
  });

  it('bell-gates the queue fan-out: host and scheduled host follows only load bell-on follows', async () => {
    m.hostFollowFindMany.mockResolvedValue([]);

    await processFanoutPage(pageMsg('host_follows', null));
    expect(m.hostFollowFindMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ hostDid: 'did:host', notify: true }),
      })
    );

    m.hostFollowFindMany.mockClear();
    await processFanoutPage(pageMsg('scheduled_host_follows', null));
    expect(m.hostFollowFindMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ hostDid: 'did:host', notify: true }),
      })
    );
  });
});

describe('enqueuePushEvent / enqueueFanoutMessage', () => {
  it('enqueues the trigger message onto PUSH_NOTIFY_QUEUE', () => {
    const send = vi.fn();
    m.cfEnv = { PUSH_NOTIFY_QUEUE: { send } };
    enqueuePushEvent('on_air', 'sp1', { did: 'did:h', handle: 'h', displayName: 'H' }, 123);
    expect(send).toHaveBeenCalledWith({
      kind: 'on_air',
      spaceId: 'sp1',
      eventTime: 123,
      hostDid: 'did:h',
      hostHandle: 'h',
      hostDisplayName: 'H',
    });
  });

  it('enqueues a fan-out page message', () => {
    const send = vi.fn();
    m.cfEnv = { PUSH_NOTIFY_QUEUE: { send } };
    enqueueFanoutMessage({ ...baseMsg(), fanout: 'host_follows', afterDid: 'did:x' });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ fanout: 'host_follows', afterDid: 'did:x' })
    );
  });

  it('is a silent no-op when there is no queue binding (tests, next dev)', () => {
    m.cfEnv = {};
    expect(() =>
      enqueuePushEvent('on_air', 'sp1', { did: 'd', handle: 'h', displayName: null })
    ).not.toThrow();
  });
});
