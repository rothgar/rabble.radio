// tests/lib/atproto.test.ts
//
// Verifies the atproto helper builds the right putRecord/deleteRecord
// payloads and parses responses through the `@atproto/api` Agent. The OAuth
// client is mocked to return a session whose `fetchHandler` we capture and
// assert against.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { OAuthSession, SessionGetter } from '@atproto/oauth-client';
import { JoseKey } from '@atproto/jwk-jose';

const { fetchHandlerMock, restoreImpl } = vi.hoisted(() => {
  const fetchHandlerMock = vi.fn();
  const restoreImpl = vi.fn(
    async (
      _did: string,
      _refresh?: boolean
    ): Promise<{
      fetchHandler: unknown;
      getTokenInfo?: (
        refresh?: boolean | 'auto'
      ) => Promise<{ expired?: boolean }>;
    }> => ({ fetchHandler: fetchHandlerMock })
  );
  return { fetchHandlerMock, restoreImpl };
});

vi.mock('@/lib/auth', () => ({
  getOAuthClient: () => ({
    restore: (did: string, refresh?: boolean) => restoreImpl(did, refresh),
  }),
}));

import {
  APP_PROFILE_PLATFORM,
  CALENDAR_EVENT_MODE,
  CALENDAR_EVENT_STATUS,
  buildAppProfileRecord,
  buildCalendarEventRecord,
  buildLiveStatusRecord,
  buildPopularShowAnnouncementRecord,
  createAppPasswordSession,
  deleteLiveStatus,
  fetchActivitySubscriptions,
  fetchActivitySubscriptionsForResync,
  fetchBlockedDids,
  listLinkPosts,
  listMentionNotifications,
  publishAppProfile,
  publishBlockRecord,
  publishCalendarEvent,
  publishLiveStatus,
  publishPopularShowAnnouncement,
  updateCalendarEventStatus,
} from '@/lib/atproto';

const session = { did: 'did:plc:host123', handle: 'alice.bsky.social' };

// A syntactically valid CID (the `Agent` validates XRPC responses against
// the lexicon, including `cid`'s format) and TID, for response fixtures.
const VALID_CID =
  'bafyreie5cz5vcfwsx2wxzvqglpqzyyr4lnvxrfm2w2apxdpdqcngozv2vu';
const VALID_TID = '3jzfcijpj2z2a';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function jsonErrorResponse(
  status: number,
  error: string,
  message: string
): Response {
  return jsonResponse({ error, message }, status);
}

