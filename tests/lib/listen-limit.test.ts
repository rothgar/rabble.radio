// tests/lib/listen-limit.test.ts — the weekly listen limit (issue #480)

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockLimitsFor,
  mockGetListenWindowUsage,
  mockSpaceFindMany,
  mockGetRoomListenerIdentities,
  mockRemoveParticipant,
  mockIsSpeaker,
  mockError,
} = vi.hoisted(() => ({
  mockLimitsFor: vi.fn(),
  mockGetListenWindowUsage: vi.fn(),
  mockSpaceFindMany: vi.fn(async (): Promise<{ id: string; hostId: string }[]> => []),
  mockGetRoomListenerIdentities: vi.fn(async (): Promise<string[] | null> => []),
  mockRemoveParticipant: vi.fn(async () => true),
  mockIsSpeaker: vi.fn(async () => false),
  mockError: vi.fn(),
}));

vi.mock('@/lib/plans', () => ({ limitsFor: mockLimitsFor }));
vi.mock('@/lib/metrics', () => ({ getListenWindowUsage: mockGetListenWindowUsage }));
vi.mock('@/lib/db', () => ({ prisma: { space: { findMany: mockSpaceFindMany } } }));
vi.mock('@/lib/livekit', () => ({
  getRoomListenerIdentities: mockGetRoomListenerIdentities,
  removeParticipant: mockRemoveParticipant,
  roomNameForSpace: (id: string) => `space-${id}`,
}));
vi.mock('@/lib/stage', () => ({ isSpeaker: mockIsSpeaker }));
vi.mock('@/lib/logger', () => ({ logger: { error: mockError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import {
  BACKSTOP_GRACE_SECONDS,
  WINDOW_MS,
  listenLimitStatusFor,
  removeListenLimitedListeners,
} from '@/lib/listen-limit';

const NOW = new Date('2026-12-04T12:00:00Z');

beforeEach(() => {
  vi.clearAllMocks();
  mockSpaceFindMany.mockResolvedValue([]);
  mockGetRoomListenerIdentities.mockResolvedValue([]);
  mockRemoveParticipant.mockResolvedValue(true);
  mockIsSpeaker.mockResolvedValue(false);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('listenLimitStatusFor', () => {
  it('is unlimited for a plan with no weekly cap', async () => {
    mockLimitsFor.mockResolvedValueOnce({ maxListenSecondsPerWeek: null });
    const out = await listenLimitStatusFor('did:plc:pro', NOW);
    expect(out).toEqual({
      limitSeconds: null,
      secondsUsed: 0,
      secondsLeft: null,
      overLimit: false,
      overBySeconds: 0,
      resetsAt: null,
    });
    expect(mockGetListenWindowUsage).not.toHaveBeenCalled();
  });

  it('queries the rolling 7-day window from `now`', async () => {
    mockLimitsFor.mockResolvedValueOnce({ maxListenSecondsPerWeek: 4 * 3600 });
    mockGetListenWindowUsage.mockResolvedValueOnce({ secondsUsed: 0, oldestJoinedAt: null });
    await listenLimitStatusFor('did:plc:free', NOW);
    expect(mockGetListenWindowUsage).toHaveBeenCalledWith(
      'did:plc:free',
      new Date(NOW.getTime() - WINDOW_MS),
      NOW
    );
  });

  it('is under the limit with seconds left, and reports when its oldest usage ages out', async () => {
    const oldest = new Date('2026-12-01T00:00:00Z');
    mockLimitsFor.mockResolvedValueOnce({ maxListenSecondsPerWeek: 4 * 3600 });
    mockGetListenWindowUsage.mockResolvedValueOnce({ secondsUsed: 3600, oldestJoinedAt: oldest });
    const out = await listenLimitStatusFor('did:plc:free', NOW);
    expect(out.overLimit).toBe(false);
    expect(out.secondsLeft).toBe(4 * 3600 - 3600);
    expect(out.overBySeconds).toBe(0);
    expect(out.resetsAt).toEqual(new Date(oldest.getTime() + WINDOW_MS));
  });

  it('is exactly at the limit when usage equals it', async () => {
    mockLimitsFor.mockResolvedValueOnce({ maxListenSecondsPerWeek: 4 * 3600 });
    mockGetListenWindowUsage.mockResolvedValueOnce({ secondsUsed: 4 * 3600, oldestJoinedAt: NOW });
    const out = await listenLimitStatusFor('did:plc:free', NOW);
    expect(out.overLimit).toBe(true);
    expect(out.secondsLeft).toBe(0);
    expect(out.overBySeconds).toBe(0);
  });

  it('reports how far over, and when the oldest usage ages out', async () => {
    mockLimitsFor.mockResolvedValueOnce({ maxListenSecondsPerWeek: 4 * 3600 });
    const oldest = new Date('2026-12-01T00:00:00Z');
    mockGetListenWindowUsage.mockResolvedValueOnce({ secondsUsed: 4 * 3600 + 900, oldestJoinedAt: oldest });
    const out = await listenLimitStatusFor('did:plc:free', NOW);
    expect(out.overLimit).toBe(true);
    expect(out.overBySeconds).toBe(900);
    expect(out.secondsLeft).toBe(0);
    expect(out.resetsAt).toEqual(new Date(oldest.getTime() + WINDOW_MS));
  });
});

describe('removeListenLimitedListeners', () => {
  it('removes a listener more than the grace period past their limit', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([{ id: 'sp1', hostId: 'did:plc:host-other' }]);
    mockGetRoomListenerIdentities.mockResolvedValueOnce(['did:plc:over']);
    mockLimitsFor.mockResolvedValueOnce({ maxListenSecondsPerWeek: 4 * 3600 });
    mockGetListenWindowUsage.mockResolvedValueOnce({
      secondsUsed: 4 * 3600 + BACKSTOP_GRACE_SECONDS + 1,
      oldestJoinedAt: NOW,
    });
    const removed = await removeListenLimitedListeners(NOW);
    expect(removed).toBe(1);
    expect(mockRemoveParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:over');
  });

  it('leaves a listener within the grace period alone', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([{ id: 'sp1', hostId: 'did:plc:host-other' }]);
    mockGetRoomListenerIdentities.mockResolvedValueOnce(['did:plc:borderline']);
    mockLimitsFor.mockResolvedValueOnce({ maxListenSecondsPerWeek: 4 * 3600 });
    mockGetListenWindowUsage.mockResolvedValueOnce({
      secondsUsed: 4 * 3600 + BACKSTOP_GRACE_SECONDS - 1,
      oldestJoinedAt: NOW,
    });
    const removed = await removeListenLimitedListeners(NOW);
    expect(removed).toBe(0);
    expect(mockRemoveParticipant).not.toHaveBeenCalled();
  });

  it('removes an anonymous listener still in the room once their five-minute budget is used up (issue #865)', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([{ id: 'sp1', hostId: 'did:plc:host-other' }]);
    mockGetRoomListenerIdentities.mockResolvedValueOnce(['anon:spent']);
    mockGetListenWindowUsage.mockResolvedValueOnce({ secondsUsed: 5 * 60, oldestJoinedAt: NOW });
    const removed = await removeListenLimitedListeners(NOW);
    expect(removed).toBe(1);
    expect(mockRemoveParticipant).toHaveBeenCalledWith('space-sp1', 'anon:spent');
    // The budget spans the identity's whole life, not a weekly window.
    expect(mockGetListenWindowUsage).toHaveBeenCalledWith('anon:spent', new Date(0), NOW);
  });

  it('leaves an anonymous listener alone while their five-minute budget holds (issue #865)', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([{ id: 'sp1', hostId: 'did:plc:host-other' }]);
    mockGetRoomListenerIdentities.mockResolvedValueOnce(['anon:fresh']);
    mockGetListenWindowUsage.mockResolvedValueOnce({ secondsUsed: 4 * 60, oldestJoinedAt: NOW });
    const removed = await removeListenLimitedListeners(NOW);
    expect(removed).toBe(0);
    expect(mockRemoveParticipant).not.toHaveBeenCalled();
  });

  it('never removes an unlimited-plan listener', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([{ id: 'sp1', hostId: 'did:plc:host-other' }]);
    mockGetRoomListenerIdentities.mockResolvedValueOnce(['did:plc:pro']);
    mockLimitsFor.mockResolvedValueOnce({ maxListenSecondsPerWeek: null });
    const removed = await removeListenLimitedListeners(NOW);
    expect(removed).toBe(0);
    expect(mockRemoveParticipant).not.toHaveBeenCalled();
  });

  it('skips a room LiveKit could not be read for, rather than guessing', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([{ id: 'sp1', hostId: 'did:plc:host-other' }]);
    mockGetRoomListenerIdentities.mockResolvedValueOnce(null);
    const removed = await removeListenLimitedListeners(NOW);
    expect(removed).toBe(0);
    expect(mockLimitsFor).not.toHaveBeenCalled();
  });

  it('never checks limits when a room has no listener identities', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([{ id: 'sp1', hostId: 'did:plc:host-other' }]);
    mockGetRoomListenerIdentities.mockResolvedValueOnce([]);
    const removed = await removeListenLimitedListeners(NOW);
    expect(removed).toBe(0);
    expect(mockLimitsFor).not.toHaveBeenCalled();
  });

  it('does not remove a stage speaker who is over the limit, even when muted by the host', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([{ id: 'sp1', hostId: 'did:plc:host-other' }]);
    // A muted speaker still shows up as a no-publish participant, so
    // getRoomListenerIdentities reports them.
    mockGetRoomListenerIdentities.mockResolvedValueOnce(['did:plc:muted-speaker']);
    mockLimitsFor.mockResolvedValueOnce({ maxListenSecondsPerWeek: 4 * 3600 });
    mockGetListenWindowUsage.mockResolvedValueOnce({
      secondsUsed: 4 * 3600 + BACKSTOP_GRACE_SECONDS + 1,
      oldestJoinedAt: NOW,
    });
    mockIsSpeaker.mockResolvedValueOnce(true);
    const removed = await removeListenLimitedListeners(NOW);
    expect(removed).toBe(0);
    expect(mockRemoveParticipant).not.toHaveBeenCalled();
  });

  it('does not remove a self-muted host from their own show, even over the limit', async () => {
    // A self-muted host has canPublish false, so the room reports them as a
    // listener; unlike a muted stage speaker, they hold no StageSpeaker row.
    mockSpaceFindMany.mockResolvedValueOnce([{ id: 'sp1', hostId: 'did:plc:host' }]);
    mockGetRoomListenerIdentities.mockResolvedValueOnce(['did:plc:host']);
    mockIsSpeaker.mockResolvedValueOnce(false);
    mockLimitsFor.mockResolvedValueOnce({ maxListenSecondsPerWeek: 4 * 3600 });
    mockGetListenWindowUsage.mockResolvedValueOnce({
      secondsUsed: 4 * 3600 + BACKSTOP_GRACE_SECONDS + 1,
      oldestJoinedAt: NOW,
    });
    const removed = await removeListenLimitedListeners(NOW);
    expect(removed).toBe(0);
    expect(mockRemoveParticipant).not.toHaveBeenCalled();
  });

  it('does not let one failing room stop the sweep over the rest', async () => {
    mockSpaceFindMany.mockResolvedValueOnce([{ id: 'sp1', hostId: 'did:plc:host-other' }, { id: 'sp2', hostId: 'did:plc:host-other' }]);
    mockGetRoomListenerIdentities
      .mockRejectedValueOnce(new Error('livekit down'))
      .mockResolvedValueOnce(['did:plc:over']);
    mockLimitsFor.mockResolvedValueOnce({ maxListenSecondsPerWeek: 4 * 3600 });
    mockGetListenWindowUsage.mockResolvedValueOnce({
      secondsUsed: 4 * 3600 + BACKSTOP_GRACE_SECONDS + 1,
      oldestJoinedAt: NOW,
    });
    const removed = await removeListenLimitedListeners(NOW);
    expect(removed).toBe(1);
  });
});
