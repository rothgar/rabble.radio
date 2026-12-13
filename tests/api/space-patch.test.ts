// tests/api/space-patch.test.ts
//
// PATCH /api/spaces/[id]: hosts rename the show and pick station topics
// from inside the room.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  resolveSpaceForUser: vi.fn(),
  updateSpace: vi.fn(),
  publishLiveStatus: vi.fn(async () => ({ ok: true })),
  publishCalendarEvent: vi.fn(async () => ({ ok: true, uri: 'at://x', cid: 'cid1' })),
  updateCalendarEventStatus: vi.fn(async () => ({ ok: true })),
  setCalendarEvent: vi.fn(),
  broadcastRoomData: vi.fn(async () => true),
  setShowInvites: vi.fn(),
  getLiveSession: vi.fn(async (): Promise<{ liveStatusDid: string } | null> => null),
  getLiveKitClient: vi.fn(),
  listParticipants: vi.fn(async () => [] as Array<{ identity: string }>),
  canJoinRestrictedSpace: vi.fn(async (_space: unknown, _identity: string) => false),
  kickFromSpace: vi.fn(async () => ({ ok: true as const })),
  // isShowHost (issue #682): no co-hosts by default, so a non-owner caller
  // is never treated as a co-host.
  showHostFindUnique: vi.fn<() => Promise<{ status: string } | null>>(async () => null),
  // Paid by default; the plan gate has its own tests below.
  canUsePaidFeatures: vi.fn(async () => true),
}));

vi.mock('@/lib/paid-features', () => ({
  canUsePaidFeatures: m.canUsePaidFeatures,
  PAID_FEATURE_MESSAGES: {
    schedule: 'Scheduling a show is part of a paid plan.',
    audience: 'Choosing who can join is part of a paid plan.',
  },
  PLAN_REQUIRED: 'plan_required',
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/spaces', () => ({
  getSpaceById: vi.fn(),
  getSpaceBySlug: vi.fn(),
  originFromRequest: (request: Request) => new URL(request.url).origin,
  defaultPublicOrigin: () => 'https://rabble.invalid',
  resolveSpaceForUser: m.resolveSpaceForUser,
  setSpaceLive: vi.fn(),
  setCalendarEvent: m.setCalendarEvent,
  updateSpace: m.updateSpace,
  toPublicSpace: (s: Record<string, unknown>) => ({ ...s, shareableUrl: 'x' }),
  SPACE_STATUS: {
    SCHEDULED: 'scheduled',
    ACTIVE: 'active',
    LIVE: 'live',
    ENDED: 'ended',
    EXPIRED: 'expired',
  },
}));
vi.mock('@/lib/atproto', () => ({
  publishLiveStatus: m.publishLiveStatus,
  deleteLiveStatus: vi.fn(),
  publishCalendarEvent: m.publishCalendarEvent,
  updateCalendarEventStatus: m.updateCalendarEventStatus,
  CALENDAR_EVENT_STATUS: {
    scheduled: 'community.lexicon.calendar.event#scheduled',
    cancelled: 'community.lexicon.calendar.event#cancelled',
  },
}));
vi.mock('@/lib/livekit', () => ({
  broadcastRoomData: m.broadcastRoomData,
  roomNameForSpace: (id: string) => `space-${id}`,
  getLiveKitClient: m.getLiveKitClient,
}));
vi.mock('@/lib/stage', () => ({
  kickFromSpace: m.kickFromSpace,
}));
vi.mock('@/lib/metrics', () => ({
  getLiveSession: m.getLiveSession,
}));
vi.mock('@/lib/anonymous', () => ({
  isAnonymousIdentity: (identity: string) => identity.startsWith('anon:'),
}));
vi.mock('@/lib/audience', async () => {
  const actual = await vi.importActual<typeof import('@/lib/audience')>('@/lib/audience');
  return {
    ...actual,
    isValidDidString: (v: unknown) => typeof v === 'string' && v.startsWith('did:'),
    MAX_SHOW_INVITES: 500,
    setShowInvites: m.setShowInvites,
    listShowInvites: vi.fn(async () => []),
    canJoinRestrictedSpace: m.canJoinRestrictedSpace,
  };
});
vi.mock('@/lib/db', () => ({
  prisma: {
    showHost: { findUnique: m.showHostFindUnique },
  },
}));
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

function space(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sp1',
    title: 'Old title',
    description: null,
    hostId: 'did:plc:host',
    isLive: false,
    tags: [],
    audience: 'public',
    host: { did: 'did:plc:host', handle: 'alice.bsky.social' },
    ...overrides,
  };
}