async function decodeBody(body: unknown): Promise<Record<string, unknown>> {
  return JSON.parse(new TextDecoder().decode(body as Uint8Array));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('buildLiveStatusRecord', () => {
  it('includes external embed with title and uri', async () => {
    const record = await buildLiveStatusRecord({
      session,
      spaceUrl: 'https://example.com/spaces/abc',
      title: 'My space',
    });
    expect(record.$type).toBe('app.bsky.actor.status');
    expect(record.status).toBe('live');
    expect(record.embed.$type).toBe('app.bsky.embed.external');
    expect(record.embed.external.uri).toBe('https://example.com/spaces/abc');
    expect(record.embed.external.title).toBe('My space');
    expect(typeof record.createdAt).toBe('string');
  });

  it('attaches thumb when supplied', async () => {
    const record = await buildLiveStatusRecord({
      session,
      spaceUrl: 'https://example.com/spaces/x',
      title: 'Room',
      thumb: 'https://example.com/thumb.jpg',
    });
    expect(record.embed.external.thumb).toBe('https://example.com/thumb.jpg');
  });

  it('never translates the title (user-written show content)', async () => {
    const record = await buildLiveStatusRecord({
      session,
      spaceUrl: 'https://example.com/spaces/y',
      title: 'タイトル',
      locale: 'ja',
    });
    expect(record.embed.external.title).toBe('タイトル');
  });

  it("describes the embed in the host's locale (issue #500)", async () => {
    const en = await buildLiveStatusRecord({
      session,
      spaceUrl: 'https://example.com/spaces/z',
      title: 'Room',
    });
    expect(en.embed.external.description).toBe('Live now on Rabble Radio');

    const ja = await buildLiveStatusRecord({
      session,
      spaceUrl: 'https://example.com/spaces/z',
      title: 'Room',
      locale: 'ja',
    });
    expect(ja.embed.external.description).toBe('Rabble Radioで配信中');
  });
});

describe('publishLiveStatus', () => {
  it('writes app.bsky.actor.status/self with external embed', async () => {
    fetchHandlerMock.mockResolvedValueOnce(
      jsonResponse({
        uri: 'at://did:plc:host123/app.bsky.actor.status/self',
        cid: VALID_CID,
      })
    );

    const result = await publishLiveStatus({
      session,
      spaceUrl: 'https://example.com/spaces/abc',
      title: 'My space',
    });

    expect(result.ok).toBe(true);
    expect(result.uri).toBe(
      'at://did:plc:host123/app.bsky.actor.status/self'
    );

    expect(fetchHandlerMock).toHaveBeenCalledTimes(1);
    const [calledPathname, calledInit] = fetchHandlerMock.mock.calls[0];
    expect(String(calledPathname)).toBe('/xrpc/com.atproto.repo.putRecord');
    expect(String(calledInit.method).toLowerCase()).toBe('post');
    // Authorization is intentionally NOT set here — the session's fetchHandler
    // adds the DPoP-bound Authorization header.
    expect((calledInit.headers as Headers).get('authorization')).toBeNull();
    expect((calledInit.headers as Headers).get('content-type')).toBe(
      'application/json'
    );
    const body = await decodeBody(calledInit.body);
    expect(body.repo).toBe('did:plc:host123');
    expect(body.collection).toBe('app.bsky.actor.status');
    expect(body.rkey).toBe('self');
    const record = body.record as Record<string, unknown>;
    expect(record.$type).toBe('app.bsky.actor.status');
    expect(record.status).toBe('live');
    const embed = record.embed as Record<string, unknown>;
    expect(embed.$type).toBe('app.bsky.embed.external');
    const external = embed.external as Record<string, unknown>;
    expect(external.uri).toBe('https://example.com/spaces/abc');
    expect(external.title).toBe('My space');
    expect(typeof record.createdAt).toBe('string');
  });

  it('returns ok=false when PDS returns an error', async () => {
    fetchHandlerMock.mockResolvedValueOnce(
      jsonErrorResponse(500, 'InternalServerError', 'boom')
    );
    const result = await publishLiveStatus({
      session,
      spaceUrl: 'https://example.com/spaces/y',
      title: 'Room',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/boom/);
  });

  it('returns ok=false when fetch throws', async () => {
    fetchHandlerMock.mockRejectedValueOnce(new Error('network down'));
    const result = await publishLiveStatus({
      session,
      spaceUrl: 'https://example.com/spaces/y',
      title: 'Room',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/network down/);
  });

  it('rejects when session has no DID', async () => {
    const result = await publishLiveStatus({
      session: {},
      spaceUrl: 'https://example.com',
      title: 'Room',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/DID/);
    expect(fetchHandlerMock).not.toHaveBeenCalled();
  });

  it('rejects when spaceUrl missing', async () => {
    const result = await publishLiveStatus({
      session,
      spaceUrl: '',
      title: 'Room',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/spaceUrl/);
    expect(fetchHandlerMock).not.toHaveBeenCalled();
  });
});

describe('deleteLiveStatus', () => {
  it('calls com.atproto.repo.deleteRecord for status/self', async () => {
    fetchHandlerMock.mockResolvedValueOnce(
      jsonResponse({ commit: { cid: VALID_CID, rev: VALID_TID } })
    );
    const result = await deleteLiveStatus({ session });
    expect(result.ok).toBe(true);

    const [calledPathname, calledInit] = fetchHandlerMock.mock.calls[0];
    expect(String(calledPathname)).toBe('/xrpc/com.atproto.repo.deleteRecord');
    expect(String(calledInit.method).toLowerCase()).toBe('post');
    expect((calledInit.headers as Headers).get('authorization')).toBeNull();
    const body = await decodeBody(calledInit.body);
    expect(body).toEqual({
      repo: 'did:plc:host123',
      collection: 'app.bsky.actor.status',
      rkey: 'self',
    });
  });

  it('returns ok=false when deleteRecord fails', async () => {
    fetchHandlerMock.mockResolvedValueOnce(
      jsonErrorResponse(400, 'InvalidRequest', 'bad request')
    );
    const result = await deleteLiveStatus({ session });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/bad request/);
  });

  it('returns ok=false when fetch throws', async () => {
    fetchHandlerMock.mockRejectedValueOnce(new Error('offline'));
    const result = await deleteLiveStatus({ session });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/offline/);
  });

  it('rejects when session has no DID', async () => {
    const result = await deleteLiveStatus({ session: {} });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/DID/);
    expect(fetchHandlerMock).not.toHaveBeenCalled();
  });
});

describe('publishBlockRecord', () => {
  it('writes one app.bsky.graph.block record for the target DID', async () => {
    fetchHandlerMock.mockResolvedValueOnce(
      jsonResponse({
        uri: 'at://did:plc:host123/app.bsky.graph.block/did_plc_listener',
        cid: VALID_CID,
      })
    );

    const result = await publishBlockRecord({
      did: 'did:plc:host123',
      targetDid: 'did:plc:listener',
    });

    expect(result.ok).toBe(true);
    expect(result.uri).toBe(
      'at://did:plc:host123/app.bsky.graph.block/did_plc_listener'
    );

    // Exactly one putRecord call, against the host's own repo.
    expect(fetchHandlerMock).toHaveBeenCalledTimes(1);
    const [calledPathname, calledInit] = fetchHandlerMock.mock.calls[0];
    expect(String(calledPathname)).toBe('/xrpc/com.atproto.repo.putRecord');
    const body = await decodeBody(calledInit.body);
    expect(body.repo).toBe('did:plc:host123');
    expect(body.collection).toBe('app.bsky.graph.block');
    // A stable rkey derived from the target DID, so re-blocking the same
    // account updates the same record instead of adding a second one.
    expect(body.rkey).toBe('did_plc_listener');
    const record = body.record as Record<string, unknown>;
    expect(record.$type).toBe('app.bsky.graph.block');
    expect(record.subject).toEqual({ $link: 'at://did:plc:listener#atp' });
    expect(typeof record.createdAt).toBe('string');
  });

  it('returns ok=false when the PDS errors', async () => {
    fetchHandlerMock.mockResolvedValueOnce(
      jsonErrorResponse(500, 'InternalServerError', 'boom')
    );
    const result = await publishBlockRecord({
      did: 'did:plc:host123',
      targetDid: 'did:plc:listener',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/boom/);
  });

  it('rejects when the host DID is missing', async () => {
    const result = await publishBlockRecord({
      did: '',
      targetDid: 'did:plc:listener',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/DID/);
    expect(fetchHandlerMock).not.toHaveBeenCalled();
  });

  it('rejects when the target DID is missing', async () => {
    const result = await publishBlockRecord({
      did: 'did:plc:host123',
      targetDid: '',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/targetDid/);
    expect(fetchHandlerMock).not.toHaveBeenCalled();
  });

  it('sanitizes did:web DIDs, whose dots are not legal rkey characters', async () => {
    fetchHandlerMock.mockResolvedValueOnce(
      jsonResponse({
        uri: 'at://did:plc:host123/app.bsky.graph.block/did_web_bad_actor_io',
        cid: VALID_CID,
      })
    );

    const result = await publishBlockRecord({
      did: 'did:plc:host123',
      targetDid: 'did:web:bad-actor.io',
    });

    expect(result.ok).toBe(true);
    const [, init] = fetchHandlerMock.mock.calls[0];
    const body = await decodeBody(init.body);
    // Dots are not in the rkey charset, so the rkey must be legal as sent.
    expect(body.rkey).toBe('did_web_bad-actor_io');
    expect(body.rkey).toMatch(/^[A-Za-z0-9_-]{1,50}$/);
  });

  it('falls back to a stable hash rkey when the sanitized DID exceeds the 50-char rkey cap', async () => {
    const longDid = `did:web:${'a'.repeat(10)}.${'b'.repeat(40)}`;
    const first = jsonResponse({
      uri: 'at://did:plc:host123/app.bsky.graph.block/hashed',
      cid: VALID_CID,
    });
    fetchHandlerMock
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(
        jsonResponse({
          uri: 'at://did:plc:host123/app.bsky.graph.block/hashed',
          cid: VALID_CID,
        })
      );

    await publishBlockRecord({ did: 'did:plc:host123', targetDid: longDid });
    await publishBlockRecord({ did: 'did:plc:host123', targetDid: longDid });

    const [firstCall, secondCall] = fetchHandlerMock.mock.calls;
    const firstBody = await decodeBody(firstCall[1].body);
    const secondBody = await decodeBody(secondCall[1].body);
    // Within the 50-char cap, deterministic across re-blocks, so the second
    // block updates the same record instead of creating a duplicate.
    expect(firstBody.rkey).toMatch(/^[A-Za-z0-9_-]{1,50}$/);
    expect(secondBody.rkey).toBe(firstBody.rkey);
  });
});

describe('buildCalendarEventRecord', () => {
  it('builds a scheduled, virtual calendar.event record', () => {
    const record = buildCalendarEventRecord({
      title: 'My show',
      description: 'Details',
      spaceUrl: 'https://example.com/show/abc',
      startsAt: '2026-01-01T18:00:00.000Z',
    });
    expect(record.$type).toBe('community.lexicon.calendar.event');
    expect(record.name).toBe('My show');
    expect(record.description).toBe('Details');
    expect(record.startsAt).toBe('2026-01-01T18:00:00.000Z');
    expect(record.mode).toBe(CALENDAR_EVENT_MODE.virtual);
    expect(record.status).toBe(CALENDAR_EVENT_STATUS.scheduled);
    expect(record.uris).toEqual([{ uri: 'https://example.com/show/abc' }]);
    expect(typeof record.createdAt).toBe('string');
  });

  it('falls back to the title when no description is given', () => {
    const record = buildCalendarEventRecord({
      title: 'My show',
      spaceUrl: 'https://example.com/show/abc',
      startsAt: '2026-01-01T18:00:00.000Z',
    });
    expect(record.description).toBe('My show');
  });

  it('accepts an explicit status override', () => {
    const record = buildCalendarEventRecord({
      title: 'My show',
      spaceUrl: 'https://example.com/show/abc',
      startsAt: '2026-01-01T18:00:00.000Z',
      status: CALENDAR_EVENT_STATUS.cancelled,
    });
    expect(record.status).toBe(CALENDAR_EVENT_STATUS.cancelled);
  });
});

describe('publishCalendarEvent', () => {
  const input = {
    session,
    spaceUrl: 'https://example.com/show/abc',
    title: 'My show',
    startsAt: '2026-01-01T18:00:00.000Z',
    rkey: 'sp_abc',
  };

  it('writes community.lexicon.calendar.event/<rkey>', async () => {
    fetchHandlerMock.mockResolvedValueOnce(
      jsonResponse({
        uri: 'at://did:plc:host123/community.lexicon.calendar.event/sp_abc',
        cid: VALID_CID,
      })
    );

    const result = await publishCalendarEvent(input);

    expect(result.ok).toBe(true);
    expect(result.uri).toBe(
      'at://did:plc:host123/community.lexicon.calendar.event/sp_abc'
    );
    expect(result.cid).toBe(VALID_CID);

    const [calledPathname, calledInit] = fetchHandlerMock.mock.calls[0];
    expect(String(calledPathname)).toBe('/xrpc/com.atproto.repo.putRecord');
    const body = await decodeBody(calledInit.body);
    expect(body.repo).toBe('did:plc:host123');
    expect(body.collection).toBe('community.lexicon.calendar.event');
    expect(body.rkey).toBe('sp_abc');
    const record = body.record as Record<string, unknown>;
    expect(record.$type).toBe('community.lexicon.calendar.event');
    expect(record.mode).toBe(CALENDAR_EVENT_MODE.virtual);
    expect(record.status).toBe(CALENDAR_EVENT_STATUS.scheduled);
  });

  it('returns ok=false when PDS returns an error', async () => {
    fetchHandlerMock.mockResolvedValueOnce(
      jsonErrorResponse(500, 'InternalServerError', 'boom')
    );
    const result = await publishCalendarEvent(input);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/boom/);
  });

  it('rejects when session has no DID', async () => {
    const result = await publishCalendarEvent({ ...input, session: {} });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/DID/);
    expect(fetchHandlerMock).not.toHaveBeenCalled();
  });

  it('rejects when spaceUrl missing', async () => {
    const result = await publishCalendarEvent({ ...input, spaceUrl: '' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/spaceUrl/);
    expect(fetchHandlerMock).not.toHaveBeenCalled();
  });

  it('rejects when startsAt missing', async () => {
    const result = await publishCalendarEvent({ ...input, startsAt: '' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/startsAt/);
    expect(fetchHandlerMock).not.toHaveBeenCalled();
  });
});

describe('updateCalendarEventStatus', () => {
  const input = {
    session,
    rkey: 'sp_abc',
    title: 'My show',
    spaceUrl: 'https://example.com/show/abc',
    startsAt: '2026-01-01T18:00:00.000Z',
    status: CALENDAR_EVENT_STATUS.cancelled,
  };

  it('re-publishes the record with the new status', async () => {
    fetchHandlerMock.mockResolvedValueOnce(
      jsonResponse({
        uri: 'at://did:plc:host123/community.lexicon.calendar.event/sp_abc',
        cid: VALID_CID,
      })
    );

    const result = await updateCalendarEventStatus(input);
    expect(result.ok).toBe(true);
    expect(result.uri).toBe(
      'at://did:plc:host123/community.lexicon.calendar.event/sp_abc'
    );

    const [calledPathname, calledInit] = fetchHandlerMock.mock.calls[0];
    expect(String(calledPathname)).toBe('/xrpc/com.atproto.repo.putRecord');
    const body = await decodeBody(calledInit.body);
    expect(body.rkey).toBe('sp_abc');
    const record = body.record as Record<string, unknown>;
    expect(record.status).toBe(CALENDAR_EVENT_STATUS.cancelled);
  });

  it('returns ok=false when PDS returns an error', async () => {
    fetchHandlerMock.mockResolvedValueOnce(
      jsonErrorResponse(500, 'InternalServerError', 'boom')
    );
    const result = await updateCalendarEventStatus(input);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/boom/);
  });

  it('rejects when session has no DID', async () => {
    const result = await updateCalendarEventStatus({ ...input, session: {} });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/DID/);
    expect(fetchHandlerMock).not.toHaveBeenCalled();
  });
});

describe('fetchBlockedDids', () => {
  function blocksResponse(dids: string[], cursor?: string): Response {
    return jsonResponse({
      blocks: dids.map((did) => ({
        did,
        handle: `${did.split(':').pop()}.test`,
      })),
      cursor,
    });
  }

  it('calls getBlocks with no actor param, through the OAuth session', async () => {
    fetchHandlerMock.mockResolvedValueOnce(
      blocksResponse(['did:plc:blocka', 'did:plc:blockb'])
    );
    const out = await fetchBlockedDids('did:plc:host123');
    expect(out).toEqual(['did:plc:blocka', 'did:plc:blockb']);

    const [calledPathname, calledInit] = fetchHandlerMock.mock.calls[0];
    expect(String(calledPathname)).toMatch(/^\/xrpc\/app\.bsky\.graph\.getBlocks\?/);
    expect(String(calledPathname)).not.toMatch(/actor=/);
    expect(String(calledInit.method).toLowerCase()).toBe('get');
    expect((calledInit.headers as Headers).get('authorization')).toBeNull();
  });

  it('pages through the cursor', async () => {
    fetchHandlerMock
      .mockResolvedValueOnce(blocksResponse(['did:plc:blocka'], 'c1'))
      .mockResolvedValueOnce(blocksResponse(['did:plc:blockb']));
    const out = await fetchBlockedDids('did:plc:host123');
    expect(out).toEqual(['did:plc:blocka', 'did:plc:blockb']);
    const second = new URL(`https://x${fetchHandlerMock.mock.calls[1][0]}`);
    expect(second.searchParams.get('cursor')).toBe('c1');
  });

  it('stops at the cap', async () => {
    fetchHandlerMock.mockImplementation(async () =>
      blocksResponse(
        Array.from({ length: 100 }, (_, i) => `did:plc:block${i}`),
        'more'
      )
    );
    const out = await fetchBlockedDids('did:plc:host123', 150);
    expect(out).toHaveLength(150);
  });

  it('throws on HTTP errors', async () => {
    fetchHandlerMock.mockResolvedValueOnce(
      jsonErrorResponse(500, 'InternalServerError', 'boom')
    );
    await expect(fetchBlockedDids('did:plc:host123')).rejects.toThrow(/boom/);
  });
});

describe('fetchActivitySubscriptions', () => {
  function subsResponse(dids: string[], cursor?: string): Response {
    return jsonResponse({
      subscriptions: dids.map((did) => ({
        did,
        handle: `${did.split(':').pop()}.test`,
      })),
      ...(cursor ? { cursor } : {}),
    });
  }

  it('returns the belled DIDs through the OAuth session', async () => {
    fetchHandlerMock.mockResolvedValueOnce(
      subsResponse(['did:plc:suba', 'did:plc:subb'])
    );
    const out = await fetchActivitySubscriptions('did:plc:host123');
    expect(out).toEqual(new Set(['did:plc:suba', 'did:plc:subb']));

    const [calledPathname, calledInit] = fetchHandlerMock.mock.calls[0];
    expect(String(calledPathname)).toMatch(
      /^\/xrpc\/app\.bsky\.notification\.listActivitySubscriptions\?/
    );
    expect(String(calledInit.method).toLowerCase()).toBe('get');
  });

  it('pages through the cursor', async () => {
    fetchHandlerMock
      .mockResolvedValueOnce(subsResponse(['did:plc:suba'], 'c1'))
      .mockResolvedValueOnce(subsResponse(['did:plc:subb']));
    const out = await fetchActivitySubscriptions('did:plc:host123');
    expect(out).toEqual(new Set(['did:plc:suba', 'did:plc:subb']));
    const second = new URL(`https://x${fetchHandlerMock.mock.calls[1][0]}`);
    expect(second.searchParams.get('cursor')).toBe('c1');
  });

  it('returns the full set when it fits exactly at the cap', async () => {
    // Exactly `max` entries and no further pages: the whole list fits.
    fetchHandlerMock.mockImplementation(async () =>
      subsResponse(Array.from({ length: 150 }, (_, i) => `did:plc:sub${i}`))
    );
    const out = await fetchActivitySubscriptions('did:plc:host123', 150);
    expect(out).toHaveLength(150);
  });

  it('returns null when the bell list exceeds the cap rather than a truncated set', async () => {
    // An endless stream of distinct DIDs: the list is longer than `max`, so a
    // truncated Set must not be returned as if it were complete.
    let page = 0;
    fetchHandlerMock.mockImplementation(async () => {
      const n = page++;
      return subsResponse(
        Array.from({ length: 100 }, (_, i) => `did:plc:sub${n * 100 + i}`),
        'more'
      );
    });
    const out = await fetchActivitySubscriptions('did:plc:host123', 150);
    expect(out).toBeNull();
  });

  it('returns null when the session cannot be restored', async () => {
    restoreImpl.mockRejectedValueOnce(new Error('no session'));
    expect(await fetchActivitySubscriptions('did:plc:host123')).toBeNull();
    expect(fetchHandlerMock).not.toHaveBeenCalled();
  });

  it('returns null on an AppView error rather than a partial list', async () => {
    fetchHandlerMock
      .mockResolvedValueOnce(subsResponse(['did:plc:suba'], 'c1'))
      .mockResolvedValueOnce(
        jsonErrorResponse(500, 'InternalServerError', 'boom')
      );
    expect(await fetchActivitySubscriptions('did:plc:host123')).toBeNull();
  });

  it('returns null within the budget when the PDS never answers', async () => {
    // A PDS that never answers must not hold the resync tick (issue #980):
    // the read gives up when the budget expires instead of hanging.
    fetchHandlerMock.mockImplementation(
      () => new Promise<Response>(() => {})
    );
    const started = Date.now();
    const out = await fetchActivitySubscriptions('did:plc:host123', 2000, 100);
    expect(out).toBeNull();
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('returns null within the budget when the session restore never resolves', async () => {
    restoreImpl.mockImplementationOnce(
      () => new Promise(() => {})
    );
    const started = Date.now();
    const out = await fetchActivitySubscriptions('did:plc:host123', 2000, 100);
    expect(out).toBeNull();
    expect(Date.now() - started).toBeLessThan(5000);
    expect(fetchHandlerMock).not.toHaveBeenCalled();
  });

  it('stops after a bounded number of pages when the PDS drips one item per page', async () => {
    // A PDS answering one subscription per page with a cursor must not
    // drive one request per DID up to the cap (issue #980).
    let n = 0;
    fetchHandlerMock.mockImplementation(async () =>
      subsResponse([`did:plc:sub${n++}`], 'more')
    );
    const out = await fetchActivitySubscriptions('did:plc:host123');
    expect(out).toBeNull();
    // 2000 DID cap / 100 per page = 20 pages, no more.
    expect(fetchHandlerMock).toHaveBeenCalledTimes(20);
  });
});

describe('fetchActivitySubscriptionsForResync (issue #984)', () => {
  // A session whose stored token is already stale (dormant user).
  function staleSession() {
    return {
      fetchHandler: fetchHandlerMock,
      getTokenInfo: vi.fn(async () => ({ expired: true })),
    };
  }
  // A session whose token is still valid (an active user). The token must
  // carry a future `expires_at` well past the resync margin, or the read is
  // refused before any authenticated call is made (issue #997). It exposes the
  // `getTokenSet` / `dpopFetch` internals the no-refresh handler needs; the
  // default `dpopFetch` returns an empty bell list, which a test overrides.
  function freshSession() {
    return {
      fetchHandler: fetchHandlerMock,
      getTokenInfo: vi.fn(async () => ({
        expired: false,
        expiresAt: new Date(Date.now() + 3_600_000),
      })),
      getTokenSet: vi.fn(async () => ({
        access_token: 'access-token',
        token_type: 'DPoP',
        aud: 'https://pds.example',
      })),
      dpopFetch: vi.fn(async () => jsonResponse({ subscriptions: [] })),
    };
  }

  it('makes no authenticated call for a user whose token is stale', async () => {
    restoreImpl.mockResolvedValueOnce(staleSession());
    const out = await fetchActivitySubscriptionsForResync('did:plc:host123');
    // The bell list is left untouched and no authenticated read is made.
    expect(out).toBeNull();
    expect(fetchHandlerMock).not.toHaveBeenCalled();
    // The token is restored without a refresh, never renewed on their behalf.
    expect(restoreImpl).toHaveBeenCalledWith('did:plc:host123', false);
  });

  it('reads the bell list when the token is still valid', async () => {
    const session = freshSession();
    session.dpopFetch.mockResolvedValueOnce(
      jsonResponse({
        subscriptions: [{ did: 'did:plc:suba', handle: 'suba.test' }],
      })
    );
    restoreImpl.mockResolvedValueOnce(session);
    const out = await fetchActivitySubscriptionsForResync('did:plc:host123');
    expect(out).toEqual(new Set(['did:plc:suba']));
    // The read goes through the no-refresh handler, not the session's own
    // (refreshing) fetchHandler.
    expect(session.dpopFetch).toHaveBeenCalledTimes(1);
    expect(fetchHandlerMock).not.toHaveBeenCalled();
  });

  it('never refreshes the token, even when it is still valid', async () => {
    restoreImpl.mockResolvedValueOnce(freshSession());
    await fetchActivitySubscriptionsForResync('did:plc:host123');
    // The resync must restore without refreshing (restore(did, false)).
    expect(restoreImpl).toHaveBeenCalledWith('did:plc:host123', false);
  });

  it('returns null without touching the fetch handler when the session lacks the no-refresh internals', async () => {
    // A session that has a fetchHandler but not the dpopFetch/getTokenSet
    // internals must not fall back to the refreshing fetchHandler; the read
    // fails closed so a dormant user's grant is not renewed (issue #1000).
    restoreImpl.mockResolvedValueOnce({
      fetchHandler: fetchHandlerMock,
      getTokenInfo: vi.fn(async () => ({
        expired: false,
        expiresAt: new Date(Date.now() + 3_600_000),
      })),
    });
    const out = await fetchActivitySubscriptionsForResync('did:plc:host123');
    expect(out).toBeNull();
    expect(fetchHandlerMock).not.toHaveBeenCalled();
  });

  it('fails closed without an authenticated call when the session cannot report its token', async () => {
    // A session that has the no-refresh internals but cannot report its token's
    // validity (no getTokenInfo) must not send a possibly-stale token to the
    // PDS: the read fails closed, touching neither the no-refresh handler nor
    // the session's own (refreshing) fetchHandler.
    const dpopFetch = vi.fn(async () => jsonResponse({ subscriptions: [] }));
    const session = {
      fetchHandler: fetchHandlerMock,
      getTokenSet: vi.fn(async () => ({
        access_token: 'access-token',
        token_type: 'DPoP',
        aud: 'https://pds.example',
      })),
      dpopFetch,
      // deliberately no getTokenInfo
    };
    restoreImpl.mockResolvedValueOnce(session);
    const out = await fetchActivitySubscriptionsForResync('did:plc:host123');
    expect(out).toBeNull();
    expect(dpopFetch).not.toHaveBeenCalled();
    expect(fetchHandlerMock).not.toHaveBeenCalled();
  });
});

// Issue #997: the resync read must never refresh the user's token. These tests
// drive the library's real session classes (OAuthSession + SessionGetter)
// rather than a hand-rolled mock, so the no-refresh pre-check and the
// no-refresh fetch handler are exercised against the library's actual token and
// refresh machinery.
function sha256Base64Url(input: string): string {
  return createHash('sha256').update(input).digest('base64url');
}

interface RealResyncFixture {
  session: InstanceType<typeof OAuthSession>;
  /** Throws if the session ever tries to refresh the token. */
  refreshSpy: ReturnType<typeof vi.fn>;
  /** Every PDS request the session's DPoP fetch made. */
  pdsCalls: { input: unknown; init?: unknown }[];
}

/**
 * Build a real {@link OAuthSession} backed by a real {@link SessionGetter},
 * seeded with the given token set. The PDS is a controllable stub and the only
 * token-refresh path is a spy, so a test can assert that no refresh happens.
 */
async function makeRealResyncSession(opts: {
  did: string;
  tokenSet: Record<string, unknown>;
  respond: (input: unknown, init?: unknown) => Response | Promise<Response>;
}): Promise<RealResyncFixture> {
  const dpopKey = await JoseKey.generate(['ES256']);

  // The only path that could renew the grant. If it is ever reached, a test
  // that expects "no refresh" has failed.
  const refreshSpy = vi.fn(async () => {
    throw new Error('token refresh attempted during a no-refresh resync read');
  });
  const serverFactory = {
    fromIssuer: async () => ({
      refresh: refreshSpy,
      revoke: async () => undefined,
    }),
  };

  // In-memory session store, pre-seeded with the session under test.
  const backing = new Map<string, unknown>();
  const store = {
    get: (k: string) => backing.get(k),
    set: (k: string, v: unknown) => {
      backing.set(k, v);
      return undefined;
    },
    del: (k: string) => {
      backing.delete(k);
      return undefined;
    },
  };
  await store.set(opts.did, {
    dpopKey,
    authMethod: 'dpop',
    tokenSet: opts.tokenSet,
  });

  const runtime = {
    usingLock: (_name: string, fn: () => unknown) => fn(),
    hasImplementationLock: false,
  };

  const sessionGetter = new SessionGetter(
    store as never,
    serverFactory as never,
    runtime as never,
    {},
  );

  const server = {
    dpopKey,
    serverMetadata: { dpop_signing_alg_values_supported: ['ES256'] },
    runtime: { sha256: (v: string) => sha256Base64Url(v) },
    dpopNonces: {
      get: async () => undefined,
      set: async () => undefined,
    },
    revoke: async () => undefined,
  };

  const pdsCalls: { input: unknown; init?: unknown }[] = [];
  const pdsFetch = (input: unknown, init?: unknown) => {
    pdsCalls.push({ input, init });
    return opts.respond(input, init);
  };

  const session = new OAuthSession(
    server as never,
    opts.did as never,
    sessionGetter,
    pdsFetch as never,
  );

  return { session, refreshSpy, pdsCalls };
}

describe('fetchActivitySubscriptionsForResync (issue #997)', () => {
  const DID = 'did:plc:host123';
  const PDS = 'https://pds.example';

  const baseTokenSet = {
    iss: PDS,
    aud: PDS,
    scope: 'atproto',
    access_token: 'access-token',
    token_type: 'DPoP',
    refresh_token: 'refresh-token',
  };

  it('makes no authenticated call when the token has no expires_at', async () => {
    const { session, refreshSpy, pdsCalls } = await makeRealResyncSession({
      did: DID,
      // No `expires_at`: validity is unknown, so the read must not proceed.
      tokenSet: { ...baseTokenSet, sub: DID },
      respond: () => jsonResponse({ subscriptions: [] }),
    });
    restoreImpl.mockResolvedValueOnce(session);

    const out = await fetchActivitySubscriptionsForResync(DID);

    expect(out).toBeNull();
    expect(pdsCalls).toHaveLength(0);
    expect(refreshSpy).not.toHaveBeenCalled();
  });

  it('does not refresh when the token is inside the refresh window', async () => {
    const { session, refreshSpy, pdsCalls } = await makeRealResyncSession({
      did: DID,
      // Expires in 30s: inside both the library's auto-refresh window and the
      // resync margin, so the read must bail out before touching the PDS.
      tokenSet: {
        ...baseTokenSet,
        sub: DID,
        expires_at: new Date(Date.now() + 30_000).toISOString(),
      },
      respond: () => jsonResponse({ subscriptions: [] }),
    });
    restoreImpl.mockResolvedValueOnce(session);

    const out = await fetchActivitySubscriptionsForResync(DID);

    expect(out).toBeNull();
    expect(pdsCalls).toHaveLength(0);
    expect(refreshSpy).not.toHaveBeenCalled();
  });

  it('does not refresh when the PDS answers 401 invalid_token', async () => {
    const { session, refreshSpy, pdsCalls } = await makeRealResyncSession({
      did: DID,
      // Valid and far from expiry, so the read proceeds to the PDS and then
      // meets a 401 — the case that must not trigger a refresh.
      tokenSet: {
        ...baseTokenSet,
        sub: DID,
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      },
      respond: () =>
        new Response(
          JSON.stringify({
            error: 'invalid_token',
            message: 'The access token is no longer valid',
          }),
          {
            status: 401,
            headers: {
              'content-type': 'application/json',
              'WWW-Authenticate':
                'DPoP error="invalid_token", error_description="The access token is no longer valid"',
            },
          },
        ),
    });
    restoreImpl.mockResolvedValueOnce(session);

    const out = await fetchActivitySubscriptionsForResync(DID);

    // The read fails (the token was rejected), but it did so WITHOUT refreshing
    // the token: the grant is not kept alive by the cron.
    expect(out).toBeNull();
    // Exactly one PDS attempt, and no refresh was triggered by the 401.
    expect(pdsCalls).toHaveLength(1);
    expect(refreshSpy).not.toHaveBeenCalled();
  });

  it('makes no authenticated call when the session cannot be restored', async () => {
    // If the session cannot be restored (never stored, cleared, or otherwise
    // gone), the resync must not make any authenticated call on the user's
    // behalf — it returns null and leaves the notify flags untouched.
    restoreImpl.mockRejectedValueOnce(new Error('no session'));
    const out = await fetchActivitySubscriptionsForResync(DID);
    expect(out).toBeNull();
    expect(restoreImpl).toHaveBeenCalledWith(DID, false);
  });

  it('still exposes dpopFetch and getTokenSet on the installed OAuthSession', async () => {
    // Canary for the no-refresh resync read (issue #1000): it relies on these
    // two (currently protected) members of the library's OAuthSession. If a
    // library upgrade renames or removes either, this fails CI so the resync
    // read is re-pointed before it silently falls back to a refreshing handler.
    const { session } = await makeRealResyncSession({
      did: DID,
      tokenSet: { ...baseTokenSet, sub: DID },
      respond: () => jsonResponse({ subscriptions: [] }),
    });
    const s = session as unknown as {
      dpopFetch?: unknown;
      getTokenSet?: unknown;
    };
    expect(typeof s.dpopFetch).toBe('function');
    expect(typeof s.getTokenSet).toBe('function');
  });

  it('still exposes getTokenInfo on the installed OAuthSession', async () => {
    // Canary: the no-refresh resync read relies on the session exposing
    // getTokenInfo to check the token's validity before any authenticated
    // call. If a library upgrade renames or removes it, this fails CI so the
    // read is re-pointed before the resync silently fails closed for every
    // user instead of resyncing.
    const { session } = await makeRealResyncSession({
      did: DID,
      tokenSet: { ...baseTokenSet, sub: DID },
      respond: () => jsonResponse({ subscriptions: [] }),
    });
    const s = session as unknown as { getTokenInfo?: unknown };
    expect(typeof s.getTokenInfo).toBe('function');
  });
});

describe('fetchActivitySubscriptions refresh behaviour', () => {
  it('does not force a refresh on the default (signup) path', async () => {
    // The generic reader keeps its auto-refresh behaviour: it passes an
    // undefined refresh flag rather than an explicit `false`.
    restoreImpl.mockResolvedValueOnce({
      fetchHandler: fetchHandlerMock,
      getTokenInfo: vi.fn(async () => ({ expired: false })),
    });
    fetchHandlerMock.mockResolvedValueOnce(
      jsonResponse({ subscriptions: [] })
    );
    await fetchActivitySubscriptions('did:plc:host123');
    expect(restoreImpl).toHaveBeenCalledWith('did:plc:host123', undefined);
  });
});

describe('buildAppProfileRecord', () => {
  it('builds a community.lexicon.app.profile record', () => {
    const record = buildAppProfileRecord({
      name: 'Rabble',
      description: 'Live audio spaces for the AT Protocol.',
      links: [{ uri: 'https://rabble.radio', label: 'Website' }],
      platforms: [APP_PROFILE_PLATFORM.web],
    });
    expect(record.$type).toBe('community.lexicon.app.profile');
    expect(record.name).toBe('Rabble');
    expect(record.links).toEqual([
      { uri: 'https://rabble.radio', label: 'Website' },
    ]);
    expect(record.platforms).toEqual([APP_PROFILE_PLATFORM.web]);
    expect(typeof record.createdAt).toBe('string');
  });

  it('rejects an empty links array', () => {
    expect(() => buildAppProfileRecord({ name: 'Rabble', links: [] })).toThrow(
      /links/
    );
  });

  it('rejects more than 12 links', () => {
    const links = Array.from({ length: 13 }, (_, i) => ({
      uri: `https://example.com/${i}`,
    }));
    expect(() => buildAppProfileRecord({ name: 'Rabble', links })).toThrow(
      /links/
    );
  });
});

describe('createAppPasswordSession', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('authenticates and returns the session', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        did: 'did:plc:app123',
        handle: 'rabble.bsky.social',
        accessJwt: 'jwt-token',
      })
    );

    const session = await createAppPasswordSession({
      identifier: 'rabble.bsky.social',
      password: 'xxxx-xxxx-xxxx-xxxx',
    });

    expect(session).toEqual({
      did: 'did:plc:app123',
      handle: 'rabble.bsky.social',
      accessJwt: 'jwt-token',
      service: 'https://bsky.social',
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(
      'https://bsky.social/xrpc/com.atproto.server.createSession'
    );
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      identifier: 'rabble.bsky.social',
      password: 'xxxx-xxxx-xxxx-xxxx',
    });
  });

  it('throws when createSession fails', async () => {
    fetchMock.mockResolvedValueOnce(new Response('bad creds', { status: 401 }));
    await expect(
      createAppPasswordSession({ identifier: 'x', password: 'y' })
    ).rejects.toThrow(/401/);
  });

  it('throws when the response is missing did or accessJwt', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    await expect(
      createAppPasswordSession({ identifier: 'x', password: 'y' })
    ).rejects.toThrow(/did or accessJwt/);
  });
});

