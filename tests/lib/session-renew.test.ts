// tests/lib/session-renew.test.ts
//
// Rolling sessions with the real iron-session: the seal lasts as long as the
// cookie (30 days, not iron-session's 14-day default), sign-in stamps
// issuedAt, and renewSessionIfStale reseals a signed-in session at most once
// a day.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { unsealData } from 'iron-session';

const jar = new Map<string, string>();
const sets: { name: string; value: string; maxAge?: number }[] = [];
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    set: (name: string, value: string, opts?: { maxAge?: number }) => {
      jar.set(name, value);
      sets.push({ name, value, maxAge: opts?.maxAge });
    },
    delete: (name: string) => jar.delete(name),
  }),
}));
vi.mock('@/lib/db', () => ({ prisma: { user: { findUnique: vi.fn() } } }));

const SECRET = 'r'.repeat(64);
const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date('2026-12-01T12:00:00Z').getTime();

beforeEach(() => {
  jar.clear();
  sets.length = 0;
  process.env.SESSION_SECRET = SECRET;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

const read = (seal: string) => unsealData<Record<string, unknown>>(seal, { password: SECRET });

describe('session lifetime', () => {
  it('seals for 30 days, so a 20-day-old cookie still reads', async () => {
    const { setSession, SESSION_TTL_SECONDS } = await import('@/lib/session');
    await setSession({ did: 'did:plc:qa', handle: 'qa.test' });
    expect(sets[0].maxAge).toBe(SESSION_TTL_SECONDS);
    const seal = jar.get('bs_spaces_session')!;
    vi.setSystemTime(T0 + 20 * DAY);
    expect(await read(seal)).toMatchObject({ bluesky: { did: 'did:plc:qa' }, issuedAt: T0 });
    vi.setSystemTime(T0 + 31 * DAY);
    expect(await read(seal)).toEqual({});
  });
});

describe('renewSessionIfStale', () => {
  it('leaves a session younger than a day alone', async () => {
    const { setSession, renewSessionIfStale } = await import('@/lib/session');
    await setSession({ did: 'did:plc:qa', handle: 'qa.test' });
    expect(await renewSessionIfStale(T0 + DAY - 1)).toBe(false);
    expect(sets).toHaveLength(1);
  });

  it('reseals an older one with a fresh issuedAt and a full 30 days', async () => {
    const { setSession, renewSessionIfStale, SESSION_TTL_SECONDS } = await import('@/lib/session');
    await setSession({ did: 'did:plc:qa', handle: 'qa.test' });
    vi.setSystemTime(T0 + 25 * DAY);
    expect(await renewSessionIfStale()).toBe(true);
    expect(sets).toHaveLength(2);
    expect(sets[1].maxAge).toBe(SESSION_TTL_SECONDS);
    vi.setSystemTime(T0 + 50 * DAY);
    expect(await read(sets[1].value)).toMatchObject({ bluesky: { did: 'did:plc:qa', handle: 'qa.test' }, issuedAt: T0 + 25 * DAY });
  });

  it('renews a session sealed before issuedAt existed', async () => {
    const { sealData } = await import('iron-session');
    jar.set('bs_spaces_session', await sealData({ bluesky: { did: 'did:plc:old' } }, { password: SECRET }));
    const { renewSessionIfStale } = await import('@/lib/session');
    expect(await renewSessionIfStale()).toBe(true);
    expect(await read(jar.get('bs_spaces_session')!)).toMatchObject({ bluesky: { did: 'did:plc:old' }, issuedAt: T0 });
  });

  it('never writes a cookie for a signed-out visitor', async () => {
    const { renewSessionIfStale } = await import('@/lib/session');
    expect(await renewSessionIfStale()).toBe(false);
    expect(sets).toHaveLength(0);
  });
});
