// tests/lib/push.test.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  upsert: vi.fn(),
  findUnique: vi.fn(),
  deleteMany: vi.fn(),
  count: vi.fn(),
  findMany: vi.fn(),
  update: vi.fn(),
  deviceUpsert: vi.fn(),
  deviceFindUnique: vi.fn(),
  deviceDeleteMany: vi.fn(),
  deviceCount: vi.fn(),
  deviceFindMany: vi.fn(),
  deviceUpdate: vi.fn(),
  reminderFindMany: vi.fn(),
  reminderUpdateMany: vi.fn(),
  hostFollowFindMany: vi.fn(),
  hostFollowUpdateMany: vi.fn(),
  showFollowFindMany: vi.fn(),
  showFollowUpdateMany: vi.fn(),
  userFindMany: vi.fn(),
  stageBlockFindMany: vi.fn(),
  showInviteFindUnique: vi.fn(),
  showInviteFindMany: vi.fn(),
  resetHostFollowNotifications: vi.fn(async () => undefined),
  resetShowFollowNotifications: vi.fn(async () => undefined),
  getPresentIdentities: vi.fn(async () => new Map()),
  buildPushPayload: vi.fn(),
  sendFcmMessage: vi.fn(),
  fcmConfigured: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    pushSubscription: {
      upsert: m.upsert,
      findUnique: m.findUnique,
      deleteMany: m.deleteMany,
      count: m.count,
      findMany: m.findMany,
      update: m.update,
    },
    deviceToken: {
      upsert: m.deviceUpsert,
      findUnique: m.deviceFindUnique,
      deleteMany: m.deviceDeleteMany,
      count: m.deviceCount,
      findMany: m.deviceFindMany,
      update: m.deviceUpdate,
    },
    showReminder: { findMany: m.reminderFindMany, updateMany: m.reminderUpdateMany },
    hostFollow: { findMany: m.hostFollowFindMany, updateMany: m.hostFollowUpdateMany },
    showFollow: { findMany: m.showFollowFindMany, updateMany: m.showFollowUpdateMany },
    user: { findMany: m.userFindMany },
    stageBlock: { findMany: m.stageBlockFindMany },
    showInvite: { findUnique: m.showInviteFindUnique, findMany: m.showInviteFindMany },
  },
}));
vi.mock('@/lib/host-follows', () => ({ resetHostFollowNotifications: m.resetHostFollowNotifications }));
vi.mock('@/lib/show-follows', () => ({ resetShowFollowNotifications: m.resetShowFollowNotifications }));
vi.mock('@/lib/follows', () => ({ getPresentIdentities: m.getPresentIdentities }));
vi.mock('@block65/webcrypto-web-push', () => ({ buildPushPayload: m.buildPushPayload }));
vi.mock('@/lib/fcm', () => ({ sendFcmMessage: m.sendFcmMessage, fcmConfigured: m.fcmConfigured }));

import {
  parseDeviceToken,
  parseSubscription,
  pushHostFollowersOnAir,
  pushHostFollowersOnScheduled,
  pushRemindersOnAir,
  pushShowFollowersOnAir,
  PushValidationError,
  saveDeviceToken,
  saveSubscription,
  sendPushToUser,
  sendToDevice,
  sendToSubscription,
  vapidConfig,
} from '@/lib/push';
import { BIND_CHUNK_SIZE } from '@/lib/bind-limit';

