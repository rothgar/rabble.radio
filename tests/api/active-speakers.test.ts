// tests/api/active-speakers.test.ts
//
// Exercises POST /api/spaces/[id]/active-speakers (issue #1030) with a mocked
// session, space gate, and recording lookup.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { jsonRequest } from '../helpers/request';

const {
  mockGetCurrentUser,
  mockResolveGatedSpace,
  mockFindActiveRecording,
  mockRecordEvent,
} = vi.hoisted(() => ({
  mockGetCurrentUser: vi.fn(),
  mockResolveGatedSpace: vi.fn(),
  mockFindActiveRecording: vi.fn(),
  mockRecordEvent: vi.fn(async () => 0),
}));

vi.mock('@/lib/session', () => ({
  getCurrentUser: mockGetCurrentUser,
}));

vi.mock('@/lib/space-access', () => ({
  resolveGatedSpace: mockResolveGatedSpace,
}));

vi.mock('@/lib/recording', () => ({
  findActiveRecordingForSpace: mockFindActiveRecording,
  recordSpeakerTimelineEvent: mockRecordEvent,
}));

import { POST } from '@/app/api/spaces/[id]/active-speakers/route';

const USER = { did: 'did:plc:user1', handle: 'alice.bsky.social' };
const LIVE_RECORDING = { id: 'rec1', status: 'starting' as const };

async function post(body?: unknown): Promise<Response> {
  return POST(jsonRequest('POST', 'http://localhost/api/spaces/sp1/active-speakers', body), {
    params: Promise.resolve({ id: 'sp1' }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetCurrentUser.mockResolvedValue(USER);
  mockResolveGatedSpace.mockResolvedValue({
    space: { id: 'sp1' },
    allowed: true,
  });
  mockFindActiveRecording.mockResolvedValue(LIVE_RECORDING);
});

describe('POST /api/spaces/[id]/active-speakers', () => {
  it('requires an authenticated session', async () => {
    mockGetCurrentUser.mockResolvedValue(null);
    const res = await post({ speakers: ['did:plc:a'] });
    expect(res.status).toBe(401);
    expect(mockRecordEvent).not.toHaveBeenCalled();
  });

  it('returns 404 when the show is not accessible', async () => {
    mockResolveGatedSpace.mockResolvedValue({ space: null, allowed: false });
    const res = await post({ speakers: ['did:plc:a'] });
    expect(res.status).toBe(404);
    expect(mockRecordEvent).not.toHaveBeenCalled();
  });

  it('returns 404 when there is no active recording', async () => {
    mockFindActiveRecording.mockResolvedValue(null);
    const res = await post({ speakers: ['did:plc:a'] });
    expect(res.status).toBe(404);
    expect(mockRecordEvent).not.toHaveBeenCalled();
  });

  it('returns 404 when the recording is no longer live', async () => {
    mockFindActiveRecording.mockResolvedValue({ id: 'rec1', status: 'available' });
    const res = await post({ speakers: ['did:plc:a'] });
    expect(res.status).toBe(404);
    expect(mockRecordEvent).not.toHaveBeenCalled();
  });

  it('records the speaker set for a live recording', async () => {
    const res = await post({ speakers: ['did:plc:a', 'did:plc:b'] });
    expect(res.status).toBe(200);
    expect(mockRecordEvent).toHaveBeenCalledWith('rec1', ['did:plc:a', 'did:plc:b']);
    await expect(res.json()).resolves.toEqual({ ok: true });
  });

  it('records an empty set when nobody is speaking', async () => {
    const res = await post({ speakers: [] });
    expect(res.status).toBe(200);
    expect(mockRecordEvent).toHaveBeenCalledWith('rec1', []);
  });

  it('rejects a malformed body', async () => {
    const res = await post({ speakers: 'not-an-array' });
    expect(res.status).toBe(400);
    expect(mockRecordEvent).not.toHaveBeenCalled();
  });

  it('rejects an over-long speaker list', async () => {
    const many = Array.from({ length: 33 }, (_, i) => `did:plc:${i}`);
    const res = await post({ speakers: many });
    expect(res.status).toBe(400);
    expect(mockRecordEvent).not.toHaveBeenCalled();
  });

  it('rejects a non-string speaker identity', async () => {
    const res = await post({ speakers: [123] });
    expect(res.status).toBe(400);
    expect(mockRecordEvent).not.toHaveBeenCalled();
  });
});