describe('publishAppProfile', () => {
  const fetchMock = vi.fn();
  const session = {
    did: 'did:plc:app123',
    handle: 'rabble.bsky.social',
    accessJwt: 'jwt-token',
    service: 'https://bsky.social',
  };

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('writes community.lexicon.app.profile/self with a bearer token', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        uri: 'at://did:plc:app123/community.lexicon.app.profile/self',
        cid: VALID_CID,
      })
    );

    const result = await publishAppProfile({
      session,
      profile: { name: 'Rabble', links: [{ uri: 'https://rabble.radio' }] },
    });

    expect(result.ok).toBe(true);
    expect(result.uri).toBe(
      'at://did:plc:app123/community.lexicon.app.profile/self'
    );

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(
      'https://bsky.social/xrpc/com.atproto.repo.putRecord'
    );
    expect((init.headers as Headers).get('authorization')).toBe(
      'Bearer jwt-token'
    );
    expect((init.headers as Headers).get('content-type')).toBe(
      'application/json'
    );
    const body = await decodeBody(init.body);
    expect(body.repo).toBe('did:plc:app123');
    expect(body.collection).toBe('community.lexicon.app.profile');
    expect(body.rkey).toBe('self');
    expect((body.record as Record<string, unknown>).name).toBe('Rabble');
  });

  it('returns ok=false when the PDS errors', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonErrorResponse(500, 'InternalServerError', 'boom')
    );
    const result = await publishAppProfile({
      session,
      profile: { name: 'Rabble', links: [{ uri: 'https://rabble.radio' }] },
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/boom/);
  });
});

