// tests/api/livekit-webhook.test.ts
//
// POST /api/livekit/webhook turns LiveKit participant events into presence
// records. The SDK's WebhookReceiver is mocked so signature handling is
// exercised without real keys.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import type { ListenLimitStatus } from '@/lib/listen-limit';

const {
  mockReceive,
  mockGetSpaceById,
  mockExpireSpace,
  mockRecordJoin,
  mockRecordLeave,
  mockGetOpenSession,
  mockGetRoomParticipantSummary,
  mockGetRoomSpeakerIdentities,
  mockEndLiveShow,
  mockRunInBackground,
  mockSpaceDelete,
  mockStageSpeakerDeleteMany,
  mockRemoveParticipant,
  mockMuteParticipant,
  mockIsBlocked,
  mockIsSpeaker,
  mockIsSpeakerMuted,
  mockSpeakerSeatMuted,
  mockMayHostAiring,
  mockIsAcceptedCoHost,
  mockCoHostStageOverCap,
  mockListenLimitStatus,
  mockCompleteRecording,
  mockFailRecording,
  mockEnqueuePdsCopy,
  mockEnqueueTranscription,
  mockRecordingFindUnique,
} = vi.hoisted(() => ({
  mockReceive: vi.fn(),
  mockGetSpaceById: vi.fn(),
  mockExpireSpace: vi.fn(async () => undefined),
  mockRecordJoin: vi.fn(async () => undefined),
  mockRecordLeave: vi.fn(async () => undefined),
  mockGetOpenSession: vi.fn(),
  mockGetRoomParticipantSummary: vi.fn(),
  mockGetRoomSpeakerIdentities: vi.fn(async () => [] as string[]),
  mockEndLiveShow: vi.fn(async () => undefined),
  mockRunInBackground: vi.fn((task: Promise<unknown>) => {
    task.catch(() => undefined);
  }),
  mockSpaceDelete: vi.fn(async () => undefined),
  mockStageSpeakerDeleteMany: vi.fn(async () => ({ count: 1 })),
  mockRemoveParticipant: vi.fn(async () => true),
  mockMuteParticipant: vi.fn<
    (roomName: string, identity: string, muted: boolean, canSubscribe?: boolean) => Promise<boolean>
  >(async () => true),
  mockIsBlocked: vi.fn(async () => false),
  mockIsSpeaker: vi.fn(async () => false),
  mockIsSpeakerMuted: vi.fn(async () => false),
  // null = no seat row; true/false = present, muted or not
  mockSpeakerSeatMuted: vi.fn(async (): Promise<boolean | null> => null),
  mockMayHostAiring: vi.fn(async () => ({ allowed: false })),
  mockIsAcceptedCoHost: vi.fn(async () => false),
  mockCoHostStageOverCap: vi.fn(async () => false),
  mockListenLimitStatus: vi.fn(
    async (): Promise<ListenLimitStatus> => ({
      limitSeconds: null,
      secondsUsed: 0,
      secondsLeft: null,
      overLimit: false,
      overBySeconds: 0,
      resetsAt: null,
      plan: 'free',
    })
  ),
  mockCompleteRecording: vi.fn(async (): Promise<Record<string, unknown> | null> => null),
  mockFailRecording: vi.fn(async (): Promise<Record<string, unknown> | null> => null),
  mockEnqueuePdsCopy: vi.fn(async () => undefined),
  mockEnqueueTranscription: vi.fn(async () => undefined),
  mockRecordingFindUnique: vi.fn(async (): Promise<Record<string, unknown> | null> => null),
}));

vi.mock('livekit-server-sdk', () => ({
  WebhookReceiver: class {
    receive = mockReceive;
  },
}));

vi.mock('@/lib/livekit', () => ({
  getLiveKitConfig: () => ({ url: 'ws://livekit:7880', apiKey: 'devkey', apiSecret: 'secret' }),
  LiveKitConfigError: class LiveKitConfigError extends Error {},
  spaceIdFromRoomName: (room: string) => (room.startsWith('space-') ? room.slice(6) : null),
  roomNameForSpace: (spaceId: string) => `space-${spaceId}`,
  getRoomParticipantSummary: mockGetRoomParticipantSummary,
  getRoomSpeakerIdentities: mockGetRoomSpeakerIdentities,
  removeParticipant: mockRemoveParticipant,
  muteParticipant: mockMuteParticipant,
}));

vi.mock('@/lib/stage', () => ({
  isBlocked: mockIsBlocked,
  isSpeaker: mockIsSpeaker,
  isSpeakerMuted: mockIsSpeakerMuted,
  speakerSeatMuted: mockSpeakerSeatMuted,
  coHostStageOverCap: mockCoHostStageOverCap,
}));

vi.mock('@/lib/cohosts', () => ({
  mayHostAiring: mockMayHostAiring,
  isAcceptedCoHost: mockIsAcceptedCoHost,
}));

vi.mock('@/lib/listen-limit', () => ({
  listenLimitStatusFor: mockListenLimitStatus,
}));

vi.mock('@/lib/spaces', () => ({
  getSpaceById: mockGetSpaceById,
  expireSpace: mockExpireSpace,
  SPACE_STATUS: {
    SCHEDULED: 'scheduled',
    ACTIVE: 'active',
    LIVE: 'live',
    ENDED: 'ended',
    EXPIRED: 'expired',
  },
}));
vi.mock('@/lib/metrics', () => ({
  recordJoin: mockRecordJoin,
  recordLeave: mockRecordLeave,
  getOpenSession: mockGetOpenSession,
}));
vi.mock('@/lib/live', () => ({ endLiveShow: mockEndLiveShow }));
vi.mock('@/lib/db', () => ({
  prisma: {
    space: { delete: mockSpaceDelete },
    stageSpeaker: { deleteMany: mockStageSpeakerDeleteMany },
    recording: { findUnique: mockRecordingFindUnique },
  },
}));
vi.mock('@/lib/background', () => ({ runInBackground: mockRunInBackground }));
vi.mock('@/lib/recording', () => ({
  completeRecording: mockCompleteRecording,
  failRecording: mockFailRecording,
}));
vi.mock('@/lib/recording-pds', () => ({
  enqueuePdsCopyIfEligible: mockEnqueuePdsCopy,
  syncSharedRecordAudioUrl: vi.fn(async () => undefined),
}));
vi.mock('@/lib/transcription', () => ({
  enqueueTranscriptionIfEligible: mockEnqueueTranscription,
}));

// A show that has already aired once (lastLiveAt/sessionCount set): the
// default for most tests here, which exercise the live-show path. Tests for
// the never-aired path (issue #429) override both to null/0.
const space = {
  id: 'sp1',
  hostId: 'did:plc:host',
  isLive: true,
  lastLiveAt: new Date('2026-01-01T00:00:00.000Z'),
  sessionCount: 1,
  status: 'active',
};
const openSession = { id: 'session-1' };

function post(body: unknown, authorization = 'signed'): NextRequest {
  return new NextRequest('http://localhost/api/livekit/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/webhook+json', authorization },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  // clearAllMocks does not clear the mockResolvedValueOnce queue, so a
  // once-value a test leaves unconsumed would bleed into the next test. Reset
  // the seat-roster mocks to a known base so every test starts clean.
  mockIsSpeaker.mockReset().mockImplementation(async () => false);
  mockIsSpeakerMuted.mockReset().mockImplementation(async () => false);
  mockSpeakerSeatMuted.mockReset().mockImplementation(async () => null);
  mockGetSpaceById.mockResolvedValue(space);
  mockGetRoomParticipantSummary.mockResolvedValue(null);
  mockGetOpenSession.mockResolvedValue(openSession);
});