const ENV = { VAPID_SUBJECT: 'mailto:x@y', VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv' };
const SUB = { id: 's1', endpoint: 'https://push.example/abc', p256dh: 'p', auth: 'a', failures: 0 };
const DEVICE = { id: 'd1', token: 'device-token', platform: 'android' as const, failures: 0 };

beforeEach(() => {
  vi.clearAllMocks();
  m.buildPushPayload.mockResolvedValue({ method: 'POST', headers: {}, body: new Uint8Array() });
  m.update.mockResolvedValue({});
  m.deleteMany.mockResolvedValue({ count: 1 });
  m.deviceUpdate.mockResolvedValue({});
  m.deviceDeleteMany.mockResolvedValue({ count: 1 });
  m.fcmConfigured.mockReturnValue(true);
  m.deviceFindMany.mockResolvedValue([]);
  // No one is blocked and nobody is on an invite list by default; individual
  // tests opt in to a block or an invite (issue #722's send-time re-check).
  m.stageBlockFindMany.mockResolvedValue([]);
  m.showInviteFindUnique.mockResolvedValue(null);
  m.showInviteFindMany.mockResolvedValue([]);
  // No stored locale by default: every recipient falls back to English
  // (src/lib/locale.ts's DEFAULT_LOCALE), matching this file's plain-English
  // assertions. Tests of the Japanese path (issue #500) set this per-test.
  m.userFindMany.mockResolvedValue([]);
});

describe('vapidConfig / parseSubscription', () => {
  it('requires all three VAPID values', () => {
    expect(vapidConfig(ENV)).toEqual({ subject: 'mailto:x@y', publicKey: 'pub', privateKey: 'priv' });
    expect(vapidConfig({ VAPID_PUBLIC_KEY: 'pub' })).toBeNull();
  });

  it('validates browser subscriptions', () => {
    expect(() => parseSubscription({ endpoint: 'http://x' })).toThrow(PushValidationError);
    expect(() => parseSubscription({ endpoint: 'https://x', keys: { p256dh: 'p' } })).toThrow(PushValidationError);
    expect(parseSubscription({ endpoint: 'https://x', keys: { p256dh: 'p', auth: 'a' }, expirationTime: 5 })).toEqual({
      endpoint: 'https://x',
      keys: { p256dh: 'p', auth: 'a' },
      expirationTime: 5,
    });
  });

  it('validates device tokens', () => {
    expect(() => parseDeviceToken({ platform: 'android' })).toThrow(PushValidationError);
    expect(() => parseDeviceToken({ token: 't', platform: 'windows' })).toThrow(PushValidationError);
    expect(() => parseDeviceToken({ token: 'x'.repeat(4097), platform: 'android' })).toThrow(PushValidationError);
    expect(parseDeviceToken({ token: 't', platform: 'ios', appVersion: '1.2' })).toEqual({
      token: 't',
      platform: 'ios',
      appVersion: '1.2',
    });
    expect(parseDeviceToken({ token: 't', platform: 'android' })).toEqual({
      token: 't',
      platform: 'android',
      appVersion: null,
    });
  });

  it('clamps appVersion the same way feedback and crash reports do, without rejecting the request', () => {
    expect(parseDeviceToken({ token: 't', platform: 'android', appVersion: 'x'.repeat(200) })).toEqual({
      token: 't',
      platform: 'android',
      appVersion: 'x'.repeat(100),
    });
    expect(parseDeviceToken({ token: 't', platform: 'android', appVersion: '  ' })).toEqual({
      token: 't',
      platform: 'android',
      appVersion: null,
    });
  });
});

describe('saveSubscription', () => {
  it('caps new endpoints per account but still lets an owned one refresh', async () => {
    m.findUnique.mockResolvedValue(null);
    m.count.mockResolvedValue(20);
    await expect(
      saveSubscription('did:a', { endpoint: 'https://new', keys: { p256dh: 'p', auth: 'a' } }, null)
    ).rejects.toMatchObject({ name: 'PushValidationError' });
    expect(m.upsert).not.toHaveBeenCalled();

    m.findUnique.mockResolvedValue({ did: 'did:a' });
    m.upsert.mockResolvedValue({ id: 's1' });
    await saveSubscription('did:a', { endpoint: 'https://new', keys: { p256dh: 'p', auth: 'a' } }, null);
    expect(m.upsert).toHaveBeenCalledTimes(1);
  });

  it('upserts by endpoint and re-owns it for the current user', async () => {
    m.findUnique.mockResolvedValue(null);
    m.count.mockResolvedValue(0);
    m.upsert.mockResolvedValue({ id: 's1' });
    const out = await saveSubscription('did:a', { endpoint: 'https://x', keys: { p256dh: 'p', auth: 'a' } }, 'UA');
    expect(out).toEqual({ id: 's1' });
    expect(m.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { endpoint: 'https://x' },
        update: { did: 'did:a', p256dh: 'p', auth: 'a', userAgent: 'UA', failures: 0 },
      })
    );
  });
});