function patch(body: unknown) {
  return new NextRequest('http://localhost/api/spaces/sp1', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}
const ctx = { params: Promise.resolve({ id: 'sp1' }) };

beforeEach(() => {
  vi.clearAllMocks();
  m.getCurrentUser.mockResolvedValue({ did: 'did:plc:host', handle: 'alice.bsky.social', locale: 'ja' });
  m.resolveSpaceForUser.mockResolvedValue({ space: space(), isHost: true });
  m.updateSpace.mockImplementation(async (_id: string, input: Record<string, unknown>) =>
    space({ ...input, tags: (input.tags as string[]) ?? [] })
  );
  m.getLiveKitClient.mockReturnValue({ listParticipants: m.listParticipants });
  m.listParticipants.mockResolvedValue([]);
  m.canJoinRestrictedSpace.mockResolvedValue(false);
});

describe('PATCH /api/spaces/[id]', () => {
  it('requires a session', async () => {
    m.getCurrentUser.mockResolvedValueOnce(null);
    const { PATCH } = await import('@/app/api/spaces/[id]/route');
    const res = await PATCH(patch({ title: 'x' }), ctx);
    expect(res.status).toBe(401);
  });

  it('only the host may edit', async () => {
    // A caller whose DID is neither the host's nor an accepted co-host's.
    m.getCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:stranger',
      handle: 'stranger.bsky.social',
      locale: 'ja',
    });
    m.resolveSpaceForUser.mockResolvedValueOnce({ space: space(), isHost: false });
    const { PATCH } = await import('@/app/api/spaces/[id]/route');
    const res = await PATCH(patch({ title: 'x' }), ctx);
    // 404, not 403: a non-host must not be able to confirm the show exists
    // (issue #778).
    expect(res.status).toBe(404);
    expect(m.updateSpace).not.toHaveBeenCalled();
  });

  it('validates the body', async () => {
    const { PATCH } = await import('@/app/api/spaces/[id]/route');
    expect((await PATCH(patch({}), ctx)).status).toBe(400);
    expect((await PATCH(patch({ title: '   ' }), ctx)).status).toBe(400);
    expect((await PATCH(patch({ tags: 'Music' }), ctx)).status).toBe(400);
    expect((await PATCH(patch({ tags: ['Nonsense'] }), ctx)).status).toBe(400);
    expect(m.updateSpace).not.toHaveBeenCalled();
  });

  it('updates title, description and tags and tells the room', async () => {
    const { PATCH } = await import('@/app/api/spaces/[id]/route');
    const res = await PATCH(
      patch({ title: 'Morning show', description: 'Coffee talk', tags: ['Music', 'Comedy'] }),
      ctx
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.space.title).toBe('Morning show');
    expect(m.updateSpace).toHaveBeenCalledWith('sp1', {
      title: 'Morning show',
      description: 'Coffee talk',
      tags: ['Music', 'Comedy'],
    });
    expect(m.broadcastRoomData).toHaveBeenCalledWith('space-sp1', {
      type: 'space_updated',
      spaceId: 'sp1',
      title: 'Morning show',
      description: 'Coffee talk',
      tags: ['Music', 'Comedy'],
      musicMood: null,
      musicOnStage: true,
      saveToPds: false,
    });
    // Off air: nothing is republished to Bluesky.
    expect(m.publishLiveStatus).not.toHaveBeenCalled();
  });

  it('saves a music mood, clears it with null, and rejects unknown moods', async () => {
    const { PATCH } = await import('@/app/api/spaces/[id]/route');
    const ok = await PATCH(patch({ musicMood: 'lounge' }), ctx);
    expect(ok.status).toBe(200);
    expect(m.updateSpace).toHaveBeenCalledWith('sp1', { musicMood: 'lounge' });
    expect(m.broadcastRoomData).toHaveBeenLastCalledWith('space-sp1', expect.objectContaining({ musicMood: 'lounge' }));
    expect((await ok.json()).space.musicMood).toBe('lounge');

    const cleared = await PATCH(patch({ musicMood: null }), ctx);
    expect(cleared.status).toBe(200);
    expect(m.updateSpace).toHaveBeenLastCalledWith('sp1', { musicMood: null });

    const bad = await PATCH(patch({ musicMood: 'death-metal' }), ctx);
    expect(bad.status).toBe(400);
    expect((await bad.json()).message).toMatch(/mood/i);
  });

  it('moves music on or off the stage without touching the mood, and rejects a non-boolean', async () => {
    const { PATCH } = await import('@/app/api/spaces/[id]/route');
    const ok = await PATCH(patch({ musicOnStage: false }), ctx);
    expect(ok.status).toBe(200);
    expect(m.updateSpace).toHaveBeenCalledWith('sp1', { musicOnStage: false });
    expect(m.broadcastRoomData).toHaveBeenLastCalledWith(
      'space-sp1',
      expect.objectContaining({ musicOnStage: false })
    );

    const bad = await PATCH(patch({ musicOnStage: 'nope' }), ctx);
    expect(bad.status).toBe(400);
    expect((await bad.json()).message).toMatch(/musicOnStage/i);
  });

  it('turns the show podcast feed on or off, and rejects a non-boolean', async () => {
    const { PATCH } = await import('@/app/api/spaces/[id]/route');
    const ok = await PATCH(patch({ podcastFeedEnabled: true }), ctx);
    expect(ok.status).toBe(200);
    expect(m.updateSpace).toHaveBeenCalledWith('sp1', { podcastFeedEnabled: true });

    const bad = await PATCH(patch({ podcastFeedEnabled: 'yes' }), ctx);
    expect(bad.status).toBe(400);
    expect(m.updateSpace).toHaveBeenCalledTimes(1);
  });

  it('saves the per-show PDS opt-in, and rejects a non-boolean (issue #923)', async () => {
    const { PATCH } = await import('@/app/api/spaces/[id]/route');
    const ok = await PATCH(patch({ saveToPds: true }), ctx);
    expect(ok.status).toBe(200);
    expect(m.updateSpace).toHaveBeenCalledWith('sp1', { saveToPds: true });

    const bad = await PATCH(patch({ saveToPds: 'yes' }), ctx);
    expect(bad.status).toBe(400);
    expect(m.updateSpace).toHaveBeenCalledTimes(1);
  });

  it('tells the room the PDS opt-in state so on-stage guests see the notice (issue #930)', async () => {
    const { PATCH } = await import('@/app/api/spaces/[id]/route');

    // Turning the opt-in on broadcasts the flag so in-room guests learn their
    // audio will be copied to the host's PDS.
    const on = await PATCH(patch({ saveToPds: true }), ctx);
    expect(on.status).toBe(200);
    expect(m.broadcastRoomData).toHaveBeenLastCalledWith(
      'space-sp1',
      expect.objectContaining({ type: 'space_updated', saveToPds: true })
    );

    // Turning it off broadcasts the cleared flag too.
    const off = await PATCH(patch({ saveToPds: false }), ctx);
    expect(off.status).toBe(200);
    expect(m.broadcastRoomData).toHaveBeenLastCalledWith(
      'space-sp1',
      expect.objectContaining({ type: 'space_updated', saveToPds: false })
    );
  });

  it('refuses the PDS opt-in for a restricted show, in either order (issue #923)', async () => {
    const { PATCH } = await import('@/app/api/spaces/[id]/route');

    // Already restricted: opting in would ship the guests' audio past the
    // audience gate.
    m.resolveSpaceForUser.mockResolvedValueOnce({
      space: space({ audience: 'followers' }),
      isHost: true,
    });
    const restricted = await PATCH(patch({ saveToPds: true }), ctx);
    expect(restricted.status).toBe(400);

    // Restricting and opting in in the same request is refused too.
    const both = await PATCH(patch({ audience: 'followers', saveToPds: true }), ctx);
    expect(both.status).toBe(400);

    // Turning it off again is always fine.
    const off = await PATCH(patch({ saveToPds: false }), ctx);
    expect(off.status).toBe(200);
    expect(m.updateSpace).toHaveBeenCalledTimes(1);
    expect(m.updateSpace).toHaveBeenCalledWith('sp1', { saveToPds: false });
  });

  it('refuses to restrict a show that already opted into the PDS copy (issue #923)', async () => {
    m.resolveSpaceForUser.mockResolvedValueOnce({
      space: space({ audience: 'public', saveToPds: true }),
      isHost: true,
    });
    m.resolveSpaceForUser.mockResolvedValueOnce({
      space: space({ audience: 'public', saveToPds: true }),
      isHost: true,
    });
    const { PATCH } = await import('@/app/api/spaces/[id]/route');

    // Restricting the audience of an opted-in show would leave it flagged
    // for a public export, so the patch is refused.
    const restricted = await PATCH(patch({ audience: 'followers' }), ctx);
    expect(restricted.status).toBe(400);
    expect(m.updateSpace).not.toHaveBeenCalled();

    // The way out: switching the copy off is always allowed.
    const off = await PATCH(patch({ saveToPds: false }), ctx);
    expect(off.status).toBe(200);
    expect(m.updateSpace).toHaveBeenCalledWith('sp1', { saveToPds: false });
  });

  it('refuses to switch the PDS copy on while live, but allows switching it off (issue #923)', async () => {
    m.resolveSpaceForUser.mockResolvedValueOnce({ space: space({ isLive: true }), isHost: true });
    m.resolveSpaceForUser.mockResolvedValueOnce({ space: space({ isLive: true }), isHost: true });
    const { PATCH } = await import('@/app/api/spaces/[id]/route');

    const on = await PATCH(patch({ saveToPds: true }), ctx);
    expect(on.status).toBe(400);

    const off = await PATCH(patch({ saveToPds: false }), ctx);
    expect(off.status).toBe(200);
    expect(m.updateSpace).toHaveBeenCalledTimes(1);
    expect(m.updateSpace).toHaveBeenCalledWith('sp1', { saveToPds: false });
  });

  it('refuses the PDS opt-in to an accepted co-host: it is owner-only (issue #923)', async () => {
    m.getCurrentUser.mockResolvedValueOnce({
      did: 'did:plc:cohost',
      handle: 'co.bsky.social',
      locale: 'ja',
    });
    m.resolveSpaceForUser.mockResolvedValueOnce({
      space: space({ hostId: 'did:plc:host' }),
      isHost: false,
    });
    m.showHostFindUnique.mockResolvedValueOnce({ status: 'accepted' });
    const { PATCH } = await import('@/app/api/spaces/[id]/route');
    const res = await PATCH(patch({ saveToPds: true }), ctx);
    expect(res.status).toBe(403);
    expect(m.updateSpace).not.toHaveBeenCalled();
  });

  it('republishes the Bluesky live status when the banner owner renames an on-air show', async () => {
    m.updateSpace.mockResolvedValueOnce(space({ title: 'Renamed', isLive: true }));
    // The current user (did:plc:host) is the one who put the show on air, so
    // they own the live-status banner and republishing is allowed.
    m.getLiveSession.mockResolvedValueOnce({ liveStatusDid: 'did:plc:host' });
    const { PATCH } = await import('@/app/api/spaces/[id]/route');
    const res = await PATCH(patch({ title: 'Renamed' }), ctx);
    expect(res.status).toBe(200);
    expect(m.publishLiveStatus).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Renamed', spaceUrl: 'https://rabble.invalid/show/sp1', locale: 'ja' })
    );
  });

  it('does not republish the live status when a co-host (not the banner owner) renames the show', async () => {
    m.updateSpace.mockResolvedValueOnce(space({ title: 'Renamed', isLive: true }));
    // The banner lives on a different account than the one renaming now, so
    // republishing from this account would drop a second, orphaned banner.
    m.getLiveSession.mockResolvedValueOnce({ liveStatusDid: 'did:plc:someone-else' });
    const { PATCH } = await import('@/app/api/spaces/[id]/route');
    const res = await PATCH(patch({ title: 'Renamed' }), ctx);
    expect(res.status).toBe(200);
    expect(m.publishLiveStatus).not.toHaveBeenCalled();
  });

  it('republishes the calendar event when renaming or re-describing a scheduled show', async () => {
    m.updateSpace.mockResolvedValueOnce(
      space({
        title: 'Renamed',
        description: 'New blurb',
        status: 'scheduled',
        scheduledAt: new Date('2026-12-01T18:00:00.000Z'),
        calendarEventUri: 'at://did:plc:host/community.lexicon.calendar.event/sp1',
        calendarEventCid: 'cid1',
      })
    );
    const { PATCH } = await import('@/app/api/spaces/[id]/route');
    const res = await PATCH(patch({ title: 'Renamed', description: 'New blurb' }), ctx);
    expect(res.status).toBe(200);
    expect(m.publishCalendarEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        session: { did: 'did:plc:host', handle: 'alice.bsky.social' },
        rkey: 'sp1',
        title: 'Renamed',
        description: 'New blurb',
        spaceUrl: 'https://rabble.invalid/show/sp1',
      })
    );
  });

  it('leaves the calendar event alone when neither its title nor its description changed', async () => {
    m.updateSpace.mockResolvedValueOnce(
      space({
        status: 'scheduled',
        scheduledAt: new Date('2026-12-01T18:00:00.000Z'),
        calendarEventUri: 'at://did:plc:host/community.lexicon.calendar.event/sp1',
      })
    );
    const { PATCH } = await import('@/app/api/spaces/[id]/route');
    const res = await PATCH(patch({ tags: ['Music'] }), ctx);
    expect(res.status).toBe(200);
    expect(m.publishCalendarEvent).not.toHaveBeenCalled();
  });

  it('does not publish a calendar event for a scheduled show that never had one', async () => {
    m.updateSpace.mockResolvedValueOnce(
      space({ status: 'scheduled', scheduledAt: new Date('2026-12-01T18:00:00.000Z') })
    );
    const { PATCH } = await import('@/app/api/spaces/[id]/route');
    const res = await PATCH(patch({ title: 'Renamed' }), ctx);
    expect(res.status).toBe(200);
    expect(m.publishCalendarEvent).not.toHaveBeenCalled();
  });

  it('does not republish the calendar event for a live show that still carries a calendarEventUri', async () => {
    m.updateSpace.mockResolvedValueOnce(
      space({
        title: 'Renamed',
        status: 'live',
        isLive: true,
        scheduledAt: new Date('2026-12-01T18:00:00.000Z'),
        calendarEventUri: 'at://did:plc:host/community.lexicon.calendar.event/sp1',
      })
    );
    const { PATCH } = await import('@/app/api/spaces/[id]/route');
    const res = await PATCH(patch({ title: 'Renamed' }), ctx);
    expect(res.status).toBe(200);
    expect(m.publishCalendarEvent).not.toHaveBeenCalled();
  });

  describe('audience (issue #331)', () => {
    it('rejects an unknown audience value', async () => {
      const { PATCH } = await import('@/app/api/spaces/[id]/route');
      const res = await PATCH(patch({ audience: 'secret' }), ctx);
      expect(res.status).toBe(400);
      expect(m.updateSpace).not.toHaveBeenCalled();
    });

    it('refuses to restrict a scheduled show', async () => {
      m.resolveSpaceForUser.mockResolvedValueOnce({
        space: space({ status: 'scheduled' }),
        isHost: true,
      });
      const { PATCH } = await import('@/app/api/spaces/[id]/route');
      const res = await PATCH(patch({ audience: 'invited' }), ctx);
      expect(res.status).toBe(400);
      expect(m.updateSpace).not.toHaveBeenCalled();
    });

    it('refuses to restrict a show for a host without a paid plan', async () => {
      m.canUsePaidFeatures.mockResolvedValueOnce(false);
      const { PATCH } = await import('@/app/api/spaces/[id]/route');
      const res = await PATCH(patch({ audience: 'following' }), ctx);
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe('plan_required');
      expect(m.updateSpace).not.toHaveBeenCalled();
    });

    it('lets a host without a paid plan open a show back up to everyone', async () => {
      m.canUsePaidFeatures.mockResolvedValue(false);
      m.updateSpace.mockResolvedValueOnce(space({ audience: 'public' }));
      const { PATCH } = await import('@/app/api/spaces/[id]/route');
      const res = await PATCH(patch({ audience: 'public' }), ctx);
      m.canUsePaidFeatures.mockResolvedValue(true);
      expect(res.status).toBe(200);
      expect(m.updateSpace).toHaveBeenCalledWith('sp1', expect.objectContaining({ audience: 'public' }));
    });

    it('saves the invite allowlist alongside the audience change', async () => {
      m.updateSpace.mockResolvedValueOnce(space({ audience: 'invited' }));
      const { PATCH } = await import('@/app/api/spaces/[id]/route');
      const res = await PATCH(
        patch({ audience: 'invited', inviteDids: [{ did: 'did:plc:friend', handle: 'friend.bsky.social' }] }),
        ctx
      );
      expect(res.status).toBe(200);
      expect(m.updateSpace).toHaveBeenCalledWith('sp1', expect.objectContaining({ audience: 'invited' }));
      expect(m.setShowInvites).toHaveBeenCalledWith('sp1', [
        { did: 'did:plc:friend', handle: 'friend.bsky.social' },
      ]);
    });

    it('normalizes a multi-select combo into canonical order, and keeps editing its invite list (issue #675)', async () => {
      m.resolveSpaceForUser.mockResolvedValueOnce({
        space: space({ audience: 'followers,invited' }),
        isHost: true,
      });
      m.updateSpace.mockResolvedValueOnce(space({ audience: 'followers,invited' }));
      const { PATCH } = await import('@/app/api/spaces/[id]/route');
      const res = await PATCH(
        patch({
          // Sent out of canonical order; the server re-sorts it.
          audience: 'invited,followers',
          inviteDids: [{ did: 'did:plc:friend', handle: 'friend.bsky.social' }],
        }),
        ctx
      );
      expect(res.status).toBe(200);
      expect(m.updateSpace).toHaveBeenCalledWith(
        'sp1',
        expect.objectContaining({ audience: 'followers,invited' })
      );
      expect(m.setShowInvites).toHaveBeenCalledWith('sp1', [
        { did: 'did:plc:friend', handle: 'friend.bsky.social' },
      ]);
    });

    it('refuses a host without a paid plan to edit the invite list of an invited show', async () => {
      m.resolveSpaceForUser.mockResolvedValueOnce({
        space: space({ audience: 'invited' }),
        isHost: true,
      });
      m.canUsePaidFeatures.mockResolvedValue(false);
      try {
        const { PATCH } = await import('@/app/api/spaces/[id]/route');
        const res = await PATCH(
          patch({ inviteDids: [{ did: 'did:plc:friend', handle: 'friend.bsky.social' }] }),
          ctx
        );
        expect(res.status).toBe(403);
        expect(((await res.json()) as { error: string }).error).toBe('plan_required');
        expect(m.setShowInvites).not.toHaveBeenCalled();
      } finally {
        m.canUsePaidFeatures.mockResolvedValue(true);
      }
    });

    it('evicts a participant already in the room who fails the new audience gate', async () => {
      m.updateSpace.mockResolvedValueOnce(space({ audience: 'invited' }));
      m.listParticipants.mockResolvedValueOnce([
        { identity: 'did:plc:host' },
        { identity: 'did:plc:allowed' },
        { identity: 'did:plc:not-invited' },
        { identity: 'anon:abc123' },
      ]);
      m.canJoinRestrictedSpace.mockImplementation(
        async (_space: unknown, identity: string) => identity === 'did:plc:allowed'
      );
      const { PATCH } = await import('@/app/api/spaces/[id]/route');
      const res = await PATCH(patch({ audience: 'invited' }), ctx);
      expect(res.status).toBe(200);
      expect(m.kickFromSpace).toHaveBeenCalledWith({
        spaceId: 'sp1',
        hostDid: 'did:plc:host',
        targetIdentity: 'did:plc:not-invited',
      });
      expect(m.kickFromSpace).toHaveBeenCalledWith({
        spaceId: 'sp1',
        hostDid: 'did:plc:host',
        targetIdentity: 'anon:abc123',
      });
      expect(m.kickFromSpace).not.toHaveBeenCalledWith(
        expect.objectContaining({ targetIdentity: 'did:plc:host' })
      );
      expect(m.kickFromSpace).not.toHaveBeenCalledWith(
        expect.objectContaining({ targetIdentity: 'did:plc:allowed' })
      );
    });

    it('does not touch the room when only a non-audience field changes', async () => {
      m.updateSpace.mockResolvedValueOnce(space({ audience: 'invited', title: 'Renamed' }));
      const { PATCH } = await import('@/app/api/spaces/[id]/route');
      const res = await PATCH(patch({ title: 'Renamed' }), ctx);
      expect(res.status).toBe(200);
      expect(m.listParticipants).not.toHaveBeenCalled();
      expect(m.kickFromSpace).not.toHaveBeenCalled();
    });

    it('cancels a stale calendar event when a show is made restricted after its scheduled time passed', async () => {
      m.updateSpace.mockResolvedValueOnce(
        space({
          audience: 'invited',
          status: 'active',
          scheduledAt: new Date('2026-01-01T00:00:00.000Z'),
          calendarEventUri: 'at://did:plc:host/community.lexicon.calendar.event/sp1',
        })
      );
      m.setCalendarEvent.mockResolvedValueOnce(space({ audience: 'invited', calendarEventUri: null }));
      const { PATCH } = await import('@/app/api/spaces/[id]/route');
      const res = await PATCH(patch({ audience: 'invited' }), ctx);
      expect(res.status).toBe(200);
      expect(m.updateCalendarEventStatus).toHaveBeenCalledWith(
        expect.objectContaining({ rkey: 'sp1', status: 'community.lexicon.calendar.event#cancelled' })
      );
      expect(m.setCalendarEvent).toHaveBeenCalledWith('sp1', null);
    });
  });
});
