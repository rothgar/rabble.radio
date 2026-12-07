// tests/lib/bluesky-mentions.test.ts
//
// Exercises the Bluesky mentions/replies watcher's collection and
// uri-dedup logic (issue #670) against a mocked Prisma client and atproto
// helpers.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockFindMany, mockCreateMany } = vi.hoisted(() => ({
  mockFindMany: vi.fn(),
  mockCreateMany: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    blueskyMention: {
      findMany: mockFindMany,
      createMany: mockCreateMany,
    },
  },
}));

const {
  mockCreateAppPasswordSession,
  mockListMentionNotifications,
  mockListLinkPosts,
} = vi.hoisted(() => ({
  mockCreateAppPasswordSession: vi.fn(),
  mockListMentionNotifications: vi.fn(),
  mockListLinkPosts: vi.fn(),
}));

vi.mock('@/lib/atproto', () => ({
  createAppPasswordSession: mockCreateAppPasswordSession,
  listMentionNotifications: mockListMentionNotifications,
  listLinkPosts: mockListLinkPosts,
}));

import { blueskyPostUrl, collectBlueskyMentions, listMentions } from '@/lib/bluesky-mentions';

function notification(overrides: Record<string, unknown> = {}) {
  return {
    uri: 'at://did:plc:alice/app.bsky.feed.post/abc',
    authorDid: 'did:plc:alice',
    authorHandle: 'alice.bsky.social',
    reason: 'mention',
    text: 'hey @rabble.radio nice show',
    indexedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function linkPost(overrides: Record<string, unknown> = {}) {
  return {
    uri: 'at://did:plc:carol/app.bsky.feed.post/xyz',
    authorDid: 'did:plc:carol',
    authorHandle: 'carol.bsky.social',
    reason: 'link',
    text: 'check out https://rabble.radio',
    indexedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockFindMany.mockResolvedValue([]);
  mockListLinkPosts.mockResolvedValue([]);
  mockCreateAppPasswordSession.mockResolvedValue({
    did: 'did:plc:rabble',
    accessJwt: 'jwt',
    service: 'https://bsky.social',
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('collectBlueskyMentions', () => {
  beforeEach(() => {
    vi.stubEnv('ATPROTO_APP_PROFILE_IDENTIFIER', 'rabble.radio');
    vi.stubEnv('ATPROTO_APP_PROFILE_PASSWORD', 'app-password');
  });

  it('is a no-op when the app password secret is unset', async () => {
    vi.stubEnv('ATPROTO_APP_PROFILE_PASSWORD', '');
    const result = await collectBlueskyMentions();
    expect(result).toEqual({ collected: 0 });
    expect(mockCreateAppPasswordSession).not.toHaveBeenCalled();
    expect(mockListMentionNotifications).not.toHaveBeenCalled();
    expect(mockListLinkPosts).not.toHaveBeenCalled();
  });

  it('is a no-op when there are no new notifications', async () => {
    mockListMentionNotifications.mockResolvedValue([]);
    const result = await collectBlueskyMentions();
    expect(result).toEqual({ collected: 0 });
    expect(mockCreateMany).not.toHaveBeenCalled();
  });

  it('stores each new notification, deduped on uri', async () => {
    mockListMentionNotifications.mockResolvedValue([
      notification({ uri: 'at://a' }),
      notification({ uri: 'at://b', reason: 'reply' }),
    ]);

    const result = await collectBlueskyMentions();

    expect(result).toEqual({ collected: 2 });
    expect(mockCreateMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ uri: 'at://a', reason: 'mention' }),
        expect.objectContaining({ uri: 'at://b', reason: 'reply' }),
      ],
    });
  });

  it('chunks the insert under the D1 bind limit when a tick has many new mentions', async () => {
    // Each row binds 7 params; MENTION_CHUNK_SIZE caps a `createMany` well
    // under the 98-bind limit (src/lib/bind-limit.ts), so this many new
    // mentions in one tick must span more than one statement.
    const many = Array.from({ length: 30 }, (_, i) => notification({ uri: `at://${i}` }));
    mockListMentionNotifications.mockResolvedValue(many);

    const result = await collectBlueskyMentions();

    expect(result).toEqual({ collected: 30 });
    expect(mockCreateMany.mock.calls.length).toBeGreaterThan(1);
    const insertedUris = mockCreateMany.mock.calls.flatMap((call) =>
      (call[0].data as Array<{ uri: string }>).map((row) => row.uri)
    );
    expect(insertedUris).toHaveLength(30);
    expect(new Set(insertedUris).size).toBe(30);
    for (const call of mockCreateMany.mock.calls) {
      expect((call[0].data as unknown[]).length).toBeLessThanOrEqual(Math.floor(90 / 7));
    }
  });

  it('never inserts a notification whose uri is already stored', async () => {
    mockFindMany.mockResolvedValue([{ uri: 'at://a' }]);
    mockListMentionNotifications.mockResolvedValue([
      notification({ uri: 'at://a' }),
      notification({ uri: 'at://b' }),
    ]);

    const result = await collectBlueskyMentions();

    expect(result).toEqual({ collected: 1 });
    expect(mockCreateMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ uri: 'at://b' })],
    });
  });

  it('never double-inserts when the same tick is run twice', async () => {
    const notifications = [notification({ uri: 'at://a' })];
    mockListMentionNotifications.mockResolvedValue(notifications);

    await collectBlueskyMentions();
    mockFindMany.mockResolvedValue([{ uri: 'at://a' }]);
    const second = await collectBlueskyMentions();

    expect(second).toEqual({ collected: 0 });
    expect(mockCreateMany).toHaveBeenCalledTimes(1);
  });

  it('falls back to a null text when the notification carries none', async () => {
    mockListMentionNotifications.mockResolvedValue([
      notification({ uri: 'at://a', text: null }),
    ]);

    await collectBlueskyMentions();

    expect(mockCreateMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ uri: 'at://a', text: null })],
    });
  });

  it('searches both rabble.radio and rabble.rodeo for link posts each tick', async () => {
    mockListMentionNotifications.mockResolvedValue([]);
    mockListLinkPosts.mockResolvedValue([]);

    await collectBlueskyMentions();

    expect(mockListLinkPosts).toHaveBeenCalledWith(expect.anything(), 'rabble.radio');
    expect(mockListLinkPosts).toHaveBeenCalledWith(expect.anything(), 'rabble.rodeo');
  });

  it('stores a link post found by the site-link watcher', async () => {
    mockListMentionNotifications.mockResolvedValue([]);
    mockListLinkPosts.mockImplementation(async (_session: unknown, domain: string) =>
      domain === 'rabble.radio' ? [linkPost({ uri: 'at://link-a' })] : []
    );

    const result = await collectBlueskyMentions();

    expect(result).toEqual({ collected: 1 });
    expect(mockCreateMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ uri: 'at://link-a', reason: 'link' })],
    });
  });

  it('dedups a link post already stored from an earlier tick', async () => {
    mockListMentionNotifications.mockResolvedValue([]);
    mockListLinkPosts.mockResolvedValue([linkPost({ uri: 'at://link-a' })]);
    mockFindMany.mockResolvedValue([{ uri: 'at://link-a' }]);

    const result = await collectBlueskyMentions();

    expect(result).toEqual({ collected: 0 });
    expect(mockCreateMany).not.toHaveBeenCalled();
  });

  it('is a no-op and reports the error when the session fails', async () => {
    mockCreateAppPasswordSession.mockRejectedValue(new Error('boom'));
    const result = await collectBlueskyMentions();
    expect(result).toEqual({ collected: 0, error: 'session_failed' });
    expect(mockListMentionNotifications).not.toHaveBeenCalled();
  });

  it('is a no-op and reports the error when listing notifications fails', async () => {
    mockListMentionNotifications.mockRejectedValue(new Error('boom'));
    const result = await collectBlueskyMentions();
    expect(result).toEqual({ collected: 0, error: 'list_failed' });
    expect(mockCreateMany).not.toHaveBeenCalled();
  });
});