describe('buildPopularShowAnnouncementRecord', () => {
  it('includes the title, handle, tags and a link facet for the URL', () => {
    const record = buildPopularShowAnnouncementRecord({
      title: 'Late night jazz',
      hostHandle: 'alice.bsky.social',
      tags: ['music', 'chat'],
      spaceUrl: 'https://rabble.radio/show/sp1',
    });
    expect(record.$type).toBe('app.bsky.feed.post');
    const text = record.text as string;
    expect(text).toContain('Late night jazz');
    expect(text).toContain('@alice.bsky.social');
    expect(text).toContain('music, chat');
    expect(text).toContain('https://rabble.radio/show/sp1');
    expect(typeof record.createdAt).toBe('string');

    const facets = record.facets as Array<{
      index: { byteStart: number; byteEnd: number };
      features: Array<{ $type: string; uri: string }>;
    }>;
    expect(facets).toHaveLength(1);
    expect(facets[0].features[0]).toEqual({
      $type: 'app.bsky.richtext.facet#link',
      uri: 'https://rabble.radio/show/sp1',
    });
    const bytes = new TextEncoder().encode(text);
    const linkBytes = bytes.slice(facets[0].index.byteStart, facets[0].index.byteEnd);
    expect(new TextDecoder().decode(linkBytes)).toBe('https://rabble.radio/show/sp1');
  });

  it('omits the tags line when the show has no tags', () => {
    const record = buildPopularShowAnnouncementRecord({
      title: 'Untitled',
      hostHandle: 'alice.bsky.social',
      tags: [],
      spaceUrl: 'https://rabble.radio/show/sp1',
    });
    expect(record.text).not.toContain(' — ');
  });

  it('truncates a title near the app\'s 200-character limit so the post stays under 300 graphemes, keeping the link intact', () => {
    const title = 'A'.repeat(200);
    const spaceUrl = 'https://rabble.radio/show/sp1';
    const record = buildPopularShowAnnouncementRecord({
      title,
      hostHandle: 'a-fairly-long-custom-domain-handle.example.com',
      tags: ['Music & Audio', 'Gaming', 'Education'],
      spaceUrl,
    });
    const text = record.text as string;
    expect([...new Intl.Segmenter().segment(text)].length).toBeLessThanOrEqual(300);
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(3000);
    expect(text).toContain('…');
    expect(text.endsWith(spaceUrl)).toBe(true);

    const facets = record.facets as Array<{
      index: { byteStart: number; byteEnd: number };
      features: Array<{ uri: string }>;
    }>;
    const bytes = new TextEncoder().encode(text);
    const linkBytes = bytes.slice(facets[0].index.byteStart, facets[0].index.byteEnd);
    expect(new TextDecoder().decode(linkBytes)).toBe(spaceUrl);
  });

  it('drops the tags line (not just the title) when an unusually long handle alone leaves no room', () => {
    // A custom-domain handle long enough that handle + tags overflows the
    // post limit even with an empty title, but handle alone does not.
    const hostHandle = `${'a'.repeat(60)}.${'a'.repeat(60)}.${'a'.repeat(60)}.${'a'.repeat(30)}`;
    const spaceUrl = 'https://rabble.radio/show/sp1';
    const record = buildPopularShowAnnouncementRecord({
      title: 'Short title',
      hostHandle,
      tags: ['Music & Audio', 'Gaming', 'Education'],
      spaceUrl,
    });
    const text = record.text as string;
    expect([...new Intl.Segmenter().segment(text)].length).toBeLessThanOrEqual(300);
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(3000);
    expect(text).not.toContain('Music & Audio');
    expect(text).toContain(`@${hostHandle}`);
    expect(text.endsWith(spaceUrl)).toBe(true);
  });

  it('leaves a short title untouched', () => {
    const record = buildPopularShowAnnouncementRecord({
      title: 'Short',
      hostHandle: 'alice.bsky.social',
      tags: [],
      spaceUrl: 'https://rabble.radio/show/sp1',
    });
    expect(record.text).toContain('Short');
    expect(record.text).not.toContain('…');
  });
});

