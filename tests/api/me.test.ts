// tests/api/me.test.ts — GET /api/me

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  getSession: vi.fn(),
  renewSessionIfStale: vi.fn(),
  findUnique: vi.fn(),
  getOrCreateFollowingFeedToken: vi.fn(),
  getAllFollowedHostDids: vi.fn(),
  getPublishedEpisodesForFollowedHosts: vi.fn(),
  toPublicReplay: vi.fn(),
  checkHostEligibility: vi.fn(),
  canUsePaidFeatures: vi.fn(),
  weeklyShowUsage: vi.fn(),
  planFor: vi.fn(),
  observeUserLocale: vi.fn(),
}));

vi.mock('@/lib/session', () => ({ getSession: m.getSession, renewSessionIfStale: m.renewSessionIfStale }));
vi.mock('@/lib/db', () => ({ prisma: { user: { findUnique: m.findUnique } } }));
vi.mock('@/lib/feed-token', () => ({ getOrCreateFollowingFeedToken: m.getOrCreateFollowingFeedToken }));
vi.mock('@/lib/host-follows', () => ({ getAllFollowedHostDids: m.getAllFollowedHostDids }));
vi.mock('@/lib/recording', () => ({ getPublishedEpisodesForFollowedHosts: m.getPublishedEpisodesForFollowedHosts }));
vi.mock('@/lib/space-extras', () => ({ toPublicReplay: m.toPublicReplay }));
vi.mock('@/lib/spaces', () => ({ defaultPublicOrigin: () => 'https://rabble.test' }));
vi.mock('@/lib/host-eligibility', () => ({
  checkHostEligibility: m.checkHostEligibility,
  MIN_FOLLOWERS: 100,
  MIN_FOLLOWS: 20,
}));
vi.mock('@/lib/paid-features', () => ({ canUsePaidFeatures: m.canUsePaidFeatures }));
vi.mock('@/lib/weekly-show-limit', () => ({ weeklyShowUsage: m.weeklyShowUsage }));
// Partial: src/lib/live.ts reads PLAN_LIMITS at module load, so a wholesale
// mock of this module breaks the import graph.
vi.mock('@/lib/plans', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/plans')>()),
  planFor: m.planFor,
}));
vi.mock('@/lib/users', () => ({ observeUserLocale: m.observeUserLocale }));

import type { NextRequest } from 'next/server';
import { GET } from '@/app/api/me/route';

function req(acceptLanguage?: string): NextRequest {
  const headers = new Headers();
  if (acceptLanguage) headers.set('accept-language', acceptLanguage);
  return { headers } as unknown as NextRequest;
}

const row = {
  id: 'u1',
  did: 'did:plc:admin',
  handle: 'admin.test',
  displayName: 'Admin',
  avatarUrl: null,
  bannedAt: null,
  locale: 'en',
  localeSetAt: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  m.getSession.mockResolvedValue({ bluesky: { did: 'did:plc:admin' } });
  m.findUnique.mockResolvedValue({ ...row });
  m.getOrCreateFollowingFeedToken.mockResolvedValue('tok123');
  m.getAllFollowedHostDids.mockResolvedValue([]);
  m.getPublishedEpisodesForFollowedHosts.mockResolvedValue([]);
  m.canUsePaidFeatures.mockResolvedValue(false);
  m.checkHostEligibility.mockResolvedValue({ eligible: true, followers: 500, follows: 500 });
  m.weeklyShowUsage.mockResolvedValue({ limit: null, used: 0, resetsAt: null });
  m.planFor.mockResolvedValue({ plan: 'free', source: 'free' });
  m.observeUserLocale.mockResolvedValue(undefined);
  process.env.ADMIN_DIDS = 'did:plc:admin';
});

afterEach(() => {
  delete process.env.ADMIN_DIDS;
});