describe('saveDeviceToken', () => {
  it('caps new tokens per account but still lets an owned one refresh', async () => {
    m.deviceFindUnique.mockResolvedValue(null);
    m.deviceCount.mockResolvedValue(20);
    await expect(
      saveDeviceToken('did:a', { token: 'new', platform: 'android', appVersion: null })
    ).rejects.toMatchObject({ name: 'PushValidationError' });
    expect(m.deviceUpsert).not.toHaveBeenCalled();

    m.deviceFindUnique.mockResolvedValue({ did: 'did:a' });
    m.deviceUpsert.mockResolvedValue({ id: 'd1' });
    await saveDeviceToken('did:a', { token: 'new', platform: 'android', appVersion: null });
    expect(m.deviceUpsert).toHaveBeenCalledTimes(1);
  });

  it('upserts by token and re-owns it for the current user (unguessable FCM tokens, same trust model as web push)', async () => {
    m.deviceFindUnique.mockResolvedValue({ did: 'did:b' });
    m.deviceCount.mockResolvedValue(0);
    m.deviceUpsert.mockResolvedValue({ id: 'd1' });
    const out = await saveDeviceToken('did:a', { token: 'shared', platform: 'ios', appVersion: '2.0' });
    expect(out).toEqual({ id: 'd1' });
    expect(m.deviceUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { token: 'shared' },
        update: { did: 'did:a', platform: 'ios', appVersion: '2.0', failures: 0 },
      })
    );
  });
});

describe('sendToSubscription', () => {
  it('encrypts with the library, POSTs to the endpoint and records success', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 201 })) as unknown as typeof fetch;
    const ok = await sendToSubscription(SUB, { title: 'T', body: 'B', url: 'https://r/show/1', tag: 'rabble-1' }, ENV, fetchImpl);
    expect(ok).toBe(true);
    expect(m.buildPushPayload).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ title: 'T' }) }),
      { endpoint: SUB.endpoint, expirationTime: null, keys: { p256dh: 'p', auth: 'a' } },
      { subject: 'mailto:x@y', publicKey: 'pub', privateKey: 'priv' }
    );
    expect(fetchImpl).toHaveBeenCalledWith(SUB.endpoint, expect.objectContaining({ method: 'POST' }));
    expect(m.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ failures: 0 }) }));
  });

  it('deletes the subscription when the push service says it is gone', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 410 })) as unknown as typeof fetch;
    expect(await sendToSubscription(SUB, { title: 'T', body: 'B', url: 'u' }, ENV, fetchImpl)).toBe(false);
    expect(m.deleteMany).toHaveBeenCalledWith({ where: { id: 's1' } });
  });

  it('counts failures and drops the row at the limit', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 500 })) as unknown as typeof fetch;
    expect(await sendToSubscription(SUB, { title: 'T', body: 'B', url: 'u' }, ENV, fetchImpl)).toBe(false);
    expect(m.update).toHaveBeenCalledWith({ where: { id: 's1' }, data: { failures: 1 } });
    expect(await sendToSubscription({ ...SUB, failures: 4 }, { title: 'T', body: 'B', url: 'u' }, ENV, fetchImpl)).toBe(false);
    expect(m.deleteMany).toHaveBeenCalledWith({ where: { id: 's1' } });
  });

  it('is a no-op without VAPID configuration', async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    expect(await sendToSubscription(SUB, { title: 'T', body: 'B', url: 'u' }, {}, fetchImpl)).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('sendToDevice', () => {
  it('sends through sendFcmMessage and records success', async () => {
    m.sendFcmMessage.mockResolvedValue('sent');
    const ok = await sendToDevice(DEVICE, { title: 'T', body: 'B', url: 'u' }, ENV);
    expect(ok).toBe(true);
    expect(m.sendFcmMessage).toHaveBeenCalledWith(
      { token: 'device-token', platform: 'android' },
      { title: 'T', body: 'B', url: 'u' },
      ENV,
      expect.any(Function)
    );
    expect(m.deviceUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ failures: 0 }) })
    );
  });

  it('deletes the token when FCM reports it unregistered', async () => {
    m.sendFcmMessage.mockResolvedValue('unregistered');
    expect(await sendToDevice(DEVICE, { title: 'T', body: 'B', url: 'u' }, ENV)).toBe(false);
    expect(m.deviceDeleteMany).toHaveBeenCalledWith({ where: { id: 'd1' } });
  });

  it('counts failures and drops the row at the same limit as web push', async () => {
    m.sendFcmMessage.mockResolvedValue('failed');
    expect(await sendToDevice(DEVICE, { title: 'T', body: 'B', url: 'u' }, ENV)).toBe(false);
    expect(m.deviceUpdate).toHaveBeenCalledWith({ where: { id: 'd1' }, data: { failures: 1 } });
    expect(await sendToDevice({ ...DEVICE, failures: 4 }, { title: 'T', body: 'B', url: 'u' }, ENV)).toBe(false);
    expect(m.deviceDeleteMany).toHaveBeenCalledWith({ where: { id: 'd1' } });
  });

  it('is a no-op without FCM configuration — never counted as a failure', async () => {
    m.fcmConfigured.mockReturnValue(false);
    expect(await sendToDevice(DEVICE, { title: 'T', body: 'B', url: 'u' }, {})).toBe(false);
    expect(m.sendFcmMessage).not.toHaveBeenCalled();
    expect(m.deviceUpdate).not.toHaveBeenCalled();
    expect(m.deviceDeleteMany).not.toHaveBeenCalled();
  });
});