describe('publishPopularShowAnnouncement', () => {
  const session = {
    did: 'did:plc:app123',
    handle: 'rabble.radio',
    accessJwt: 'jwt-token',
    service: 'https://bsky.social',
  };

  beforeEach(() => {
    fetchHandlerMock.mockReset();
  });

  it('creates an app.bsky.feed.post record with a bearer token', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        uri: 'at://did:plc:app123/app.bsky.feed.post/abc',
        cid: VALID_CID,
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await publishPopularShowAnnouncement({
      session,
      title: 'Late night jazz',
      hostHandle: 'alice.bsky.social',
      tags: ['music'],
      spaceUrl: 'https://rabble.radio/show/sp1',
    });

    expect(result.ok).toBe(true);
    expect(result.uri).toBe('at://did:plc:app123/app.bsky.feed.post/abc');

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('https://bsky.social/xrpc/com.atproto.repo.createRecord');
    expect((init.headers as Headers).get('authorization')).toBe('Bearer jwt-token');
    const body = await decodeBody(init.body);
    expect(body.repo).toBe('did:plc:app123');
    expect(body.collection).toBe('app.bsky.feed.post');
    expect((body.record as Record<string, unknown>).text).toContain('Late night jazz');

    vi.unstubAllGlobals();
  });

  it('returns ok=false when the PDS errors', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonErrorResponse(500, 'InternalServerError', 'boom'));
    vi.stubGlobal('fetch', fetchMock);

    const result = await publishPopularShowAnnouncement({
      session,
      title: 'Late night jazz',
      hostHandle: 'alice.bsky.social',
      tags: [],
      spaceUrl: 'https://rabble.radio/show/sp1',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/boom/);

    vi.unstubAllGlobals();
  });

  it('returns ok=false without calling the PDS when the handle alone leaves the post over the limit', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    // A custom-domain handle long enough, on its own, to push the post over
    // 300 graphemes even with no tags and a short title.
    const hostHandle = `${'a'.repeat(60)}.${'a'.repeat(60)}.${'a'.repeat(60)}.${'a'.repeat(60)}.${'a'.repeat(10)}`;
    const result = await publishPopularShowAnnouncement({
      session,
      title: 'Hi',
      hostHandle,
      tags: [],
      spaceUrl: 'https://rabble.radio/show/sp1',
    });

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/limit/i);
    expect(fetchMock).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
  });
});

