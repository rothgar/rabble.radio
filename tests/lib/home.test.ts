// tests/lib/home.test.ts

import { describe, expect, it } from 'vitest';
import type { PublicSpace } from '@/types';
import { buildHomeSections } from '@/lib/home';

function show(overrides: Partial<PublicSpace>): PublicSpace {
  return {
    id: 'sp', slug: 'sp', title: 'Show', description: null, isLive: false, status: 'active',
    scheduledAt: null, expiresAt: null, listenerCount: 0, speakerCount: 0, reactionCount: 0,
    tunedInCount: 0, likeCount: 0, sessionCount: 0, totalListeners: 0, hostedSeconds: 0, lastLiveAt: null,
    tags: [], createdAt: '', updatedAt: '', shareableUrl: '',
    host: { did: 'did:h', handle: 'h', displayName: null, avatarUrl: null, planBadge: null },
    onStageHosts: [{ did: 'did:h', handle: 'h', displayName: null, avatarUrl: null, planBadge: null }],
    replay: null, reminded: false, isNamedShow: false, podcastFeedEnabled: false, podcastFeedUrl: null, tipsEnabled: false,
    ...overrides,
  };
}

describe('buildHomeSections', () => {
  it('orders on-air rooms by live engagement and the rest by lifetime engagement', () => {
    const { onAir, popular, forYou } = buildHomeSections([
      show({ id: 'a', isLive: true, status: 'live', listenerCount: 1 }),
      show({ id: 'b', isLive: true, status: 'live', listenerCount: 10 }),
      show({ id: 'c', totalListeners: 5 }),
      show({ id: 'd', totalListeners: 50, likeCount: 3 }),
    ]);
    expect(onAir.map((s) => s.id)).toEqual(['b', 'a']);
    expect(popular.map((s) => s.id)).toEqual(['d', 'c']);
    expect(forYou).toEqual([]);
  });

  it('builds For you from followed hosts and followed people in rooms, live first', () => {
    const friend = { did: 'did:f', handle: 'f', displayName: null, avatarUrl: null, planBadge: null };
    const { forYou } = buildHomeSections([
      show({ id: 'x', hostFollowed: true }),
      show({ id: 'y', isLive: true, status: 'live', followedInRoom: [friend] }),
      show({ id: 'z', isLive: true, status: 'live', hostFollowed: false, followedInRoom: [] }),
    ]);
    expect(forYou.map((s) => s.id)).toEqual(['y', 'x']);
  });

  it('applies limits', () => {
    const many = Array.from({ length: 20 }, (_, i) => show({ id: `s${i}`, isLive: true, status: 'live' }));
    expect(buildHomeSections(many, { forYou: 6, onAir: 3, popular: 3 }).onAir).toHaveLength(3);
  });

  it('hides the viewer\'s own shows and blocked hosts from Popular, but not On air or For you', () => {
    const me = { did: 'did:me', handle: 'me', displayName: null, avatarUrl: null, planBadge: null };
    const blocked = { did: 'did:blocked', handle: 'blocked', displayName: null, avatarUrl: null, planBadge: null };
    const { popular, onAir, forYou } = buildHomeSections(
      [
        // Followed (not live): own-show exclusion from Popular must hold even though it's also a For you candidate.
        show({ id: 'mine', host: me, hostFollowed: true, totalListeners: 100 }),
        // Live (not followed): proves On air doesn't apply the own-show exclusion either.
        show({ id: 'mine-live', isLive: true, status: 'live', host: me, listenerCount: 5 }),
        show({ id: 'blocked-show', host: blocked, totalListeners: 100 }),
        show({ id: 'other', totalListeners: 1 }),
      ],
      undefined,
      { viewerDid: 'did:me', blockedDids: new Set(['did:blocked']) }
    );
    expect(popular.map((s) => s.id)).toEqual(['other']);
    expect(onAir.map((s) => s.id)).toEqual(['mine-live']);
    expect(forYou.map((s) => s.id)).toEqual(['mine']);
  });

  it('never puts the same show in two sections', () => {
    const friend = { did: 'did:f', handle: 'f', displayName: null, avatarUrl: null, planBadge: null };
    const { forYou, onAir, popular } = buildHomeSections([
      // Off air and by a followed host: a For you candidate and a Popular candidate.
      show({ id: 'replay-of-followed', hostFollowed: true, totalListeners: 50 }),
      // On air and followed in the room: a For you candidate and an On air candidate.
      show({ id: 'live-of-followed', isLive: true, status: 'live', followedInRoom: [friend], listenerCount: 4 }),
      show({ id: 'plain-replay', totalListeners: 10 }),
    ]);
    const ids = [...forYou, ...onAir, ...popular].map((s) => s.id);
    expect(ids).toEqual(['live-of-followed', 'replay-of-followed', 'plain-replay']);
    expect(popular.map((s) => s.id)).toEqual(['plain-replay']);
  });

  it('keeps the On air empty state honest when the only live show went to For you', () => {
    const friend = { did: 'did:f', handle: 'f', displayName: null, avatarUrl: null, planBadge: null };
    const { onAir, anyLive } = buildHomeSections([
      show({ id: 'live-of-followed', isLive: true, status: 'live', followedInRoom: [friend] }),
    ]);
    expect(onAir).toEqual([]);
    expect(anyLive).toBe(true);
  });

  it('falls Popular back to a For-you show that misses the For-you cap', () => {
    const manyFollowed = Array.from({ length: 6 }, (_, i) =>
      show({ id: `f${i}`, hostFollowed: true, totalListeners: 100 - i })
    );
    const { forYou, popular } = buildHomeSections([
      ...manyFollowed,
      show({ id: 'f6', hostFollowed: true, totalListeners: 1 }),
    ]);
    expect(forYou).toHaveLength(6);
    expect(popular.map((s) => s.id)).toContain('f6');
  });
});