describe('sendPushToUser / pushRemindersOnAir', () => {
  it('fans out to every browser of the user', async () => {
    m.findMany.mockResolvedValue([SUB, { ...SUB, id: 's2', endpoint: 'https://push.example/def' }]);
    const fetchImpl = vi.fn(async () => new Response(null, { status: 201 })) as unknown as typeof fetch;
    expect(await sendPushToUser('did:a', { title: 'T', body: 'B', url: 'u' }, ENV, fetchImpl)).toBe(2);
  });

  it('fans out to a device-token-only user with no browser subscriptions', async () => {
    m.findMany.mockResolvedValue([]);
    m.deviceFindMany.mockResolvedValue([DEVICE]);
    m.sendFcmMessage.mockResolvedValue('sent');
    expect(await sendPushToUser('did:a', { title: 'T', body: 'B', url: 'u' }, ENV)).toBe(1);
  });

  it('fans out to both browsers and devices together', async () => {
    m.findMany.mockResolvedValue([SUB]);
    m.deviceFindMany.mockResolvedValue([DEVICE]);
    m.sendFcmMessage.mockResolvedValue('sent');
    const fetchImpl = vi.fn(async () => new Response(null, { status: 201 })) as unknown as typeof fetch;
    expect(await sendPushToUser('did:a', { title: 'T', body: 'B', url: 'u' }, ENV, fetchImpl)).toBe(2);
  });

  it('pushes to reminder holders and marks only the delivered ones notified', async () => {
    m.reminderFindMany.mockResolvedValue([{ did: 'did:a' }, { did: 'did:b' }]);
    m.findMany.mockImplementation(async ({ where }: { where: { did: string } }) =>
      where.did === 'did:a' ? [SUB] : []
    );
    const fetchImpl = vi.fn(async () => new Response(null, { status: 201 })) as unknown as typeof fetch;
    const out = await pushRemindersOnAir(
      { id: 'sp1', hostId: 'did:host', audience: 'public', title: 'Morning', host: { handle: 'h.test', displayName: 'Host' } },
      'https://rabble.rodeo',
      ENV,
      fetchImpl
    );
    expect(out).toEqual({ users: 2, delivered: 1 });
    expect(m.buildPushPayload).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { title: 'Morning is on air', body: 'Host just went live on Rabble Radio.', url: 'https://rabble.rodeo/show/sp1', showId: 'sp1', tag: 'rabble-sp1' },
      }),
      expect.anything(),
      expect.anything()
    );
    expect(m.reminderUpdateMany).toHaveBeenCalledWith({
      where: { spaceId: 'sp1', did: { in: ['did:a'] } },
      data: { notifiedAt: expect.any(Date) },
    });
  });

  it('addresses each recipient in their own stored locale (issue #500)', async () => {
    m.reminderFindMany.mockResolvedValue([{ did: 'did:ja' }, { did: 'did:en' }]);
    m.userFindMany.mockResolvedValue([{ did: 'did:ja', locale: 'ja' }]);
    m.findMany.mockResolvedValue([SUB]);
    const fetchImpl = vi.fn(async () => new Response(null, { status: 201 })) as unknown as typeof fetch;
    await pushRemindersOnAir(
      { id: 'sp1', hostId: 'did:host', audience: 'public', title: 'Morning', host: { handle: 'h.test', displayName: 'Host' } },
      'https://rabble.rodeo',
      ENV,
      fetchImpl
    );
    expect(m.buildPushPayload).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ title: 'Morningが配信中です', body: 'HostがRabble Radioで配信を始めました。' }),
      }),
      expect.anything(),
      expect.anything()
    );
    expect(m.buildPushPayload).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ title: 'Morning is on air', body: 'Host just went live on Rabble Radio.' }),
      }),
      expect.anything(),
      expect.anything()
    );
  });

  it('marks a reminder notified for a device-token-only user with no browser subscription', async () => {
    m.reminderFindMany.mockResolvedValue([{ did: 'did:a' }]);
    m.findMany.mockResolvedValue([]);
    m.deviceFindMany.mockResolvedValue([DEVICE]);
    m.sendFcmMessage.mockResolvedValue('sent');
    const out = await pushRemindersOnAir(
      { id: 'sp1', hostId: 'did:host', audience: 'public', title: 'Morning', host: { handle: 'h.test', displayName: 'Host' } },
      'https://rabble.rodeo',
      ENV
    );
    expect(out).toEqual({ users: 1, delivered: 1 });
    expect(m.reminderUpdateMany).toHaveBeenCalledWith({
      where: { spaceId: 'sp1', did: { in: ['did:a'] } },
      data: { notifiedAt: expect.any(Date) },
    });
  });

  it('never throws', async () => {
    m.reminderFindMany.mockRejectedValue(new Error('d1 down'));
    expect(await pushRemindersOnAir({ id: 'sp1', hostId: 'did:host', audience: 'public', title: 'T', host: { handle: 'h' } }, 'o', ENV)).toEqual({ users: 0, delivered: 0 });
  });

  it('chunks the notified-marking update under D1\'s bind-parameter limit past a 150-strong fan-out', async () => {
    const dids = Array.from({ length: 150 }, (_, i) => `did:r${i}`);
    m.reminderFindMany.mockResolvedValue(dids.map((did) => ({ did })));
    m.findMany.mockResolvedValue([SUB]);
    const fetchImpl = vi.fn(async () => new Response(null, { status: 201 })) as unknown as typeof fetch;
    const out = await pushRemindersOnAir({ id: 'sp1', hostId: 'did:host', audience: 'public', title: 'T', host: { handle: 'h' } }, 'o', ENV, fetchImpl);
    expect(out).toEqual({ users: 150, delivered: 150 });
    expect(m.reminderUpdateMany.mock.calls.length).toBeGreaterThan(1);
    const marked = m.reminderUpdateMany.mock.calls.flatMap((c) => c[0].where.did.in);
    for (const call of m.reminderUpdateMany.mock.calls) {
      expect(call[0].where.did.in.length).toBeLessThanOrEqual(BIND_CHUNK_SIZE);
    }
    expect(marked.sort()).toEqual([...dids].sort());
  });

  it('skips a recipient the host has since blocked (issue #722)', async () => {
    m.reminderFindMany.mockResolvedValue([{ did: 'did:a' }, { did: 'did:blocked' }]);
    m.stageBlockFindMany.mockResolvedValue([{ identity: 'did:blocked' }]);
    m.findMany.mockImplementation(async ({ where }: { where: { did: string } }) =>
      where.did === 'did:a' ? [SUB] : []
    );
    const fetchImpl = vi.fn(async () => new Response(null, { status: 201 })) as unknown as typeof fetch;
    const out = await pushRemindersOnAir(
      { id: 'sp1', hostId: 'did:host', audience: 'public', title: 'Morning', host: { handle: 'h.test' } },
      'https://rabble.rodeo',
      ENV,
      fetchImpl
    );
    expect(out).toEqual({ users: 1, delivered: 1 });
    expect(m.reminderUpdateMany).toHaveBeenCalledWith({
      where: { spaceId: 'sp1', did: { in: ['did:a'] } },
      data: { notifiedAt: expect.any(Date) },
    });
  });

  it('skips a recipient who fails the audience gate on a restricted show (issue #722)', async () => {
    m.reminderFindMany.mockResolvedValue([{ did: 'did:a' }]);
    // "invited" show and did:a is not on the invite list, so the audience
    // gate (canJoinRestrictedSpace) fails and the push is withheld.
    m.showInviteFindUnique.mockResolvedValue(null);
    m.findMany.mockResolvedValue([SUB]);
    const fetchImpl = vi.fn(async () => new Response(null, { status: 201 })) as unknown as typeof fetch;
    const out = await pushRemindersOnAir(
      { id: 'sp1', hostId: 'did:host', audience: 'invited', title: 'Morning', host: { handle: 'h.test' } },
      'https://rabble.rodeo',
      ENV,
      fetchImpl
    );
    expect(out).toEqual({ users: 0, delivered: 0 });
    expect(m.reminderUpdateMany).not.toHaveBeenCalled();
  });
});