describe('blueskyPostUrl', () => {
  it('builds a bsky.app link from the post uri and author did', () => {
    expect(blueskyPostUrl('at://did:plc:alice/app.bsky.feed.post/abc', 'did:plc:alice')).toBe(
      'https://bsky.app/profile/did%3Aplc%3Aalice/post/abc'
    );
  });

  it('returns null for a uri with no rkey', () => {
    expect(blueskyPostUrl('', 'did:plc:alice')).toBeNull();
  });
});

describe('listMentions', () => {
  it('returns rows newest first with a post url', async () => {
    mockFindMany.mockResolvedValue([
      {
        id: 'm1',
        uri: 'at://did:plc:alice/app.bsky.feed.post/abc',
        authorDid: 'did:plc:alice',
        authorHandle: 'alice.bsky.social',
        reason: 'mention',
        text: 'hey @rabble.radio',
        indexedAt: new Date('2026-01-02T00:00:00Z'),
      },
    ]);

    const rows = await listMentions();

    expect(mockFindMany).toHaveBeenCalledWith({
      orderBy: { indexedAt: 'desc' },
      take: 200,
    });
    expect(rows).toEqual([
      expect.objectContaining({
        id: 'm1',
        postUrl: 'https://bsky.app/profile/did%3Aplc%3Aalice/post/abc',
      }),
    ]);
  });

  it('clamps the limit', async () => {
    mockFindMany.mockResolvedValue([]);
    await listMentions(10000);
    expect(mockFindMany).toHaveBeenCalledWith({ orderBy: { indexedAt: 'desc' }, take: 500 });
  });
});
