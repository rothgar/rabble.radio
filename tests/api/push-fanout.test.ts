// tests/api/push-fanout.test.ts — POST /api/push/fanout
//
// The internal target of the push-notification queue (issue #972). It is
// guarded by the same cron token as the other internal routes and either
// fans out the first page of a show event or processes one queued page.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  planFanouts: vi.fn(),
  processFanoutPage: vi.fn(),
  enqueueFanoutMessage: vi.fn(),
}));

vi.mock('@/lib/push-queue', () => ({
  planFanouts: m.planFanouts,
  processFanoutPage: m.processFanoutPage,
  enqueueFanoutMessage: m.enqueueFanoutMessage,
}));
vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { POST } from '@/app/api/push/fanout/route';

const VALID_TRIGGER = {
  kind: 'on_air',
  spaceId: 'sp1',
  eventTime: 1_700_000_000_000,
  hostDid: 'did:host',
  hostHandle: 'host.test',
};

function req(body?: unknown): NextRequest {
  return new NextRequest('https://rabble.test/api/push/fanout', {
    method: 'POST',
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('POST /api/push/fanout', () => {
  it('rejects non-cron callers in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const res = await POST(req(VALID_TRIGGER));
    expect(res.status).toBe(403);
    expect(m.planFanouts).not.toHaveBeenCalled();
    expect(m.processFanoutPage).not.toHaveBeenCalled();
  });

  it('400s when a required field is missing or the kind is unknown', async () => {
    expect((await POST(req({ ...VALID_TRIGGER, kind: 'bogus' }))).status).toBe(400);
    expect((await POST(req({ kind: 'on_air', spaceId: 'sp1' }))).status).toBe(400);
    expect((await POST(req({ ...VALID_TRIGGER, eventTime: 'nope' }))).status).toBe(400);
  });

  it('400s on an unparsable body', async () => {
    const r = new NextRequest('https://rabble.test/api/push/fanout', {
      method: 'POST',
      body: 'not json',
    });
    expect((await POST(r)).status).toBe(400);
  });

  it('a trigger event enqueues the first page of every fan-out it plans', async () => {
    m.planFanouts.mockResolvedValue(['reminders', 'host_follows', 'show_follows']);
    const res = await POST(req(VALID_TRIGGER));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(m.planFanouts).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'on_air', spaceId: 'sp1', hostDid: 'did:host' })
    );
    // One queued page per fan-out, all starting from the beginning.
    expect(m.enqueueFanoutMessage).toHaveBeenCalledTimes(3);
    expect(m.enqueueFanoutMessage).toHaveBeenCalledWith(
      expect.objectContaining({ fanout: 'reminders', afterDid: null })
    );
    expect(m.enqueueFanoutMessage).toHaveBeenCalledWith(
      expect.objectContaining({ fanout: 'show_follows', afterDid: null })
    );
    // A trigger never processes a page itself.
    expect(m.processFanoutPage).not.toHaveBeenCalled();
  });

  it('a fan-out page processes the page and chains the next page while more remain', async () => {
    m.processFanoutPage.mockResolvedValue({
      hasMore: true,
      lastDid: 'did:z',
      users: 100,
      delivered: 100,
    });
    const res = await POST(req({ ...VALID_TRIGGER, fanout: 'host_follows', afterDid: null }));
    expect(res.status).toBe(200);
    expect(m.processFanoutPage).toHaveBeenCalledWith(
      expect.objectContaining({ fanout: 'host_follows', afterDid: null, spaceId: 'sp1' })
    );
    // The next page is enqueued from the cursor the page reported.
    expect(m.enqueueFanoutMessage).toHaveBeenCalledWith(
      expect.objectContaining({ fanout: 'host_follows', afterDid: 'did:z' })
    );
  });

  it('does not chain another page once the fan-out is exhausted', async () => {
    m.processFanoutPage.mockResolvedValue({
      hasMore: false,
      lastDid: null,
      users: 5,
      delivered: 5,
    });
    await POST(req({ ...VALID_TRIGGER, fanout: 'reminders', afterDid: null }));
    expect(m.enqueueFanoutMessage).not.toHaveBeenCalled();
  });

  it('400s on an unrecognised fan-out kind', async () => {
    const res = await POST(req({ ...VALID_TRIGGER, fanout: 'bogus' }));
    expect(res.status).toBe(400);
    expect(m.processFanoutPage).not.toHaveBeenCalled();
  });

  it('500s if planning the fan-outs throws', async () => {
    m.planFanouts.mockRejectedValue(new Error('d1 down'));
    const res = await POST(req(VALID_TRIGGER));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'fanout_failed' });
  });
});