describe('pushHostFollowersOnAir', () => {
  it('resets the notified flag, pushes to followers and marks only the delivered ones notified', async () => {
    m.hostFollowFindMany.mockResolvedValue([{ did: 'did:a' }, { did: 'did:b' }]);
    m.findMany.mockImplementation(async ({ where }: { where: { did: string } }) =>
      where.did === 'did:a' ? [SUB] : []
    );
    const fetchImpl = vi.fn(async () => new Response(null, { status: 201 })) as unknown as typeof fetch;
    const out = await pushHostFollowersOnAir(
      { id: 'sp1', title: 'Morning', audience: 'public', host: { did: 'did:host', handle: 'h.test', displayName: 'Host' } },
      'https://rabble.rodeo',
      ENV,
      fetchImpl
    );
    expect(out).toEqual({ users: 2, delivered: 1 });
    // Only follows whose bell is on get the on-air push (issue #977).
    expect(m.hostFollowFindMany).toHaveBeenCalledWith({
      where: { hostDid: 'did:host', notifiedAt: null, notify: true },
      select: { did: true },
    });
    expect(m.resetHostFollowNotifications).toHaveBeenCalledWith('did:host');
    expect(m.buildPushPayload).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { title: 'Host is on air', body: 'Morning just went live on Rabble Radio.', url: 'https://rabble.rodeo/show/sp1', showId: 'sp1', tag: 'rabble-host-did:host' },
      }),
      expect.anything(),
      expect.anything()
    );
    expect(m.hostFollowUpdateMany).toHaveBeenCalledWith({
      where: { hostDid: 'did:host', did: { in: ['did:a'] } },
      data: { notifiedAt: expect.any(Date) },
    });
  });

  it('does not push to a follower already present in the room', async () => {
    m.hostFollowFindMany.mockResolvedValue([{ did: 'did:a' }, { did: 'did:b' }]);
    m.getPresentIdentities.mockResolvedValueOnce(new Map([['sp1', ['did:a']]]));
    m.findMany.mockResolvedValue([SUB]);
    const fetchImpl = vi.fn(async () => new Response(null, { status: 201 })) as unknown as typeof fetch;
    const out = await pushHostFollowersOnAir(
      { id: 'sp1', title: 'Morning', audience: 'public', host: { did: 'did:host', handle: 'h.test', displayName: 'Host' } },
      'https://rabble.rodeo',
      ENV,
      fetchImpl
    );
    expect(out).toEqual({ users: 1, delivered: 1 });
    expect(m.hostFollowUpdateMany).toHaveBeenCalledWith({
      where: { hostDid: 'did:host', did: { in: ['did:b'] } },
      data: { notifiedAt: expect.any(Date) },
    });
  });

  it('skips the push entirely when every follower is already present', async () => {
    m.hostFollowFindMany.mockResolvedValue([{ did: 'did:a' }]);
    m.getPresentIdentities.mockResolvedValueOnce(new Map([['sp1', ['did:a']]]));
    const out = await pushHostFollowersOnAir(
      { id: 'sp1', title: 'Morning', audience: 'public', host: { did: 'did:host', handle: 'h.test', displayName: 'Host' } },
      'https://rabble.rodeo',
      ENV
    );
    expect(out).toEqual({ users: 0, delivered: 0 });
    expect(m.buildPushPayload).not.toHaveBeenCalled();
  });

  it('never throws', async () => {
    m.resetHostFollowNotifications.mockRejectedValueOnce(new Error('d1 down'));
    expect(
      await pushHostFollowersOnAir({ id: 'sp1', title: 'T', audience: 'public', host: { did: 'did:host', handle: 'h' } }, 'o', ENV)
    ).toEqual({ users: 0, delivered: 0 });
  });

  it('chunks the notified-marking update under D1\'s bind-parameter limit past a 150-strong fan-out', async () => {
    const dids = Array.from({ length: 150 }, (_, i) => `did:h${i}`);
    m.hostFollowFindMany.mockResolvedValue(dids.map((did) => ({ did })));
    m.findMany.mockResolvedValue([SUB]);
    const fetchImpl = vi.fn(async () => new Response(null, { status: 201 })) as unknown as typeof fetch;
    const out = await pushHostFollowersOnAir(
      { id: 'sp1', title: 'T', audience: 'public', host: { did: 'did:host', handle: 'h' } },
      'o',
      ENV,
      fetchImpl
    );
    expect(out).toEqual({ users: 150, delivered: 150 });
    expect(m.hostFollowUpdateMany.mock.calls.length).toBeGreaterThan(1);
    const marked = m.hostFollowUpdateMany.mock.calls.flatMap((c) => c[0].where.did.in);
    for (const call of m.hostFollowUpdateMany.mock.calls) {
      expect(call[0].where.did.in.length).toBeLessThanOrEqual(BIND_CHUNK_SIZE);
    }
    expect(marked.sort()).toEqual([...dids].sort());
  });
});