describe('POST /api/livekit/webhook', () => {
  it('rejects events that fail signature verification', async () => {
    mockReceive.mockRejectedValueOnce(new Error('invalid token'));
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({ event: 'participant_joined' }, 'bad'));
    expect(res.status).toBe(401);
    expect(mockRecordJoin).not.toHaveBeenCalled();
  });

  it('passes the raw body and Authorization header to the receiver', async () => {
    mockReceive.mockResolvedValueOnce({ event: 'room_started', room: { name: 'space-sp1' } });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({ event: 'room_started' }, 'Bearer abc'));
    expect(res.status).toBe(200);
    expect(mockReceive).toHaveBeenCalledWith(JSON.stringify({ event: 'room_started' }), 'Bearer abc');
    expect(await res.json()).toEqual({ ok: true, ignored: 'room_started' });
  });

  it('records a host join with the host role', async () => {
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:host', permission: { canPublish: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    expect(mockRecordJoin).toHaveBeenCalledWith({ spaceId: 'sp1', identity: 'did:plc:host', role: 'host' });
  });

  it('derives speaker vs listener from publish permission', async () => {
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:guest', permission: { canPublish: true, canSubscribe: true } },
    });
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'anon:1', permission: { canPublish: false, canSubscribe: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    await POST(post({}));
    await POST(post({}));
    expect(mockRecordJoin).toHaveBeenNthCalledWith(1, { spaceId: 'sp1', identity: 'did:plc:guest', role: 'speaker' });
    expect(mockRecordJoin).toHaveBeenNthCalledWith(2, { spaceId: 'sp1', identity: 'anon:1', role: 'listener' });
  });

  it('restores a co-host mic on reconnect (issue #764)', async () => {
    // A co-host's token carries no canPublish of its own (issue #764), so
    // their mic comes from this live grant. A co-host holds no StageSpeaker
    // seat, so the seat-based restore can't find them — the webhook must grant
    // the mic itself when they may host this airing.
    mockMayHostAiring.mockResolvedValueOnce({ allowed: true });
    mockIsAcceptedCoHost.mockResolvedValueOnce(true);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:cohost', permission: { canPublish: false, canSubscribe: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    // The mic is granted (unmuted), keeping the full subscribe grant.
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:cohost', false, true);
    // And a co-host is recorded as a host for the join.
    expect(mockRecordJoin).toHaveBeenCalledWith({
      spaceId: 'sp1',
      identity: 'did:plc:cohost',
      role: 'host',
    });
  });

  it('grants no mic to a co-host out of their weekly allowance (issue #764)', async () => {
    // A co-host out of their weekly allowance must not be handed a mic, even
    // on reconnect: mayHostAiring refuses them, so no grant is issued. The
    // co-host gate passes (they are an accepted co-host) so the refusal is
    // genuinely mayHostAiring's, not the co-host gate's.
    mockIsAcceptedCoHost.mockResolvedValueOnce(true);
    mockMayHostAiring.mockResolvedValueOnce({ allowed: false });
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:cohost', permission: { canPublish: false, canSubscribe: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    // No grant is issued, and they are recorded as a plain listener.
    expect(mockMuteParticipant).not.toHaveBeenCalled();
    expect(mockRecordJoin).toHaveBeenCalledWith({
      spaceId: 'sp1',
      identity: 'did:plc:cohost',
      role: 'listener',
    });
  });

  it('grants no mic to a co-host once the stage is over its plan cap (issue #764)', async () => {
    // An accepted co-host whose stage is already over the host's plan cap
    // gets no mic: the cap check (shared with muteSpeaker) short-circuits the
    // grant before mayHostAiring is even consulted.
    mockIsAcceptedCoHost.mockResolvedValueOnce(true);
    mockCoHostStageOverCap.mockResolvedValueOnce(true);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:cohost', permission: { canPublish: false, canSubscribe: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    // No grant is issued, and the co-host is recorded as a plain listener.
    expect(mockMuteParticipant).not.toHaveBeenCalled();
    expect(mockRecordJoin).toHaveBeenCalledWith({
      spaceId: 'sp1',
      identity: 'did:plc:cohost',
      role: 'listener',
    });
  });

  it('removes a blocked listener who reconnects on a kept token (issue #540)', async () => {
    // A blocked listener's token stays valid for an hour, so they can
    // reconnect straight to LiveKit without ever re-hitting the join
    // route's own isBlocked check. The webhook must evict them on
    // participant_joined instead of waiting for them to leave on their own.
    mockIsBlocked.mockResolvedValueOnce(true);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:blocked', permission: { canPublish: false } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    expect(mockRemoveParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:blocked');
    expect(mockRecordJoin).not.toHaveBeenCalled();
  });

  it('answers non-2xx when evicting a blocked reconnect fails, so LiveKit retries', async () => {
    mockIsBlocked.mockResolvedValueOnce(true);
    mockRemoveParticipant.mockResolvedValueOnce(false);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:blocked', permission: { canPublish: false } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(mockRecordJoin).not.toHaveBeenCalled();
  });

  it('evicts an over-limit listener who reconnects on a kept token (issue #583)', async () => {
    // The SFU mints a fresh refresh token for every connection, so a capped
    // listener who ignored the in-room countdown can reconnect straight to
    // LiveKit without ever re-hitting the join route's limit check. The
    // webhook must evict them on arrival, the way it evicts a blocked one.
    mockListenLimitStatus.mockResolvedValueOnce({
      limitSeconds: 14400,
      secondsUsed: 14401,
      secondsLeft: 0,
      overLimit: true,
      overBySeconds: 1,
      resetsAt: null,
      plan: 'free',
    });
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'anon:1', permission: { canPublish: false, canSubscribe: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    expect(mockRemoveParticipant).toHaveBeenCalledWith('space-sp1', 'anon:1');
    expect(mockRecordJoin).not.toHaveBeenCalled();
  });

  it('answers non-2xx when evicting an over-limit reconnect fails, so LiveKit retries', async () => {
    mockListenLimitStatus.mockResolvedValueOnce({
      limitSeconds: 14400,
      secondsUsed: 14401,
      secondsLeft: 0,
      overLimit: true,
      overBySeconds: 1,
      resetsAt: null,
      plan: 'free',
    });
    mockRemoveParticipant.mockResolvedValueOnce(false);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'anon:1', permission: { canPublish: false, canSubscribe: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(mockRecordJoin).not.toHaveBeenCalled();
  });

  it('never checks the listen limit for a seated speaker or the host', async () => {
    mockIsSpeaker.mockResolvedValueOnce(true);
    // The guard's re-read and the post-grant re-check both find the seat.
    mockSpeakerSeatMuted.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:speaker', permission: { canPublish: false, canSubscribe: true } },
    });
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:host', permission: { canPublish: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    await POST(post({}));
    await POST(post({}));
    expect(mockListenLimitStatus).not.toHaveBeenCalled();
    expect(mockRemoveParticipant).not.toHaveBeenCalled();
    expect(mockRecordJoin).toHaveBeenCalledWith({ spaceId: 'sp1', identity: 'did:plc:speaker', role: 'speaker' });
    expect(mockRecordJoin).toHaveBeenCalledWith({ spaceId: 'sp1', identity: 'did:plc:host', role: 'host' });
  });

  it('never checks or evicts the host', async () => {
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:host', permission: { canPublish: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    expect(mockIsBlocked).not.toHaveBeenCalled();
    expect(mockRemoveParticipant).not.toHaveBeenCalled();
    expect(mockRecordJoin).toHaveBeenCalledWith({ spaceId: 'sp1', identity: 'did:plc:host', role: 'host' });
  });

  it("restores a seated speaker's mic on reconnect, since their token no longer carries canPublish (issue #540)", async () => {
    // acceptStageInvite and the join route's seated-speaker branch mint an
    // audience-shaped token now, so a reload shows up here with
    // canPublish: false even though the roster still has them seated.
    mockIsSpeaker.mockResolvedValueOnce(true);
    // The guard's re-read and the post-grant re-check both find the seat.
    mockSpeakerSeatMuted
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:seated', permission: { canPublish: false } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:seated', false, true);
    expect(mockRecordJoin).toHaveBeenCalledWith({ spaceId: 'sp1', identity: 'did:plc:seated', role: 'speaker' });
  });

  it('keeps a host-muted speaker muted on reconnect instead of restoring the mic (issue #554)', async () => {
    // Same reconnect as the #540 restore above (a seated speaker's token
    // carries no canPublish of its own), except the host muted this seat,
    // so the mute must survive it.
    mockIsSpeaker.mockResolvedValueOnce(true);
    mockIsSpeakerMuted.mockResolvedValueOnce(true);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:muted-seated', permission: { canPublish: false } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    expect(mockMuteParticipant).not.toHaveBeenCalled();
    expect(mockRecordJoin).toHaveBeenCalledWith({ spaceId: 'sp1', identity: 'did:plc:muted-seated', role: 'speaker' });
  });

  it('still revokes a host-muted seat whose kept token carries canPublish:true', async () => {
    // Seated and muted when the handler reads the roster; the guard's
    // re-read finds the same, so the revoke stands.
    mockIsSpeaker.mockResolvedValueOnce(true);
    mockIsSpeakerMuted.mockResolvedValueOnce(true);
    mockSpeakerSeatMuted
      .mockResolvedValueOnce(true) // guard's re-read: present, muted
      .mockResolvedValueOnce(true); // post-revoke re-check: still present, so the revoke stands
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:muted-seated', permission: { canPublish: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:muted-seated', true, true);
  });

  it('does not revoke a mic the host just unmuted when the mute read is superseded', async () => {
    // A participant_joined webhook queued while the seat was muted reads
    // muted:true; the host's unmute (D1 write + LiveKit grant) lands before
    // the webhook acts, so the guard's single re-read finds the seat present
    // and unmuted, and the restored mic must survive.
    mockIsSpeaker.mockResolvedValueOnce(true); // seated
    mockIsSpeakerMuted.mockResolvedValueOnce(true); // top-of-handler read: muted
    mockSpeakerSeatMuted.mockResolvedValueOnce(false); // guard's re-read: present, unmuted
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:unmuted', permission: { canPublish: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    // The restored mic must survive: no revoke may follow a fresh read that
    // finds the seat unmuted.
    expect(mockMuteParticipant).not.toHaveBeenCalledWith(
      'space-sp1',
      'did:plc:unmuted',
      true,
      expect.anything(),
    );
  });

  it('revokes a seat that is deleted while the guard runs (issue #890)', async () => {
    // Seated and muted when the handler reads the roster, so the webhook is
    // about to keep the mute. But the seat is deleted before the guard's
    // re-read, so the single speakerSeatMuted read finds no row — it must not
    // read the missing row as "present, then not muted" (a phantom unmute)
    // and let the revoke be superseded.
    mockIsSpeaker
      .mockResolvedValueOnce(true) // top-of-handler read: seated
      .mockResolvedValueOnce(true); // (old two-read path) guard read: still "present"
    mockIsSpeakerMuted
      .mockResolvedValueOnce(true) // top-of-handler read: muted
      .mockResolvedValueOnce(false); // (old two-read path) guard read: row gone reads not-muted
    mockSpeakerSeatMuted.mockResolvedValueOnce(null); // single read: row gone
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:deleted', permission: { canPublish: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    // A deleted seat must not read as an unmute: the revoke stands.
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:deleted', true, true);
  });

  it('demotes a seat deleted mid-handler to the audience subscribe rule', async () => {
    // Off air, so the audience rule (false) differs from the full subscribe
    // grant (true) and a stale-read over-grant is observable.
    mockGetSpaceById.mockResolvedValueOnce({ ...space, isLive: false });
    // Seated and muted when the handler reads the roster at the top; the
    // host deletes the seat before the guard's re-read, so the fresh single
    // read finds no row.
    mockIsSpeaker.mockResolvedValueOnce(true);
    mockIsSpeakerMuted.mockResolvedValueOnce(true);
    mockSpeakerSeatMuted.mockResolvedValueOnce(null); // row gone at the re-read
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: {
        identity: 'did:plc:deleted-mid',
        permission: { canPublish: true, canSubscribe: true },
      },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    // The revoke must not stand on the stale top-of-handler seat read: a seat
    // that is gone at the re-read demotes to the audience rule, not the full
    // subscribe grant.
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:deleted-mid', true, false);
  });

  it('demotes a seat deleted after the top-of-handler read in the muted-seat roster branch (issue #902)', async () => {
    // Off air, so the audience rule (false) differs from the full subscribe
    // grant (true) and a stale-read over-grant is observable.
    mockGetSpaceById.mockResolvedValueOnce({ ...space, isLive: false });
    // Seated and muted when the handler reads the roster at the top, so the
    // handler takes the muted-seat roster branch; the seat is then deleted
    // before the branch acts, so a fresh read finds no row.
    mockIsSpeaker.mockResolvedValueOnce(true);
    mockIsSpeakerMuted.mockResolvedValueOnce(true);
    mockSpeakerSeatMuted.mockResolvedValueOnce(null); // seat gone by the time the branch acts
    mockGetRoomSpeakerIdentities.mockResolvedValueOnce(['did:plc:late-deleted']);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: {
        identity: 'did:plc:late-deleted',
        permission: { canPublish: false, canSubscribe: true },
      },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    // A seat gone by the time the branch acts must be demoted to the
    // audience rule, not kept on the full subscribe grant.
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:late-deleted', true, false);
  });

  it('demotes a roster-branch seat deleted after the revoke lands (issue #902)', async () => {
    // Off air, so the audience rule (false) differs from the full subscribe
    // grant (true). Seated and muted (so canPublishNow is false) with a
    // matching snapshot, so the handler takes the muted-seat roster branch;
    // the seat is present when that branch reads it but deleted before the
    // revoke lands, so the post-revoke re-check must demote it.
    mockGetSpaceById.mockResolvedValueOnce({ ...space, isLive: false });
    mockIsSpeaker.mockResolvedValueOnce(true);
    mockIsSpeakerMuted.mockResolvedValueOnce(true); // muted -> canPublishNow false
    mockSpeakerSeatMuted
      .mockResolvedValueOnce(true) // roster-branch read: present
      .mockResolvedValueOnce(null); // post-revoke re-check: gone
    mockGetRoomSpeakerIdentities.mockResolvedValueOnce(['did:plc:roster-race']);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: {
        identity: 'did:plc:roster-race',
        permission: { canPublish: false, canSubscribe: true },
      },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    // The roster revoke goes out with the full subscribe grant (the seat was
    // present at the read), then the post-revoke re-check demotes it to the
    // audience rule once it finds the seat gone.
    expect(mockMuteParticipant).toHaveBeenNthCalledWith(1, 'space-sp1', 'did:plc:roster-race', true, true);
    expect(mockMuteParticipant).toHaveBeenNthCalledWith(2, 'space-sp1', 'did:plc:roster-race', true, false);
  });

  it('re-checks after a revoke when the seat is deleted right after the guard re-read (issue #902)', async () => {
    // Off air, so the demotion target (audience rule) differs from the full
    // subscribe grant.
    mockGetSpaceById.mockResolvedValueOnce({ ...space, isLive: false });
    // Seated and muted at the top; the guard's re-read still finds the seat
    // present and muted; the seat is then deleted before the revoke lands.
    mockIsSpeaker.mockResolvedValueOnce(true);
    mockIsSpeakerMuted.mockResolvedValueOnce(true);
    mockSpeakerSeatMuted
      .mockResolvedValueOnce(true) // guard re-read: present, muted
      .mockResolvedValueOnce(null); // post-revoke re-check: gone
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:late-gone', permission: { canPublish: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    // The revoke stands, but a seat deleted after the guard's re-read must be
    // demoted by a post-revoke re-check, not left on the full subscribe grant.
    expect(mockMuteParticipant).toHaveBeenNthCalledWith(1, 'space-sp1', 'did:plc:late-gone', true, true);
    expect(mockMuteParticipant).toHaveBeenNthCalledWith(2, 'space-sp1', 'did:plc:late-gone', true, false);
  });

  it('sends no mic grant when the guard re-read finds no seat (issue #902)', async () => {
    // Seated and unmuted at the top of the handler, so the handler intends to
    // restore the mic; the guard's re-read finds the seat already gone.
    mockGetSpaceById.mockResolvedValueOnce({ ...space, isLive: false });
    mockIsSpeaker.mockResolvedValueOnce(true);
    mockIsSpeakerMuted.mockResolvedValueOnce(false);
    mockSpeakerSeatMuted
      .mockResolvedValueOnce(null) // guard re-read: seat gone
      .mockResolvedValueOnce(null); // post-grant re-check, if any
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:gone-restore', permission: { canPublish: false } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    // No mic grant may go out for a seat the guard's own re-read can't find.
    expect(mockMuteParticipant).not.toHaveBeenCalledWith(
      'space-sp1',
      'did:plc:gone-restore',
      false,
      expect.anything(),
    );
  });

  it('revokes a seat muted between the top read and the guard re-read, keeping the full subscribe grant (issue #902)', async () => {
    // Seated and unmuted when the handler reads the roster, so it intends to
    // keep the mic; the guard's re-read then finds the seat freshly muted. The
    // handler must revoke, and a still-seated speaker keeps the full subscribe
    // grant rather than dropping to the audience rule.
    mockGetSpaceById.mockResolvedValueOnce({ ...space, isLive: false });
    mockIsSpeaker.mockResolvedValueOnce(true);
    mockIsSpeakerMuted.mockResolvedValueOnce(false); // unmuted at the top read
    mockSpeakerSeatMuted
      .mockResolvedValueOnce(true) // guard re-read: present, now muted
      .mockResolvedValueOnce(true); // post-revoke re-check: still present
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:muted-mid', permission: { canPublish: false } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    // Revoked, but a still-seated speaker keeps the full subscribe grant.
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:muted-mid', true, true);
    // The post-revoke re-check found the seat still present, so no demotion to
    // the audience rule (which would be a mute with canSubscribe:false, since
    // the space is off air here).
    expect(mockMuteParticipant).not.toHaveBeenCalledWith(
      'space-sp1',
      'did:plc:muted-mid',
      true,
      false,
    );
  });

  it('demotes a seat deleted after the fail-safe revoke when the guard re-read found it present (issue #902)', async () => {
    // Off air, so the audience rule (false) differs from the full subscribe
    // grant (true). Seated and unmuted at the top (canPublishNow true), with a
    // snapshot that reads canPublish:false so the handler enters the sync
    // block; the guard's re-read finds the seat present but muted, so no mic
    // is granted and the fail-safe revoke runs. The seat is then deleted before
    // that revoke lands, so the post-revoke re-check must demote it.
    mockGetSpaceById.mockResolvedValueOnce({ ...space, isLive: false });
    mockIsSpeaker.mockResolvedValueOnce(true);
    mockIsSpeakerMuted.mockResolvedValueOnce(false); // unmuted at the top read
    mockSpeakerSeatMuted
      .mockResolvedValueOnce(true) // guard re-read: present, muted
      .mockResolvedValueOnce(null); // post-revoke re-check: gone
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:fail-safe-gone', permission: { canPublish: false } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    // The fail-safe revoke goes out with the full subscribe grant (the seat was
    // present at the re-read), then the post-revoke re-check demotes it to the
    // audience rule once it finds the seat gone.
    expect(mockMuteParticipant).toHaveBeenNthCalledWith(1, 'space-sp1', 'did:plc:fail-safe-gone', true, true);
    expect(mockMuteParticipant).toHaveBeenNthCalledWith(2, 'space-sp1', 'did:plc:fail-safe-gone', true, false);
  });

  it('does not let a stale read outlive a host mute that lands during the grant (issue #554, same race class as #553)', async () => {
    // Off air, so the revoke's canSubscribe target (audience rule vs. full
    // grant) actually distinguishes "still seated" from "seat gone" below —
    // on air both read `true` and the assertion would pass either way.
    mockGetSpaceById.mockResolvedValueOnce({ ...space, isLive: false });
    // Not muted when the webhook reads the roster; the host's mute lands
    // between that read and the grant, so a re-check would find it muted.
    mockIsSpeaker.mockResolvedValueOnce(true);
    mockIsSpeakerMuted.mockResolvedValueOnce(false);
    // The guard's re-read finds the seat unmuted; by the post-grant
    // re-check the host's mute has landed.
    mockSpeakerSeatMuted
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:raced', permission: { canPublish: false } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    // The grant must not stand on a stale read: the re-check finds the host
    // mute landed and revokes behind it, so the last permission op is a
    // revoke — but the seat itself is still there, so unlike an actually
    // vacated seat (#553) the revoke keeps the full subscribe grant, not the
    // audience rule.
    expect(mockMuteParticipant).toHaveBeenNthCalledWith(1, 'space-sp1', 'did:plc:raced', false, true);
    expect(mockMuteParticipant).toHaveBeenNthCalledWith(2, 'space-sp1', 'did:plc:raced', true, true);
  });

  it('does not let a stale roster read grant a mic after the seat was removed (issue #553)', async () => {
    // Seated when the webhook reads the roster; the host's remove lands
    // before the guard's re-read, so the re-read finds no seat.
    mockIsSpeaker.mockResolvedValueOnce(true); // the webhook's read: seated
    // The guard's re-read finds no seat, so no mic grant is sent at all.
    mockSpeakerSeatMuted.mockResolvedValue(null);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:removed', permission: { canPublish: false } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    // No mic grant is sent when the guard's re-read finds no seat (issue
    // #902), so the stale roster read must not translate into a grant. The
    // handler instead fails safe and revokes, so a removed seat can't keep a
    // mic.
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:removed', true, true);
    expect(mockMuteParticipant).not.toHaveBeenCalledWith(
      'space-sp1',
      'did:plc:removed',
      false,
      expect.anything(),
    );
  });

  it("restores a seated speaker's full subscribe grant even off air, during the pre-show hold", async () => {
    // The join route lets host and speakers hear each other before the show
    // goes live (only the audience's subscribe grant waits for on-air) — the
    // webhook's restore must match that, not fall back to the audience rule
    // just because the show isn't live yet.
    mockGetSpaceById.mockResolvedValueOnce({ ...space, isLive: false });
    mockIsSpeaker.mockResolvedValueOnce(true);
    // The guard's re-read and the post-grant re-check both find the seat.
    mockSpeakerSeatMuted
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:seated', permission: { canPublish: false } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    await POST(post({}));
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:seated', false, true);
  });

  it('revokes a kept token that still carries canPublish once its stage seat is gone', async () => {
    // A removed or kicked speaker's pre-fix token (or anything else out of
    // sync with the roster) must not keep the mic open on reconnect.
    mockIsSpeaker.mockResolvedValueOnce(false);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:removed', permission: { canPublish: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:removed', true, space.isLive);
  });

  it('revokes with the audience subscribe rule, off air', async () => {
    // Unlike the restore direction, a demotion follows the same
    // on-air-gated subscribe rule as a fresh audience token.
    mockGetSpaceById.mockResolvedValueOnce({ ...space, isLive: false });
    mockIsSpeaker.mockResolvedValueOnce(false);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:removed', permission: { canPublish: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    await POST(post({}));
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:removed', true, false);
  });

  it("revokes a demoted speaker's kept token's off-air hearing (security audit, issue #540)", async () => {
    // The kept token is audience-shaped after the fix (canPublish:false),
    // so the publish check alone sees nothing to fix — but its
    // canSubscribe:true keeps the off-air stage audible to someone the
    // roster no longer seats. The subscribe side syncs to the audience
    // rule too: off air, an unseated connection must read canSubscribe
    // false.
    mockGetSpaceById.mockResolvedValueOnce({ ...space, isLive: false });
    mockIsSpeaker.mockResolvedValueOnce(false);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:demoted', permission: { canPublish: false, canSubscribe: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:demoted', true, false);
    expect(mockRecordJoin).toHaveBeenCalledWith({ spaceId: 'sp1', identity: 'did:plc:demoted', role: 'listener' });
  });

  it('answers non-2xx when a subscribe-only desync cannot be synced, so LiveKit retries', async () => {
    mockGetSpaceById.mockResolvedValueOnce({ ...space, isLive: false });
    mockIsSpeaker.mockResolvedValueOnce(false);
    mockMuteParticipant.mockResolvedValueOnce(false);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:demoted', permission: { canPublish: false, canSubscribe: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(502);
    expect(mockRecordJoin).not.toHaveBeenCalled();
  });

  it('leaves an unseated connection whose subscribe grant already matches the audience rule', async () => {
    // Off air, a healthy audience connection reads canPublish:false,
    // canSubscribe:false — both sides agree with the roster and the
    // audience rule, so no LiveKit call fires.
    mockGetSpaceById.mockResolvedValueOnce({ ...space, isLive: false });
    mockIsSpeaker.mockResolvedValueOnce(false);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'anon:2', permission: { canPublish: false, canSubscribe: false } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    await POST(post({}));
    expect(mockMuteParticipant).not.toHaveBeenCalled();
  });

  it('does not touch LiveKit permissions when the roster and the connection already agree', async () => {
    mockIsSpeaker.mockResolvedValueOnce(true);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:seated', permission: { canPublish: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    await POST(post({}));
    expect(mockMuteParticipant).not.toHaveBeenCalled();
  });

  it('answers non-2xx when the live permission sync fails, so LiveKit retries', async () => {
    mockIsSpeaker.mockResolvedValueOnce(true);
    // The guard's re-read finds an unmuted seat, so the restore is attempted
    // and its failure surfaces as a non-2xx (issue #902).
    mockSpeakerSeatMuted.mockResolvedValueOnce(false);
    mockMuteParticipant.mockResolvedValueOnce(false);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:seated', permission: { canPublish: false } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(mockRecordJoin).not.toHaveBeenCalled();
  });

  it('retries the revoke when LiveKit redelivers the join after a failed revoke (issue #592)', async () => {
    // A seated speaker reconnects (their token carries no canPublish of
    // its own). The restore grant lands, the post-grant re-check finds a
    // host mute that landed during the grant, and the revoke behind it
    // fails: the first delivery answers 502.
    mockIsSpeaker.mockResolvedValue(true);
    mockIsSpeakerMuted
      .mockResolvedValueOnce(false) // first delivery: roster read
      .mockResolvedValueOnce(true) // first delivery: post-grant re-check
      .mockResolvedValue(true); // redelivery reads
    // The guard's re-read finds the (unmuted) seat so the restore grant is
    // sent; the post-grant re-check then finds the host mute that landed
    // during the grant (issue #902).
    mockSpeakerSeatMuted
      .mockResolvedValueOnce(false) // first delivery: guard's re-read, unmuted
      .mockResolvedValueOnce(true); // first delivery: post-grant re-check, muted
    mockMuteParticipant
      .mockResolvedValueOnce(true) // first delivery: restore grant
      .mockResolvedValueOnce(false); // first delivery: the revoke fails
    // The redelivery's own event body still reads canPublish:false — the
    // same stale snapshot LiveKit captured before the first delivery's
    // restore ever ran — so only a roster read taken now can tell this
    // stuck grant apart from a seat that was never granted in the first
    // place (issue #592).
    mockGetRoomSpeakerIdentities.mockResolvedValueOnce(['did:plc:muted-race']);
    mockReceive.mockResolvedValue({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:muted-race', permission: { canPublish: false } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');

    try {
      const first = await POST(post({}));
      expect(first.status).toBe(502);

      // LiveKit redelivers the same event. Its join-time snapshot already
      // reads canPublish: false, so a sync that only compares the snapshot
      // to the roster skips it — but the grant from the first delivery is
      // still live, so the redelivery must retry the revoke.
      const revokesBefore = mockMuteParticipant.mock.calls.filter((c) => c[2] === true).length;
      await POST(post({}));
      const revokesAfter = mockMuteParticipant.mock.calls.filter((c) => c[2] === true).length;
      expect(revokesAfter).toBeGreaterThan(revokesBefore);
    } finally {
      // This test needs persistent mock state across the two deliveries,
      // which clearAllMocks in beforeEach does not remove: restore the
      // base implementations so later tests see a clean slate.
      mockIsSpeaker.mockImplementation(async () => false);
      mockIsSpeakerMuted.mockImplementation(async () => false);
      mockReceive.mockReset();
    }
  });

  it('retries the revoke on redelivery when the seat was removed and the first revoke failed (issue #572)', async () => {
    mockIsSpeaker
      .mockResolvedValueOnce(true) // d1: roster read — seated
      .mockResolvedValueOnce(false); // d2: roster read — still unseated
    // d1's guard re-read finds the seat (so the restore grant is sent); the
    // post-grant re-check then finds it gone (issue #902).
    mockSpeakerSeatMuted
      .mockResolvedValueOnce(false) // d1: guard's re-read — seat present
      .mockResolvedValue(null); // d1: post-grant re-check — seat gone
    mockMuteParticipant
      .mockResolvedValueOnce(true) // d1: restore grant succeeds
      .mockResolvedValueOnce(false); // d1: the revoke fails
    mockGetRoomSpeakerIdentities.mockResolvedValueOnce(['did:plc:removed']);
    mockReceive
      .mockResolvedValueOnce({
        event: 'participant_joined',
        room: { name: 'space-sp1' },
        participant: { identity: 'did:plc:removed', permission: { canPublish: false, canSubscribe: true } },
      })
      .mockResolvedValueOnce({
        event: 'participant_joined',
        room: { name: 'space-sp1' },
        participant: { identity: 'did:plc:removed', permission: { canPublish: false, canSubscribe: true } },
      });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const first = await POST(post({}));
    expect(first.status).toBe(502);
    const before = mockMuteParticipant.mock.calls.filter((c) => c[2] === true).length;
    await POST(post({}));
    const after = mockMuteParticipant.mock.calls.filter((c) => c[2] === true).length;
    expect(after).toBeGreaterThan(before);
  });

  it('records the join as a listener when the seat is removed before the join is recorded (issue #572)', async () => {
    mockIsSpeaker.mockResolvedValueOnce(true); // roster read at the top: seated
    mockSpeakerSeatMuted.mockResolvedValue(null); // re-reads find no seat
    mockMuteParticipant
      .mockResolvedValueOnce(true) // restore grant
      .mockResolvedValueOnce(true); // the revoke (succeeds)
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:removed', permission: { canPublish: false, canSubscribe: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    expect(mockRecordJoin).toHaveBeenCalledWith({ spaceId: 'sp1', identity: 'did:plc:removed', role: 'listener' });
  });

  it('records leaves', async () => {
    mockReceive.mockResolvedValueOnce({
      event: 'participant_left',
      room: { name: 'space-sp1' },
      participant: { identity: 'anon:1' },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    await POST(post({}));
    expect(mockRecordLeave).toHaveBeenCalledWith({ spaceId: 'sp1', identity: 'anon:1' });
  });

  it('responds right away and confirms the empty stage in the background before ending the show', async () => {
    vi.useFakeTimers();
    try {
      mockReceive.mockResolvedValueOnce({
        event: 'participant_left',
        room: { name: 'space-sp1' },
        participant: { identity: 'did:plc:host' },
      });
      // Confirmed empty on the first read and on every background recheck.
      mockGetRoomParticipantSummary.mockResolvedValue({ speakers: 0, listeners: 3 });
      const { POST } = await import('@/app/api/livekit/webhook/route');
      const res = await POST(post({}));
      expect(res.status).toBe(200);
      // The webhook response does not wait on the confirmation window.
      expect(mockEndLiveShow).not.toHaveBeenCalled();
      expect(mockRunInBackground).toHaveBeenCalledTimes(1);
      const task = mockRunInBackground.mock.calls[0][0] as Promise<unknown>;
      await vi.advanceTimersByTimeAsync(10_000);
      await task;
      // One read to trigger the confirmation, five to confirm it.
      expect(mockGetRoomParticipantSummary).toHaveBeenCalledTimes(6);
      expect(mockEndLiveShow).toHaveBeenCalledWith('sp1', { did: 'did:plc:host' });
      // The show leaves the home page right away rather than waiting for the
      // cron sweep's TTL (issue #462).
      expect(mockExpireSpace).toHaveBeenCalledWith('sp1');
      // Captured once before waiting, re-checked once after: still the same session.
      expect(mockGetOpenSession).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases a departed speaker's stage seat once the room stays empty (issue #549)", async () => {
    vi.useFakeTimers();
    try {
      mockReceive.mockResolvedValueOnce({
        event: 'participant_left',
        room: { name: 'space-sp1' },
        participant: { identity: 'did:plc:guest', permission: { canPublish: true } },
      });
      // The departed speaker was the last one on stage.
      mockGetRoomParticipantSummary.mockResolvedValue({ speakers: 0, listeners: 3 });
      const { POST } = await import('@/app/api/livekit/webhook/route');
      const res = await POST(post({}));
      expect(res.status).toBe(200);
      const task = mockRunInBackground.mock.calls[0][0] as Promise<unknown>;
      await vi.advanceTimersByTimeAsync(10_000);
      await task;
      // The seat is released by endLiveShow's own clearStageForSpace, not by
      // this handler deleting the row itself first (security audit, issue
      // #549): deleting it here would drop it from that call's own
      // `DELETE ... RETURNING` and leave its LiveKit grant unrevoked.
      expect(mockEndLiveShow).toHaveBeenCalledWith('sp1', { did: 'did:plc:host' });
      expect(mockStageSpeakerDeleteMany).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not release a seat for a listener leaving, even once the stage is empty', async () => {
    vi.useFakeTimers();
    try {
      mockReceive.mockResolvedValueOnce({
        event: 'participant_left',
        room: { name: 'space-sp1' },
        participant: { identity: 'did:plc:listener', permission: { canPublish: false } },
      });
      mockGetRoomParticipantSummary.mockResolvedValue({ speakers: 0, listeners: 2 });
      const { POST } = await import('@/app/api/livekit/webhook/route');
      await POST(post({}));
      const task = mockRunInBackground.mock.calls[0][0] as Promise<unknown>;
      await vi.advanceTimersByTimeAsync(10_000);
      await task;
      expect(mockStageSpeakerDeleteMany).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not end the show when a new show starts on the same space during confirmation', async () => {
    vi.useFakeTimers();
    try {
      mockReceive.mockResolvedValueOnce({
        event: 'participant_left',
        room: { name: 'space-sp1' },
        participant: { identity: 'did:plc:host' },
      });
      mockGetRoomParticipantSummary.mockResolvedValue({ speakers: 0, listeners: 3 });
      // The host restarted the show on the same space before the
      // confirmation window elapsed: a new ShowSession is open.
      mockGetOpenSession
        .mockResolvedValueOnce({ id: 'session-1' })
        .mockResolvedValueOnce({ id: 'session-2' });
      const { POST } = await import('@/app/api/livekit/webhook/route');
      await POST(post({}));
      const task = mockRunInBackground.mock.calls[0][0] as Promise<unknown>;
      await vi.advanceTimersByTimeAsync(10_000);
      await task;
      expect(mockEndLiveShow).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not end the show when its session already closed by the time confirmation finishes', async () => {
    vi.useFakeTimers();
    try {
      mockReceive.mockResolvedValueOnce({
        event: 'participant_left',
        room: { name: 'space-sp1' },
        participant: { identity: 'did:plc:host' },
      });
      mockGetRoomParticipantSummary.mockResolvedValue({ speakers: 0, listeners: 3 });
      mockGetOpenSession.mockResolvedValueOnce({ id: 'session-1' }).mockResolvedValueOnce(null);
      const { POST } = await import('@/app/api/livekit/webhook/route');
      await POST(post({}));
      const task = mockRunInBackground.mock.calls[0][0] as Promise<unknown>;
      await vi.advanceTimersByTimeAsync(10_000);
      await task;
      expect(mockEndLiveShow).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not end the show when a recheck finds a reconnecting host back on stage', async () => {
    vi.useFakeTimers();
    try {
      mockReceive.mockResolvedValueOnce({
        event: 'participant_left',
        room: { name: 'space-sp1' },
        participant: { identity: 'did:plc:host' },
      });
      // The first read catches the host's old session mid-reconnect with an
      // unsynced permission; their new session rejoins partway through the
      // confirmation window (as it can during a deploy — see the comment on
      // SPEAKER_RECHECK_INTERVAL_MS).
      mockGetRoomParticipantSummary
        .mockResolvedValueOnce({ speakers: 0, listeners: 3 })
        .mockResolvedValueOnce({ speakers: 0, listeners: 3 })
        .mockResolvedValueOnce({ speakers: 1, listeners: 3 });
      const { POST } = await import('@/app/api/livekit/webhook/route');
      await POST(post({}));
      const task = mockRunInBackground.mock.calls[0][0] as Promise<unknown>;
      await vi.advanceTimersByTimeAsync(10_000);
      await task;
      expect(mockGetRoomParticipantSummary).toHaveBeenCalledTimes(3);
      expect(mockEndLiveShow).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not end the show when LiveKit goes unreachable partway through confirmation', async () => {
    vi.useFakeTimers();
    try {
      mockReceive.mockResolvedValueOnce({
        event: 'participant_left',
        room: { name: 'space-sp1' },
        participant: { identity: 'did:plc:host' },
      });
      mockGetRoomParticipantSummary
        .mockResolvedValueOnce({ speakers: 0, listeners: 3 })
        .mockResolvedValueOnce(null);
      const { POST } = await import('@/app/api/livekit/webhook/route');
      await POST(post({}));
      const task = mockRunInBackground.mock.calls[0][0] as Promise<unknown>;
      await vi.advanceTimersByTimeAsync(10_000);
      await task;
      expect(mockEndLiveShow).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves the show live when another speaker is still on stage', async () => {
    mockReceive.mockResolvedValueOnce({
      event: 'participant_left',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:cohost' },
    });
    mockGetRoomParticipantSummary.mockResolvedValueOnce({ speakers: 1, listeners: 3 });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    await POST(post({}));
    expect(mockEndLiveShow).not.toHaveBeenCalled();
  });

  it('expires a show that aired before once its empty stage is confirmed, off air (issue #462)', async () => {
    vi.useFakeTimers();
    try {
      // Off air, but lastLiveAt/sessionCount (from the base fixture) show it
      // has already had a show: no live session to end, just the show
      // itself leaving the home page — the replay stays.
      const airedOffAir = { ...space, isLive: false };
      mockGetSpaceById.mockResolvedValueOnce(airedOffAir);
      mockReceive.mockResolvedValueOnce({
        event: 'participant_left',
        room: { name: 'space-sp1' },
        participant: { identity: 'did:plc:host' },
      });
      mockGetRoomParticipantSummary.mockResolvedValue({ speakers: 0, listeners: 3 });
      mockGetSpaceById.mockResolvedValueOnce(airedOffAir);
      const { POST } = await import('@/app/api/livekit/webhook/route');
      const res = await POST(post({}));
      expect(res.status).toBe(200);
      expect(mockExpireSpace).not.toHaveBeenCalled();
      const task = mockRunInBackground.mock.calls[0][0] as Promise<unknown>;
      await vi.advanceTimersByTimeAsync(10_000);
      await task;
      expect(mockEndLiveShow).not.toHaveBeenCalled();
      expect(mockSpaceDelete).not.toHaveBeenCalled();
      expect(mockExpireSpace).toHaveBeenCalledWith('sp1');
    } finally {
      vi.useRealTimers();
    }
  });

  it("revokes a departed speaker's publish grant when an aired-before show expires off air (security audit, issue #549)", async () => {
    vi.useFakeTimers();
    try {
      const airedOffAir = { ...space, isLive: false };
      mockGetSpaceById.mockResolvedValueOnce(airedOffAir);
      mockReceive.mockResolvedValueOnce({
        event: 'participant_left',
        room: { name: 'space-sp1' },
        participant: { identity: 'did:plc:guest', permission: { canPublish: true } },
      });
      mockGetRoomParticipantSummary.mockResolvedValue({ speakers: 0, listeners: 3 });
      mockGetSpaceById.mockResolvedValueOnce(airedOffAir);
      const { POST } = await import('@/app/api/livekit/webhook/route');
      const res = await POST(post({}));
      expect(res.status).toBe(200);
      const task = mockRunInBackground.mock.calls[0][0] as Promise<unknown>;
      await vi.advanceTimersByTimeAsync(10_000);
      await task;
      expect(mockStageSpeakerDeleteMany).toHaveBeenCalledWith({
        where: { spaceId: 'sp1', identity: 'did:plc:guest' },
      });
      // Delete then revoke, same order as clearStageForSpace: a grant
      // restored between the occupancy read and the delete above would
      // fail its own post-grant re-check and be excluded from the delete,
      // so nothing is revoked here for it.
      expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:guest', true, false);
      expect(mockExpireSpace).toHaveBeenCalledWith('sp1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not revoke a publish grant when the deleted seat is already gone', async () => {
    vi.useFakeTimers();
    try {
      const airedOffAir = { ...space, isLive: false };
      mockGetSpaceById.mockResolvedValueOnce(airedOffAir);
      mockReceive.mockResolvedValueOnce({
        event: 'participant_left',
        room: { name: 'space-sp1' },
        participant: { identity: 'did:plc:guest', permission: { canPublish: true } },
      });
      mockGetRoomParticipantSummary.mockResolvedValue({ speakers: 0, listeners: 3 });
      mockGetSpaceById.mockResolvedValueOnce(airedOffAir);
      mockStageSpeakerDeleteMany.mockResolvedValueOnce({ count: 0 });
      const { POST } = await import('@/app/api/livekit/webhook/route');
      await POST(post({}));
      const task = mockRunInBackground.mock.calls[0][0] as Promise<unknown>;
      await vi.advanceTimersByTimeAsync(10_000);
      await task;
      expect(mockStageSpeakerDeleteMany).toHaveBeenCalled();
      expect(mockMuteParticipant).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not expire a show that aired before while a co-host is still on stage', async () => {
    mockGetSpaceById.mockResolvedValueOnce({ ...space, isLive: false });
    mockReceive.mockResolvedValueOnce({
      event: 'participant_left',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:host' },
    });
    mockGetRoomParticipantSummary.mockResolvedValueOnce({ speakers: 1, listeners: 3 });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    await POST(post({}));
    expect(mockRunInBackground).not.toHaveBeenCalled();
    expect(mockExpireSpace).not.toHaveBeenCalled();
  });

  it('deletes a show that never went on air once the host leaves its empty room', async () => {
    vi.useFakeTimers();
    try {
      mockGetSpaceById.mockResolvedValueOnce({
        ...space,
        isLive: false,
        lastLiveAt: null,
        sessionCount: 0,
      });
      mockReceive.mockResolvedValueOnce({
        event: 'participant_left',
        room: { name: 'space-sp1' },
        participant: { identity: 'did:plc:host' },
      });
      mockGetRoomParticipantSummary.mockResolvedValue({ speakers: 0, listeners: 0 });
      mockGetSpaceById.mockResolvedValueOnce({
        ...space,
        isLive: false,
        lastLiveAt: null,
        sessionCount: 0,
      });
      const { POST } = await import('@/app/api/livekit/webhook/route');
      const res = await POST(post({}));
      expect(res.status).toBe(200);
      // The webhook response does not wait on the confirmation window.
      expect(mockSpaceDelete).not.toHaveBeenCalled();
      expect(mockRunInBackground).toHaveBeenCalledTimes(1);
      const task = mockRunInBackground.mock.calls[0][0] as Promise<unknown>;
      await vi.advanceTimersByTimeAsync(10_000);
      await task;
      expect(mockSpaceDelete).toHaveBeenCalledWith({ where: { id: 'sp1' } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('deletes a show that never went on air even with a listener still in the room, once the stage is empty', async () => {
    // Issue #462: the never-aired delete now keys off the empty stage, not
    // an empty room — a listener hanging around does not keep it alive.
    vi.useFakeTimers();
    try {
      const neverAired = { ...space, isLive: false, lastLiveAt: null, sessionCount: 0 };
      mockGetSpaceById.mockResolvedValueOnce(neverAired);
      mockReceive.mockResolvedValueOnce({
        event: 'participant_left',
        room: { name: 'space-sp1' },
        participant: { identity: 'did:plc:host' },
      });
      mockGetRoomParticipantSummary.mockResolvedValue({ speakers: 0, listeners: 1 });
      mockGetSpaceById.mockResolvedValueOnce(neverAired);
      const { POST } = await import('@/app/api/livekit/webhook/route');
      await POST(post({}));
      const task = mockRunInBackground.mock.calls[0][0] as Promise<unknown>;
      await vi.advanceTimersByTimeAsync(10_000);
      await task;
      expect(mockSpaceDelete).toHaveBeenCalledWith({ where: { id: 'sp1' } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not delete a show that never went on air while a co-host is still on stage', async () => {
    mockGetSpaceById.mockResolvedValueOnce({
      ...space,
      isLive: false,
      lastLiveAt: null,
      sessionCount: 0,
    });
    mockReceive.mockResolvedValueOnce({
      event: 'participant_left',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:guest' },
    });
    mockGetRoomParticipantSummary.mockResolvedValueOnce({ speakers: 1, listeners: 0 });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    await POST(post({}));
    expect(mockRunInBackground).not.toHaveBeenCalled();
    expect(mockSpaceDelete).not.toHaveBeenCalled();
  });

  it('does not delete a scheduled show when its host leaves before it goes live', async () => {
    mockGetSpaceById.mockResolvedValueOnce({
      ...space,
      isLive: false,
      lastLiveAt: null,
      sessionCount: 0,
      status: 'scheduled',
    });
    mockReceive.mockResolvedValueOnce({
      event: 'participant_left',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:host' },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    await POST(post({}));
    expect(mockGetRoomParticipantSummary).not.toHaveBeenCalled();
    expect(mockSpaceDelete).not.toHaveBeenCalled();
  });

  it('does not delete the show when the host starts it for real during the confirmation window', async () => {
    vi.useFakeTimers();
    try {
      mockGetSpaceById.mockResolvedValueOnce({
        ...space,
        isLive: false,
        lastLiveAt: null,
        sessionCount: 0,
      });
      mockReceive.mockResolvedValueOnce({
        event: 'participant_left',
        room: { name: 'space-sp1' },
        participant: { identity: 'did:plc:host' },
      });
      mockGetRoomParticipantSummary.mockResolvedValue({ speakers: 0, listeners: 0 });
      // By the time the confirmation window elapses the show has gone live.
      mockGetSpaceById.mockResolvedValueOnce({ ...space, isLive: true });
      const { POST } = await import('@/app/api/livekit/webhook/route');
      await POST(post({}));
      const task = mockRunInBackground.mock.calls[0][0] as Promise<unknown>;
      await vi.advanceTimersByTimeAsync(10_000);
      await task;
      expect(mockSpaceDelete).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not delete the show when a reconnecting host is found back in the room', async () => {
    vi.useFakeTimers();
    try {
      mockGetSpaceById.mockResolvedValueOnce({
        ...space,
        isLive: false,
        lastLiveAt: null,
        sessionCount: 0,
      });
      mockReceive.mockResolvedValueOnce({
        event: 'participant_left',
        room: { name: 'space-sp1' },
        participant: { identity: 'did:plc:host' },
      });
      mockGetRoomParticipantSummary
        .mockResolvedValueOnce({ speakers: 0, listeners: 0 })
        .mockResolvedValueOnce({ speakers: 0, listeners: 0 })
        .mockResolvedValueOnce({ speakers: 1, listeners: 0 });
      const { POST } = await import('@/app/api/livekit/webhook/route');
      await POST(post({}));
      const task = mockRunInBackground.mock.calls[0][0] as Promise<unknown>;
      await vi.advanceTimersByTimeAsync(10_000);
      await task;
      expect(mockSpaceDelete).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not end the show when LiveKit cannot be reached', async () => {
    mockReceive.mockResolvedValueOnce({
      event: 'participant_left',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:host' },
    });
    mockGetRoomParticipantSummary.mockResolvedValueOnce(null);
    const { POST } = await import('@/app/api/livekit/webhook/route');
    await POST(post({}));
    expect(mockEndLiveShow).not.toHaveBeenCalled();
  });

  it("revokes a stale speaker token's publish rights on reconnect (security audit, issue #485)", async () => {
    mockIsSpeaker.mockResolvedValueOnce(false);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:left-already', permission: { canPublish: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    expect(mockIsSpeaker).toHaveBeenCalledWith('sp1', 'did:plc:left-already');
    expect(mockMuteParticipant).toHaveBeenCalledWith('space-sp1', 'did:plc:left-already', true, true);
  });

  it('does not revoke a currently-seated speaker reconnecting', async () => {
    mockIsSpeaker.mockResolvedValueOnce(true);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:speaker1', permission: { canPublish: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    await POST(post({}));
    expect(mockMuteParticipant).not.toHaveBeenCalled();
  });

  it("never checks or revokes the host's own publish rights", async () => {
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      participant: { identity: 'did:plc:host', permission: { canPublish: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    await POST(post({}));
    expect(mockIsSpeaker).not.toHaveBeenCalled();
    expect(mockMuteParticipant).not.toHaveBeenCalled();
  });

  it('does not revoke a listener who never had publish rights', async () => {
    mockIsSpeaker.mockResolvedValueOnce(false);
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-sp1' },
      // On air (the fixture default), a healthy audience connection
      // already matches the audience rule on both sides.
      participant: { identity: 'anon:1', permission: { canPublish: false, canSubscribe: true } },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    await POST(post({}));
    expect(mockMuteParticipant).not.toHaveBeenCalled();
  });

  it('ignores rooms that are not shows or no longer exist', async () => {
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'lan-probe-room' },
      participant: { identity: 'x' },
    });
    mockReceive.mockResolvedValueOnce({
      event: 'participant_joined',
      room: { name: 'space-gone' },
      participant: { identity: 'x' },
    });
    mockGetSpaceById.mockResolvedValueOnce(null);
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const a = await POST(post({}));
    const b = await POST(post({}));
    expect(await a.json()).toEqual({ ok: true, ignored: 'participant_joined' });
    expect(await b.json()).toEqual({ ok: true, ignored: 'unknown_space' });
    expect(mockRecordJoin).not.toHaveBeenCalled();
  });

  it('finalizes the recording when its egress ends successfully (issue #1041)', async () => {
    mockRecordingFindUnique.mockResolvedValueOnce({ id: 'rec1', egressId: 'eg1', status: 'starting' });
    mockCompleteRecording.mockResolvedValueOnce({
      id: 'rec1',
      egressId: 'eg1',
      spaceId: 'sp1',
      status: 'available',
    });
    mockReceive.mockResolvedValueOnce({
      event: 'egress_ended',
      egressInfo: { egressId: 'eg1', status: 3, error: '' }, // 3 = EGRESS_COMPLETE
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, finalized: 'eg1' });
    expect(mockCompleteRecording).toHaveBeenCalledWith('eg1');
    expect(mockEnqueuePdsCopy).toHaveBeenCalledTimes(1);
    expect(mockEnqueueTranscription).toHaveBeenCalledTimes(1);
    expect(mockFailRecording).not.toHaveBeenCalled();
  });

  it('marks the recording failed when its egress ends without a usable file (issue #1041)', async () => {
    mockRecordingFindUnique.mockResolvedValueOnce({ id: 'rec1', egressId: 'eg1', status: 'starting' });
    mockReceive.mockResolvedValueOnce({
      event: 'egress_ended',
      egressInfo: { egressId: 'eg1', status: 4, error: 'egress failed' }, // 4 = EGRESS_FAILED
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, failed: 'eg1' });
    expect(mockFailRecording).toHaveBeenCalledWith('eg1');
    expect(mockCompleteRecording).not.toHaveBeenCalled();
    expect(mockEnqueuePdsCopy).not.toHaveBeenCalled();
    expect(mockEnqueueTranscription).not.toHaveBeenCalled();
  });

  it('ignores an egress_ended event for an egress it does not track (issue #1041)', async () => {
    mockRecordingFindUnique.mockResolvedValueOnce(null);
    mockReceive.mockResolvedValueOnce({
      event: 'egress_ended',
      egressInfo: { egressId: 'eg-unknown', status: 3, error: '' },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, ignored: 'egress_ended_unknown' });
    expect(mockCompleteRecording).not.toHaveBeenCalled();
    expect(mockFailRecording).not.toHaveBeenCalled();
  });

  it('does not re-finalize a recording that is already settled (issue #1041)', async () => {
    // A redelivered egress_ended for a recording that is no longer `starting`
    // must be a no-op, so a retry cannot double-enqueue the PDS copy.
    mockRecordingFindUnique.mockResolvedValueOnce({ id: 'rec1', egressId: 'eg1', status: 'available' });
    mockReceive.mockResolvedValueOnce({
      event: 'egress_ended',
      egressInfo: { egressId: 'eg1', status: 3, error: '' },
    });
    const { POST } = await import('@/app/api/livekit/webhook/route');
    const res = await POST(post({}));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, ignored: 'egress_ended_settled' });
    expect(mockCompleteRecording).not.toHaveBeenCalled();
    expect(mockFailRecording).not.toHaveBeenCalled();
  });
});