describe('listMentionNotifications', () => {
  const session = {
    did: 'did:plc:app123',
    handle: 'rabble.radio',
    accessJwt: 'jwt-token',
    service: 'https://bsky.social',
  };

  function notificationFixture(overrides: Record<string, unknown> = {}) {
    return {
      uri: 'at://did:plc:alice/app.bsky.feed.post/abc',
      cid: VALID_CID,
      author: { did: 'did:plc:alice', handle: 'alice.bsky.social' },
      reason: 'mention',
      record: { $type: 'app.bsky.feed.post', text: 'hey @rabble.radio!' },
      isRead: false,
      indexedAt: '2026-01-01T00:00:00.000Z',
      ...overrides,
    };
  }

  it('requests mention/reply/quote reasons and maps the response', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ notifications: [notificationFixture()] }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await listMentionNotifications(session);

    expect(result).toEqual([
      {
        uri: 'at://did:plc:alice/app.bsky.feed.post/abc',
        authorDid: 'did:plc:alice',
        authorHandle: 'alice.bsky.social',
        reason: 'mention',
        text: 'hey @rabble.radio!',
        indexedAt: '2026-01-01T00:00:00.000Z',
      },
    ]);

    const [url, init] = fetchMock.mock.calls[0];
    const calledUrl = new URL(String(url));
    expect(calledUrl.pathname).toBe('/xrpc/app.bsky.notification.listNotifications');
    expect(calledUrl.searchParams.getAll('reasons')).toEqual(['mention', 'reply', 'quote']);
    expect((init.headers as Headers).get('authorization')).toBe('Bearer jwt-token');

    vi.unstubAllGlobals();
  });

  it('falls back to a null text when the record has none', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        notifications: [notificationFixture({ record: { $type: 'app.bsky.feed.post' } })],
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const [result] = await listMentionNotifications(session);
    expect(result.text).toBeNull();

    vi.unstubAllGlobals();
  });

  it('throws on HTTP errors', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonErrorResponse(500, 'InternalServerError', 'boom'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(listMentionNotifications(session)).rejects.toThrow(/boom/);

    vi.unstubAllGlobals();
  });
});