describe('pushHostFollowersOnScheduled', () => {
  it('pushes to every current follower, without touching notifiedAt or resetting it', async () => {
    m.hostFollowFindMany.mockResolvedValue([{ did: 'did:a' }, { did: 'did:b' }]);
    m.findMany.mockImplementation(async ({ where }: { where: { did: string } }) =>
      where.did === 'did:a' ? [SUB] : []
    );
    const fetchImpl = vi.fn(async () => new Response(null, { status: 201 })) as unknown as typeof fetch;
    const out = await pushHostFollowersOnScheduled(
      {
        id: 'sp1',
        title: 'Weekend jam',
        audience: 'public',
        scheduledAt: new Date('2026-12-05T17:00:00Z'),
        host: { did: 'did:host', handle: 'h.test', displayName: 'Host' },
      },
      'https://rabble.rodeo',
      ENV,
      fetchImpl
    );
    expect(out).toEqual({ users: 2, delivered: 1 });
    // Only follows whose bell is on get the scheduling push (issue #977).
    expect(m.hostFollowFindMany).toHaveBeenCalledWith({ where: { hostDid: 'did:host', notify: true }, select: { did: true } });
    expect(m.resetHostFollowNotifications).not.toHaveBeenCalled();
    expect(m.hostFollowUpdateMany).not.toHaveBeenCalled();
    expect(m.buildPushPayload).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          title: 'Host scheduled a show',
          // Pinned to UTC and spelled out, since this is formatted once
          // server-side for every follower, regardless of the server
          // runtime's own timezone or locale (issue #240 review).
          body: 'Weekend jam, Sat, Dec 5, 5:00 PM UTC',
          tag: 'rabble-scheduled-sp1',
        }),
      }),
      expect.anything(),
      expect.anything()
    );
  });

  it('does nothing when the host has no followers', async () => {
    m.hostFollowFindMany.mockResolvedValue([]);
    const out = await pushHostFollowersOnScheduled(
      { id: 'sp1', title: 'T', audience: 'public', scheduledAt: new Date(), host: { did: 'did:host', handle: 'h' } },
      'o',
      ENV
    );
    expect(out).toEqual({ users: 0, delivered: 0 });
    expect(m.buildPushPayload).not.toHaveBeenCalled();
  });

  it('never throws', async () => {
    m.hostFollowFindMany.mockRejectedValueOnce(new Error('d1 down'));
    expect(
      await pushHostFollowersOnScheduled(
        { id: 'sp1', title: 'T', audience: 'public', scheduledAt: new Date(), host: { did: 'did:host', handle: 'h' } },
        'o',
        ENV
      )
    ).toEqual({ users: 0, delivered: 0 });
  });
});

