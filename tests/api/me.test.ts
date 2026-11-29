// tests/api/me.test.ts — GET /api/me

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  getSession: vi.fn(),
  findUnique: vi.fn(),
  getOrCreateFollowingFeedToken: vi.fn(),
  getAllFollowedHostDids: vi.fn(),
  getPublishedEpisodesForFollowedHosts: vi.fn(),
  toPublicReplay: vi.fn(),
}));

vi.mock('@/lib/session', () => ({ getSession: m.getSession }));
vi.mock('@/lib/db', () => ({ prisma: { user: { findUnique: m.findUnique } } }));
vi.mock('@/lib/feed-token', () => ({ getOrCreateFollowingFeedToken: m.getOrCreateFollowingFeedToken }));
vi.mock('@/lib/host-follows', () => ({ getAllFollowedHostDids: m.getAllFollowedHostDids }));
vi.mock('@/lib/recording', () => ({ getPublishedEpisodesForFollowedHosts: m.getPublishedEpisodesForFollowedHosts }));
vi.mock('@/lib/space-extras', () => ({ toPublicReplay: m.toPublicReplay }));
vi.mock('@/lib/spaces', () => ({ defaultPublicOrigin: () => 'https://rabble.test' }));

import { GET } from '@/app/api/me/route';

const row = {
  id: 'u1',
  did: 'did:plc:admin',
  handle: 'admin.test',
  displayName: 'Admin',
  avatarUrl: null,
  bannedAt: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  m.getSession.mockResolvedValue({ bluesky: { did: 'did:plc:admin' } });
  m.findUnique.mockResolvedValue({ ...row });
  m.getOrCreateFollowingFeedToken.mockResolvedValue('tok123');
  m.getAllFollowedHostDids.mockResolvedValue([]);
  m.getPublishedEpisodesForFollowedHosts.mockResolvedValue([]);
  process.env.ADMIN_DIDS = 'did:plc:admin';
});

afterEach(() => {
  delete process.env.ADMIN_DIDS;
});

describe('GET /api/me', () => {
  it('tells an admin that they are one', async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      did: 'did:plc:admin',
      isAdmin: true,
    });
  });

  it('says everyone else is not an admin', async () => {
    m.getSession.mockResolvedValue({ bluesky: { did: 'did:plc:guest' } });
    m.findUnique.mockResolvedValue({ ...row, did: 'did:plc:guest', handle: 'guest.test' });
    const res = await GET();
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ isAdmin: false });
  });

  it('carries the listener\'s following-feed URL', async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      followingFeedUrl: 'https://rabble.test/podcast/following/tok123/feed.xml',
    });
    expect(m.getOrCreateFollowingFeedToken).toHaveBeenCalledWith('did:plc:admin');
  });

  it('shapes each published episode like a Replay plus its show', async () => {
    const recording = { id: 'rec1' };
    const replay = { recordingId: 'rec1', audioUrl: '/api/recordings/rec1/audio' };
    m.getAllFollowedHostDids.mockResolvedValue(['did:plc:host1']);
    m.getPublishedEpisodesForFollowedHosts.mockResolvedValue([
      { recording, space: { id: 'space1', title: 'The Daily Show', description: null, tags: [] } },
    ]);
    m.toPublicReplay.mockReturnValue(replay);
    const res = await GET();
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      episodes: [{ replay, showId: 'space1', showTitle: 'The Daily Show' }],
    });
    expect(m.getPublishedEpisodesForFollowedHosts).toHaveBeenCalledWith(['did:plc:host1']);
    expect(m.toPublicReplay).toHaveBeenCalledWith(recording);
  });
});
