// tests/lib/labeler.test.ts
//
// Verifies the client for the Rabble labeler's admin endpoint (issue #1028):
// the request shape, the auth header, and the best-effort contract (a missing
// config or a failing labeler never throws). Also pins the wrangler.jsonc
// placement of LABELER_URL (issue #1071): the production deployment only,
// never the development Worker.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { stripJsonComments } from '../helpers/jsonc';

const m = vi.hoisted(() => ({
  fetch: vi.fn(),
}));

vi.stubGlobal('fetch', m.fetch);

import { emitLabel } from '@/lib/labeler';

const SRC = 'at://did:plc:owner/radio.rabble.show/space1';

beforeEach(() => {
  vi.clearAllMocks();
  process.env.LABELER_URL = 'https://labeler.rabble.radio';
  process.env.LABELER_ADMIN_TOKEN = 'test-admin-token';
});

afterEach(() => {
  delete process.env.LABELER_URL;
  delete process.env.LABELER_ADMIN_TOKEN;
});

describe('emitLabel', () => {
  it('posts the label to the admin endpoint with the bearer token', async () => {
    m.fetch.mockResolvedValue(new Response('ok', { status: 201 }));

    const ok = await emitLabel(SRC, 'music');

    expect(ok).toBe('accepted');
    expect(m.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = m.fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://labeler.rabble.radio/admin/labels'
    );
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).authorization).toBe(
      'Bearer test-admin-token'
    );
    expect(JSON.parse(init.body as string)).toEqual({
      src: SRC,
      val: 'music',
    });
  });

  it('sends neg: true in the body for a retraction (issue #1057)', async () => {
    m.fetch.mockResolvedValue(new Response('ok', { status: 201 }));

    const ok = await emitLabel(SRC, 'music', true);

    expect(ok).toBe('accepted');
    const [, init] = m.fetch.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      src: SRC,
      val: 'music',
      neg: true,
    });
  });

  it('strips a trailing slash from the configured base URL', async () => {
    process.env.LABELER_URL = 'https://labeler.rabble.radio/';
    m.fetch.mockResolvedValue(new Response('ok', { status: 201 }));

    await emitLabel(SRC, 'music');

    const [url] = m.fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://labeler.rabble.radio/admin/labels');
  });

  it('returns accepted on any 2xx response', async () => {
    m.fetch.mockResolvedValue(new Response('created', { status: 201 }));
    await expect(emitLabel(SRC, 'music')).resolves.toBe('accepted');
  });

  it('returns not_created without throwing when the labeler rejects the label', async () => {
    m.fetch.mockResolvedValue(new Response('no', { status: 403 }));
    await expect(emitLabel(SRC, 'music')).resolves.toBe('not_created');
  });

  it('returns rejected when the labeler refuses the label as invalid', async () => {
    m.fetch.mockResolvedValue(new Response('bad src', { status: 400 }));
    await expect(emitLabel(SRC, 'music', true)).resolves.toBe('rejected');
  });

  it('returns not_created without throwing when the labeler is unreachable', async () => {
    m.fetch.mockRejectedValue(new Error('connection refused'));
    await expect(emitLabel(SRC, 'music')).resolves.toBe('not_created');
  });

  it('returns unknown without throwing on a 5xx response', async () => {
    m.fetch.mockResolvedValue(new Response('oops', { status: 500 }));
    await expect(emitLabel(SRC, 'music')).resolves.toBe('unknown');
  });

  it('returns unknown without throwing when the request times out', async () => {
    vi.useFakeTimers();
    try {
      m.fetch.mockImplementation(
        (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            const signal = init?.signal as AbortSignal;
            signal.addEventListener('abort', () => {
              reject(new Error('aborted'));
            });
          })
      );

      const pending = emitLabel(SRC, 'music');
      await vi.advanceTimersByTimeAsync(6000);
      await expect(pending).resolves.toBe('unknown');
    } finally {
      vi.useRealTimers();
    }
  });

  it('is a no-op that returns not_created when the labeler is not configured', async () => {
    delete process.env.LABELER_URL;
    await expect(emitLabel(SRC, 'music')).resolves.toBe('not_created');
    expect(m.fetch).not.toHaveBeenCalled();

    process.env.LABELER_URL = 'https://labeler.rabble.radio';
    delete process.env.LABELER_ADMIN_TOKEN;
    await expect(emitLabel(SRC, 'music')).resolves.toBe('not_created');
    expect(m.fetch).not.toHaveBeenCalled();
  });
});

describe('wrangler.jsonc labeler placement (issue #1071)', () => {
  const config = JSON.parse(
    stripJsonComments(readFileSync(join(__dirname, '..', '..', 'wrangler.jsonc'), 'utf8'))
  ) as {
    vars: Record<string, string>;
    env?: { production?: { vars?: Record<string, string> } };
  };

  it('never gives the development (top-level) Worker LABELER_URL', () => {
    // The labeler signs as Rabble's production identity, so the development
    // deployment must never be able to reach it: with no URL, emitLabel is a
    // logged no-op on rabble.rodeo even if a token were somehow present.
    expect(config.vars.LABELER_URL).toBeUndefined();
  });

  it('points the production deployment at the labeler', () => {
    const prodVars = config.env?.production?.vars ?? {};
    expect(prodVars.LABELER_URL).toBe('https://labeler.rabble.radio');
  });
});
