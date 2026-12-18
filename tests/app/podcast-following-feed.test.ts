// tests/app/podcast-following-feed.test.ts
//
// /podcast/following/[token]/feed.xml renders the aggregated "shows I
// follow" feed, reached by a per-listener capability token instead of a
// handle (issue #241).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  getAllFollowedHostDids: vi.fn(),
  getPublishedEpisodesForFollowedHosts: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: { user: { findUnique: m.userFindUnique } },
}));
vi.mock('@/lib/host-follows', () => ({
  getAllFollowedHostDids: m.getAllFollowedHostDids,
}));
vi.mock('@/lib/recording', () => ({
  getPublishedEpisodesForFollowedHosts: m.getPublishedEpisodesForFollowedHosts,
}));
vi.mock('@/lib/spaces', () => ({
  defaultPublicOrigin: () => 'https://rabble.rodeo',
}));

import { GET, renderFollowingFeed } from '@/app/podcast/following/[token]/feed.xml/route';

const listener = {
  did: 'did:plc:listener',
  handle: 'listener.bsky.social',
  displayName: 'Lee <Listener>',
  avatarUrl: 'https://cdn.example/l.png',
};

function episode(overrides: Record<string, unknown> = {}) {
  return {
    recording: {
      id: 'rec1',
      spaceId: 'sp1',
      egressId: 'eg1',
      status: 'available' as const,
      startedAt: new Date('2026-11-01T10:00:00Z'),
      endedAt: new Date('2026-11-01T11:00:00Z'),
      expiresAt: new Date('2026-12-01T10:00:00Z'),
      s3Key: 'k',
      s3Bucket: 'b',
      contentType: 'video/mp4',
      sizeBytes: 4096,
      downloadUrl: null,
      hostDid: 'did:plc:host',
      published: true,
      publishedAt: new Date('2026-11-02T00:00:00Z'),
      pdsUploadStatus: null,
      pdsBlobCid: null,
      pdsSharedRecordUri: null,
      pdsRecordUri: null,
      pdsUploadError: null,
      transcripts: [],
      transcriptError: null,
      transcriptAttempts: 0,
      topics: [],
      createdAt: new Date('2026-11-01T10:00:00Z'),
      updatedAt: new Date('2026-11-01T10:00:00Z'),
      ...overrides,
    },
    space: { id: 'sp1', title: 'Friday jams', description: null, tags: ['Music'] },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('renderFollowingFeed', () => {
  it('produces an RSS document scoped by the listener, not the host', () => {
    const xml = renderFollowingFeed(listener, 'tok123', [episode()], 'https://rabble.rodeo');
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<title>Shows Lee &lt;Listener&gt; follows on Rabble Radio</title>');
    expect(xml).toContain(
      '<enclosure url="https://rabble.rodeo/api/recordings/rec1/audio?src=feed" length="4096" type="video/mp4" />'
    );
    expect(xml).toContain('href="https://rabble.rodeo/podcast/following/tok123/feed.xml" rel="self"');
  });

  it('renders an empty channel when nothing is published', () => {
    const xml = renderFollowingFeed({ ...listener, avatarUrl: null }, 'tok123', [], 'https://rabble.rodeo');
    expect(xml).not.toContain('<item>');
    expect(xml).not.toContain('itunes:image');
  });
});

describe('GET /podcast/following/[token]/feed.xml', () => {
  it('resolves the token, unions followed hosts, and serves a private feed', async () => {
    m.userFindUnique.mockResolvedValueOnce(listener);
    m.getAllFollowedHostDids.mockResolvedValueOnce(['did:plc:h1', 'did:plc:h2']);
    m.getPublishedEpisodesForFollowedHosts.mockResolvedValueOnce([episode()]);
    const res = await GET(new NextRequest('http://localhost/podcast/following/tok123/feed.xml'), {
      params: Promise.resolve({ token: 'tok123' }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/rss+xml');
    expect(res.headers.get('cache-control')).toBe('private, max-age=300');
    expect(await res.text()).toContain('<item>');
    expect(m.userFindUnique).toHaveBeenCalledWith({ where: { followingFeedToken: 'tok123' } });
    expect(m.getAllFollowedHostDids).toHaveBeenCalledWith('did:plc:listener');
    // The feed is not scoped by language: it aggregates every host the
    // listener follows, in whatever language each publishes.
    expect(m.getPublishedEpisodesForFollowedHosts).toHaveBeenCalledWith([
      'did:plc:h1',
      'did:plc:h2',
    ]);
  });

  it('does not scope by the owner locale: a podcatcher has no session', async () => {
    m.userFindUnique.mockResolvedValueOnce({ ...listener, locale: 'ja' });
    m.getAllFollowedHostDids.mockResolvedValueOnce(['did:plc:h1']);
    m.getPublishedEpisodesForFollowedHosts.mockResolvedValueOnce([episode()]);
    const res = await GET(new NextRequest('http://localhost/podcast/following/tok123/feed.xml'), {
      params: Promise.resolve({ token: 'tok123' }),
    });
    expect(res.status).toBe(200);
    expect(m.getPublishedEpisodesForFollowedHosts).toHaveBeenCalledWith(['did:plc:h1']);
  });

  it('404s for an unknown token', async () => {
    m.userFindUnique.mockResolvedValueOnce(null);
    const res = await GET(new NextRequest('http://localhost/podcast/following/nope/feed.xml'), {
      params: Promise.resolve({ token: 'nope' }),
    });
    expect(res.status).toBe(404);
    expect(m.getAllFollowedHostDids).not.toHaveBeenCalled();
  });

  it('404s for an empty token', async () => {
    const res = await GET(new NextRequest('http://localhost/podcast/following//feed.xml'), {
      params: Promise.resolve({ token: '' }),
    });
    expect(res.status).toBe(404);
    expect(m.userFindUnique).not.toHaveBeenCalled();
  });
});