describe('GET /api/me', () => {
  it('renews the session of a signed-in, unbanned user', async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(m.renewSessionIfStale).toHaveBeenCalledTimes(1);
  });

  it('never renews a signed-out, unknown or banned session', async () => {
    m.getSession.mockResolvedValueOnce({});
    expect((await GET(req())).status).toBe(401);
    m.findUnique.mockResolvedValueOnce(null);
    expect((await GET(req())).status).toBe(404);
    m.findUnique.mockResolvedValueOnce({ ...row, bannedAt: new Date('2026-11-18T00:00:00Z') });
    expect((await GET(req())).status).toBe(401);
    expect(m.renewSessionIfStale).not.toHaveBeenCalled();
  });

  it('tells an admin that they are one', async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      did: 'did:plc:admin',
      isAdmin: true,
    });
  });

  it('says everyone else is not an admin', async () => {
    m.getSession.mockResolvedValue({ bluesky: { did: 'did:plc:guest' } });
    m.findUnique.mockResolvedValue({ ...row, did: 'did:plc:guest', handle: 'guest.test' });
    const res = await GET(req());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ isAdmin: false });
  });

  it('tells a moderator that they are one (issue #459)', async () => {
    m.getSession.mockResolvedValue({ bluesky: { did: 'did:plc:mod' } });
    m.findUnique.mockResolvedValue({ ...row, did: 'did:plc:mod', handle: 'mod.test' });
    process.env.MODERATOR_DIDS = 'did:plc:mod';
    const res = await GET(req());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ isAdmin: false, isModerator: true });
    delete process.env.MODERATOR_DIDS;
  });

  it('says a non-moderator is not one', async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ isModerator: false });
  });

  it('carries the listener\'s following-feed URL', async () => {
    const res = await GET(req());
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
    const res = await GET(req());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      episodes: [{ replay, showId: 'space1', showTitle: 'The Daily Show' }],
    });
    // The user's stored locale is 'en', so the feed is scoped to it (issue #1004).
    expect(m.getPublishedEpisodesForFollowedHosts).toHaveBeenCalledWith(['did:plc:host1'], 'en');
    expect(m.toPublicReplay).toHaveBeenCalledWith(recording);
  });

  it('carries host eligibility (issue #475)', async () => {
    m.checkHostEligibility.mockResolvedValueOnce({ eligible: false, followers: 42, follows: 18 });
    const res = await GET(req());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      hostEligibility: { eligible: false, followers: 42, follows: 18, minFollowers: 100, minFollows: 20 },
    });
    expect(m.checkHostEligibility).toHaveBeenCalledWith(
      expect.objectContaining({ did: 'did:plc:admin' }),
      { failOpen: true }
    );
  });

  // Issue #585: the viewer's own ring, for /me and the apps' Me screens.
  it('carries the viewer\'s own plan badge', async () => {
    m.planFor.mockResolvedValue({ plan: 'plus', source: 'subscription' });
    const res = await GET(req());
    await expect(res.json()).resolves.toMatchObject({ planBadge: 'dj' });
  });

  it('names the viewer\'s plan for the apps\' Me screens (issue #914)', async () => {
    m.planFor.mockResolvedValue({ plan: 'pro', source: 'subscription' });
    const res = await GET(req());
    await expect(res.json()).resolves.toMatchObject({
      plan: 'pro',
      planName: 'Producer',
      planBadge: 'producer',
    });
  });

  it('names an admin\'s plan as Admin and keeps the producer badge', async () => {
    m.planFor.mockResolvedValue({ plan: 'admin', source: 'free' });
    const res = await GET(req());
    await expect(res.json()).resolves.toMatchObject({
      plan: 'admin',
      planName: 'Admin',
      planBadge: 'producer',
    });
  });

  it('carries a null badge for a Pirate, and nothing else about the plan', async () => {
    const res = await GET(req());
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.planBadge).toBeNull();
    expect(body).toMatchObject({ plan: 'free', planName: 'Pirate' });
    for (const leaked of ['planSource', 'giftPlan', 'giftPlanUntil', 'limits', 'subscription']) {
      expect(body).not.toHaveProperty(leaked);
    }
  });

  it('still answers when the plan lookup fails, degrading to the baseline plan', async () => {
    m.planFor.mockRejectedValue(new Error('d1 is down'));
    const res = await GET(req());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ planBadge: null, plan: 'free', planName: 'Pirate' });
  });

  it('carries a podcatcher link for every entry in the following feed (issue #914)', async () => {
    const res = await GET(req());
    const body = (await res.json()) as { followingFeedUrl: string; followingFeedLinks: Array<{ id: string; name: string; href: string; kind: string }> };
    expect(body.followingFeedLinks).toHaveLength(7);
    const pocket = body.followingFeedLinks.find((l) => l.id === 'pocket-casts');
    expect(pocket).toMatchObject({
      name: 'Pocket Casts',
      kind: 'web',
      href: `https://pca.st/feed/${encodeURIComponent(body.followingFeedUrl)}`,
    });
    for (const link of body.followingFeedLinks) {
      expect(link.href.length).toBeGreaterThan(0);
    }
  });

  it('carries paidFeatures for the mobile create screen', async () => {
    m.canUsePaidFeatures.mockResolvedValueOnce(true);
    const res = await GET(req());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ paidFeatures: true });
    expect(m.canUsePaidFeatures).toHaveBeenCalledWith(expect.objectContaining({ did: 'did:plc:admin' }));
  });

  it('shows the free, locked UI when the paid-features lookup fails', async () => {
    m.canUsePaidFeatures.mockRejectedValueOnce(new Error('db down'));
    const res = await GET(req());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ paidFeatures: false });
  });

  it("carries the host's weekly show usage for the mobile app (issue #517)", async () => {
    m.weeklyShowUsage.mockResolvedValueOnce({ limit: 3, used: 3, resetsAt: '2026-01-15T19:30:00.000Z' });
    const res = await GET(req());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      weeklyShowUsage: { limit: 3, used: 3, resetsAt: '2026-01-15T19:30:00.000Z' },
    });
    expect(m.weeklyShowUsage).toHaveBeenCalledWith('did:plc:admin');
  });

  it('shows nothing when the weekly show usage lookup fails', async () => {
    m.weeklyShowUsage.mockRejectedValueOnce(new Error('db down'));
    const res = await GET(req());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      weeklyShowUsage: { limit: null, used: 0, resetsAt: null },
    });
  });

  describe('locale (issue #500)', () => {
    it("updates the stored locale from the app's Accept-Language when it differs", async () => {
      const res = await GET(req('ja,en;q=0.5'));
      expect(res.status).toBe(200);
      expect(m.observeUserLocale).toHaveBeenCalledWith('did:plc:admin', 'ja');
    });

    it('leaves the stored locale alone when Accept-Language already matches it', async () => {
      const res = await GET(req('en-US'));
      expect(res.status).toBe(200);
      expect(m.observeUserLocale).not.toHaveBeenCalled();
    });

    it('leaves the stored locale alone with no recognizable Accept-Language', async () => {
      const res = await GET(req('fr'));
      expect(res.status).toBe(200);
      expect(m.observeUserLocale).not.toHaveBeenCalled();
    });
  });

  describe('locale (issue #562)', () => {
    it('does not clobber a stored switcher choice with the browser Accept-Language', async () => {
      m.findUnique.mockResolvedValueOnce({ ...row, locale: 'ja', localeSetAt: new Date('2026-01-01T00:00:00Z') });
      const res = await GET(req('en-US,en;q=0.9'));
      expect(res.status).toBe(200);
      expect(m.observeUserLocale).not.toHaveBeenCalled();
    });
  });
});