describe('pushShowFollowersOnAir', () => {
  it('resets the notified flag, pushes to followers and marks only the delivered ones notified', async () => {
    m.showFollowFindMany.mockResolvedValue([{ did: 'did:a' }, { did: 'did:b' }]);
    m.findMany.mockImplementation(async ({ where }: { where: { did: string } }) =>
      where.did === 'did:a' ? [SUB] : []
    );
    const fetchImpl = vi.fn(async () => new Response(null, { status: 201 })) as unknown as typeof fetch;
    const out = await pushShowFollowersOnAir(
      { id: 'sp1', hostId: 'did:host', audience: 'public', title: 'The Weekly Show', host: { handle: 'h.test', displayName: 'Host' } },
      'https://rabble.rodeo',
      ENV,
      fetchImpl
    );
    expect(out).toEqual({ users: 2, delivered: 1 });
    expect(m.resetShowFollowNotifications).toHaveBeenCalledWith('sp1');
    expect(m.buildPushPayload).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          title: 'The Weekly Show is on air',
          body: 'Host just went live on Rabble Radio.',
          url: 'https://rabble.rodeo/show/sp1',
          showId: 'sp1',
          tag: 'rabble-show-sp1',
        },
      }),
      expect.anything(),
      expect.anything()
    );
    expect(m.showFollowUpdateMany).toHaveBeenCalledWith({
      where: { spaceId: 'sp1', did: { in: ['did:a'] } },
      data: { notifiedAt: expect.any(Date) },
    });
  });

  it('does not push to a follower already present in the room', async () => {
    m.showFollowFindMany.mockResolvedValue([{ did: 'did:a' }, { did: 'did:b' }]);
    m.getPresentIdentities.mockResolvedValueOnce(new Map([['sp1', ['did:a']]]));
    m.findMany.mockResolvedValue([SUB]);
    const fetchImpl = vi.fn(async () => new Response(null, { status: 201 })) as unknown as typeof fetch;
    const out = await pushShowFollowersOnAir(
      { id: 'sp1', hostId: 'did:host', audience: 'public', title: 'The Weekly Show', host: { handle: 'h.test', displayName: 'Host' } },
      'https://rabble.rodeo',
      ENV,
      fetchImpl
    );
    expect(out).toEqual({ users: 1, delivered: 1 });
    expect(m.showFollowUpdateMany).toHaveBeenCalledWith({
      where: { spaceId: 'sp1', did: { in: ['did:b'] } },
      data: { notifiedAt: expect.any(Date) },
    });
  });

  it('never throws', async () => {
    m.resetShowFollowNotifications.mockRejectedValueOnce(new Error('d1 down'));
    expect(
      await pushShowFollowersOnAir({ id: 'sp1', hostId: 'did:host', audience: 'public', title: 'T', host: { handle: 'h' } }, 'o', ENV)
    ).toEqual({ users: 0, delivered: 0 });
  });

  it('chunks the notified-marking update under D1\'s bind-parameter limit past a 150-strong fan-out', async () => {
    const dids = Array.from({ length: 150 }, (_, i) => `did:s${i}`);
    m.showFollowFindMany.mockResolvedValue(dids.map((did) => ({ did })));
    m.findMany.mockResolvedValue([SUB]);
    const fetchImpl = vi.fn(async () => new Response(null, { status: 201 })) as unknown as typeof fetch;
    const out = await pushShowFollowersOnAir(
      { id: 'sp1', hostId: 'did:host', audience: 'public', title: 'T', host: { handle: 'h' } },
      'o',
      ENV,
      fetchImpl
    );
    expect(out).toEqual({ users: 150, delivered: 150 });
    expect(m.showFollowUpdateMany.mock.calls.length).toBeGreaterThan(1);
    const marked = m.showFollowUpdateMany.mock.calls.flatMap((c) => c[0].where.did.in);
    for (const call of m.showFollowUpdateMany.mock.calls) {
      expect(call[0].where.did.in.length).toBeLessThanOrEqual(BIND_CHUNK_SIZE);
    }
    expect(marked.sort()).toEqual([...dids].sort());
  });

  it('keeps marking later batches when an earlier batch fails', async () => {
    const dids = Array.from({ length: 150 }, (_, i) => `did:s${i}`);
    m.showFollowFindMany.mockResolvedValue(dids.map((did) => ({ did })));
    m.findMany.mockResolvedValue([SUB]);
    m.showFollowUpdateMany.mockRejectedValueOnce(new Error('transient d1 error'));
    const fetchImpl = vi.fn(async () => new Response(null, { status: 201 })) as unknown as typeof fetch;
    const out = await pushShowFollowersOnAir(
      { id: 'sp1', hostId: 'did:host', audience: 'public', title: 'T', host: { handle: 'h' } },
      'o',
      ENV,
      fetchImpl
    );
    expect(out).toEqual({ users: 150, delivered: 150 });
    expect(m.showFollowUpdateMany.mock.calls.length).toBeGreaterThan(1);
  });
});