describe('listLinkPosts', () => {
  const session = {
    did: 'did:plc:app123',
    handle: 'rabble.radio',
    accessJwt: 'jwt-token',
    service: 'https://bsky.social',
  };

  function postFixture(overrides: Record<string, unknown> = {}) {
    return {
      uri: 'at://did:plc:alice/app.bsky.feed.post/abc',
      cid: VALID_CID,
      author: { did: 'did:plc:alice', handle: 'alice.bsky.social' },
      record: { $type: 'app.bsky.feed.post', text: 'check out https://rabble.radio' },
      indexedAt: '2026-01-01T00:00:00.000Z',
      ...overrides,
    };
  }

  it('sends the domain param with a wildcard q and maps the response', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ posts: [postFixture()] }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await listLinkPosts(session, 'rabble.radio');

    expect(result).toEqual([
      {
        uri: 'at://did:plc:alice/app.bsky.feed.post/abc',
        authorDid: 'did:plc:alice',
        authorHandle: 'alice.bsky.social',
        reason: 'link',
        text: 'check out https://rabble.radio',
        indexedAt: '2026-01-01T00:00:00.000Z',
      },
    ]);

    const [url, init] = fetchMock.mock.calls[0];
    const calledUrl = new URL(String(url));
    expect(calledUrl.pathname).toBe('/xrpc/app.bsky.feed.searchPosts');
    expect(calledUrl.searchParams.get('q')).toBe('*');
    expect(calledUrl.searchParams.get('domain')).toBe('rabble.radio');
    expect(calledUrl.searchParams.get('sort')).toBe('latest');
    expect((init.headers as Headers).get('authorization')).toBe('Bearer jwt-token');

    vi.unstubAllGlobals();
  });

  it('falls back to a null text when the record has none', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        posts: [postFixture({ record: { $type: 'app.bsky.feed.post' } })],
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const [result] = await listLinkPosts(session, 'rabble.radio');
    expect(result.text).toBeNull();

    vi.unstubAllGlobals();
  });

  it('throws on HTTP errors', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonErrorResponse(500, 'InternalServerError', 'boom'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(listLinkPosts(session, 'rabble.radio')).rejects.toThrow(/boom/);

    vi.unstubAllGlobals();
  });
});
