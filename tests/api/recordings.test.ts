// tests/api/recordings.test.ts
//
// Podcast publishing routes: POST /api/recordings/[id]/publish and the
// stable enclosure URL GET /api/recordings/[id]/audio.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { makeSpace } from '../helpers/factories';

const m = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getRecordingById: vi.fn(),
  setRecordingPublished: vi.fn(),
  signedUrlFor: vi.fn(async () => 'https://signed.example/file.mp4'),
  getSignedDownloadUrl: vi.fn(async () => 'https://signed.example/transcript.json'),
  limitsFor: vi.fn(),
  getSpaceById: vi.fn(),
  canJoinRestrictedSpace: vi.fn(),
  isBlocked: vi.fn(async () => false),
  recordEpisodeDownload: vi.fn(async () => 'counted'),
  clientIpFromRequest: vi.fn(() => '203.0.113.7'),
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: m.getCurrentUser }));
vi.mock('@/lib/recording', () => ({
  getRecordingById: m.getRecordingById,
  setRecordingPublished: m.setRecordingPublished,
  signedUrlFor: m.signedUrlFor,
  transcriptKeyFor: (k: string) => `${k}.transcript.json`,
  transcriptVttKeyFor: (k: string) => `${k}.transcript.vtt`,
  toPublicRecording: (r: Record<string, unknown>) => ({ id: r.id, published: r.published }),
  RecordingStateError: class RecordingStateError extends Error {
    code = 'not_ready';
  },
}));
vi.mock('@/lib/storage', () => ({
  getSignedDownloadUrl: m.getSignedDownloadUrl,
}));
vi.mock('@/lib/spaces', () => ({ getSpaceById: m.getSpaceById }));
vi.mock('@/lib/audience', async () => {
  const actual = await vi.importActual<typeof import('@/lib/audience')>('@/lib/audience');
  return { ...actual, canJoinRestrictedSpace: m.canJoinRestrictedSpace };
});
vi.mock('@/lib/stage', async () => {
  const actual = await vi.importActual<typeof import('@/lib/stage')>('@/lib/stage');
  return { ...actual, isBlocked: m.isBlocked };
});
vi.mock('@/lib/episode-downloads', () => ({
  recordEpisodeDownload: m.recordEpisodeDownload,
  clientIpFromRequest: m.clientIpFromRequest,
}));
vi.mock('@/lib/plans', () => ({
  limitsFor: m.limitsFor,
  PLAN_DISPLAY_NAMES: { free: 'Free', plus: 'Plus', pro: 'Pro', admin: 'Admin' },
  // show-limits.ts reads PLAN_LIMITS.free.* at module load (via the
  // cohosts -> weekly-show-limit chain), so the mock must supply it.
  PLAN_LIMITS: {
    free: { maxListeners: 100, maxStageSize: 3, maxShowMinutes: 75, maxShowsPerWeek: 3, maxListenSecondsPerWeek: 14400, canRecord: false, hasPodcastFeed: false },
    plus: { maxListeners: 250, maxStageSize: 6, maxShowMinutes: 120, maxShowsPerWeek: 10, maxListenSecondsPerWeek: null, canRecord: true, hasPodcastFeed: false },
    pro: { maxListeners: null, maxStageSize: 6, maxShowMinutes: null, maxShowsPerWeek: null, maxListenSecondsPerWeek: null, canRecord: true, hasPodcastFeed: true },
    admin: { maxListeners: null, maxStageSize: null, maxShowMinutes: null, maxShowsPerWeek: null, maxListenSecondsPerWeek: null, canRecord: true, hasPodcastFeed: true },
  },
}));
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

function rec(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rec1',
    spaceId: 'sp1',
    hostDid: 'did:plc:host',
    status: 'available',
    published: false,
    s3Key: 'k',
    s3Bucket: 'b',
    transcripts: [] as Array<{ lang: string; uri: string; mimeType?: string }>,
    ...overrides,
  };
}
const ctx = { params: Promise.resolve({ id: 'rec1' }) };

function publishReq(body: unknown) {
  return new NextRequest('http://localhost/api/recordings/rec1/publish', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.getCurrentUser.mockResolvedValue({ did: 'did:plc:host', handle: 'alice.bsky.social' });
  m.getRecordingById.mockResolvedValue(rec());
  m.setRecordingPublished.mockImplementation(async (id: string, published: boolean) =>
    rec({ id, published })
  );
  // Pro by default; the plan gate has its own tests below.
  m.limitsFor.mockResolvedValue({ hasPodcastFeed: true });
  // A public show by default; the audience gate has its own tests below.
  m.getSpaceById.mockResolvedValue(
    makeSpace({ id: 'sp1', hostId: 'did:plc:host', audience: 'public' })
  );
});

describe('POST /api/recordings/[id]/publish', () => {
  it('requires a session', async () => {
    m.getCurrentUser.mockResolvedValueOnce(null);
    const { POST } = await import('@/app/api/recordings/[id]/publish/route');
    expect((await POST(publishReq({ published: true }), ctx)).status).toBe(401);
  });

  it('rejects non-hosts', async () => {
    m.getCurrentUser.mockResolvedValueOnce({ did: 'did:plc:other', handle: 'bob' });
    const { POST } = await import('@/app/api/recordings/[id]/publish/route');
    expect((await POST(publishReq({ published: true }), ctx)).status).toBe(403);
    expect(m.setRecordingPublished).not.toHaveBeenCalled();
  });

  it('validates the flag', async () => {
    const { POST } = await import('@/app/api/recordings/[id]/publish/route');
    expect((await POST(publishReq({ published: 'yes' }), ctx)).status).toBe(400);
  });

  it('publishes for the host', async () => {
    const { POST } = await import('@/app/api/recordings/[id]/publish/route');
    const res = await POST(publishReq({ published: true }), ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ recording: { id: 'rec1', published: true } });
    expect(m.setRecordingPublished).toHaveBeenCalledWith('rec1', true);
  });

  it('maps a not-ready recording to 409', async () => {
    const { RecordingStateError } = await import('@/lib/recording');
    m.setRecordingPublished.mockRejectedValueOnce(new RecordingStateError('not_ready', 'still processing'));
    const { POST } = await import('@/app/api/recordings/[id]/publish/route');
    const res = await POST(publishReq({ published: true }), ctx);
    expect(res.status).toBe(409);
  });

  it('refuses to publish for a host below Pro (issue #481)', async () => {
    m.limitsFor.mockResolvedValueOnce({ hasPodcastFeed: false });
    const { POST } = await import('@/app/api/recordings/[id]/publish/route');
    const res = await POST(publishReq({ published: true }), ctx);
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe('plan_required');
    expect(m.setRecordingPublished).not.toHaveBeenCalled();
  });

  it('still allows a host below Pro to unpublish (issue #481)', async () => {
    // Not `Once`: unpublishing never calls limitsFor at all, so a queued
    // one-time value would sit unconsumed and leak into the next test.
    m.limitsFor.mockResolvedValue({ hasPodcastFeed: false });
    m.getRecordingById.mockResolvedValueOnce(rec({ published: true }));
    const { POST } = await import('@/app/api/recordings/[id]/publish/route');
    const res = await POST(publishReq({ published: false }), ctx);
    expect(res.status).toBe(200);
    expect(m.setRecordingPublished).toHaveBeenCalledWith('rec1', false);
  });

  it('refuses to publish a restricted show\'s recording (issue #679)', async () => {
    m.getSpaceById.mockResolvedValueOnce(
      makeSpace({ id: 'sp1', hostId: 'did:plc:host', audience: 'followers' })
    );
    const { POST } = await import('@/app/api/recordings/[id]/publish/route');
    const res = await POST(publishReq({ published: true }), ctx);
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe('forbidden');
    expect(m.setRecordingPublished).not.toHaveBeenCalled();
  });

  it('still allows unpublishing a restricted show\'s recording (issue #679)', async () => {
    // Unpublishing never looks up the space at all, so it's indifferent to
    // the show's audience; the default (public) space mock stands unused.
    m.getRecordingById.mockResolvedValueOnce(rec({ published: true }));
    const { POST } = await import('@/app/api/recordings/[id]/publish/route');
    const res = await POST(publishReq({ published: false }), ctx);
    expect(res.status).toBe(200);
    expect(m.setRecordingPublished).toHaveBeenCalledWith('rec1', false);
    expect(m.getSpaceById).not.toHaveBeenCalled();
  });
});

describe('GET /api/recordings/[id]/audio', () => {
  const get = () => new NextRequest('http://localhost/api/recordings/rec1/audio');

  it('redirects anyone to a signed URL for a published recording', async () => {
    m.getRecordingById.mockResolvedValueOnce(rec({ published: true }));
    const { GET } = await import('@/app/api/recordings/[id]/audio/route');
    const res = await GET(get(), ctx);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://signed.example/file.mp4');
    // Public: no session lookup at all.
    expect(m.getCurrentUser).not.toHaveBeenCalled();
  });

  it('serves unpublished but available recordings to anyone (replay)', async () => {
    const { GET } = await import('@/app/api/recordings/[id]/audio/route');
    const res = await GET(get(), ctx);
    expect(m.getCurrentUser).not.toHaveBeenCalled();
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://signed.example/file.mp4');
  });

  it('describes a not-ready recording only to its host', async () => {
    const { GET } = await import('@/app/api/recordings/[id]/audio/route');
    m.getRecordingById.mockResolvedValue(rec({ status: 'starting' }));
    m.getCurrentUser.mockResolvedValueOnce(null);
    expect((await GET(get(), ctx)).status).toBe(404);
    m.getCurrentUser.mockResolvedValueOnce({ did: 'did:plc:other', handle: 'bob' });
    expect((await GET(get(), ctx)).status).toBe(404);
    m.getCurrentUser.mockResolvedValueOnce({ did: 'did:plc:host', handle: 'host' });
    expect((await GET(get(), ctx)).status).toBe(409);
  });

  it('404s for unknown ids', async () => {
    m.getRecordingById.mockResolvedValueOnce(null);
    const { GET } = await import('@/app/api/recordings/[id]/audio/route');
    expect((await GET(get(), ctx)).status).toBe(404);
  });

  describe('restricted shows (issue #679)', () => {
    beforeEach(() => {
      m.getRecordingById.mockResolvedValue(rec({ published: true }));
      m.getSpaceById.mockResolvedValue(
        makeSpace({ id: 'sp1', hostId: 'did:plc:host', audience: 'followers' })
      );
    });

    it('404s an outsider', async () => {
      m.getCurrentUser.mockResolvedValueOnce({ did: 'did:plc:outsider', handle: 'bob' });
      m.canJoinRestrictedSpace.mockResolvedValueOnce(false);
      const { GET } = await import('@/app/api/recordings/[id]/audio/route');
      expect((await GET(get(), ctx)).status).toBe(404);
    });

    it('404s an anonymous listener', async () => {
      m.getCurrentUser.mockResolvedValueOnce(null);
      const { GET } = await import('@/app/api/recordings/[id]/audio/route');
      expect((await GET(get(), ctx)).status).toBe(404);
      expect(m.canJoinRestrictedSpace).not.toHaveBeenCalled();
    });

    it('redirects the host', async () => {
      m.getCurrentUser.mockResolvedValueOnce({ did: 'did:plc:host', handle: 'host' });
      const { GET } = await import('@/app/api/recordings/[id]/audio/route');
      const res = await GET(get(), ctx);
      expect(res.status).toBe(302);
      expect(m.canJoinRestrictedSpace).not.toHaveBeenCalled();
    });

    it('redirects a viewer who clears the audience gate (e.g. a follower)', async () => {
      m.getCurrentUser.mockResolvedValueOnce({ did: 'did:plc:follower', handle: 'carol' });
      m.canJoinRestrictedSpace.mockResolvedValueOnce(true);
      const { GET } = await import('@/app/api/recordings/[id]/audio/route');
      const res = await GET(get(), ctx);
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('https://signed.example/file.mp4');
    });

    describe('a blocked listener (issue #687)', () => {
      it('404s a still-invited viewer the host blocked', async () => {
        m.getCurrentUser.mockResolvedValueOnce({ did: 'did:plc:blocked', handle: 'bob' });
        m.canJoinRestrictedSpace.mockResolvedValueOnce(true);
        m.isBlocked.mockResolvedValueOnce(true);
        const { GET } = await import('@/app/api/recordings/[id]/audio/route');
        expect((await GET(get(), ctx)).status).toBe(404);
      });

      it('never checks the host against their own block list', async () => {
        m.getCurrentUser.mockResolvedValueOnce({ did: 'did:plc:host', handle: 'host' });
        const { GET } = await import('@/app/api/recordings/[id]/audio/route');
        const res = await GET(get(), ctx);
        expect(res.status).toBe(302);
        expect(m.isBlocked).not.toHaveBeenCalled();
      });
    });
  });

  describe('download counting', () => {
    it('counts a feed fetch of a published episode as a feed download', async () => {
      m.getRecordingById.mockResolvedValueOnce(rec({ published: true }));
      const { GET } = await import('@/app/api/recordings/[id]/audio/route');
      const req = new NextRequest('http://localhost/api/recordings/rec1/audio?src=feed');
      const res = await GET(req, ctx);
      expect(res.status).toBe(302);
      expect(m.recordEpisodeDownload).toHaveBeenCalledWith({
        recordingId: 'rec1',
        ip: '203.0.113.7',
        userAgent: null,
        source: 'feed',
      });
    });

    it('counts an in-app replay (no src) as an app download', async () => {
      m.getRecordingById.mockResolvedValueOnce(rec({ published: true }));
      const { GET } = await import('@/app/api/recordings/[id]/audio/route');
      const req = new NextRequest('http://localhost/api/recordings/rec1/audio', {
        headers: { 'user-agent': 'Mozilla/5.0 (iPhone; podcatcher)' },
      });
      const res = await GET(req, ctx);
      expect(res.status).toBe(302);
      expect(m.recordEpisodeDownload).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'app', userAgent: 'Mozilla/5.0 (iPhone; podcatcher)' })
      );
    });

    it('does not count an unpublished (replay-only) recording', async () => {
      m.getRecordingById.mockResolvedValueOnce(rec({ published: false }));
      const { GET } = await import('@/app/api/recordings/[id]/audio/route');
      const res = await GET(get(), ctx);
      expect(res.status).toBe(302);
      expect(m.recordEpisodeDownload).not.toHaveBeenCalled();
    });

    it('still redirects when counting fails', async () => {
      m.getRecordingById.mockResolvedValueOnce(rec({ published: true }));
      m.recordEpisodeDownload.mockRejectedValueOnce(new Error('db down'));
      const { GET } = await import('@/app/api/recordings/[id]/audio/route');
      const res = await GET(get(), ctx);
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('https://signed.example/file.mp4');
    });
  });
});

describe('GET /api/recordings/[id]/transcript', () => {
  const get = () => new NextRequest('http://localhost/api/recordings/rec1/transcript');

  it('redirects to a signed URL of the transcript object', async () => {
    m.getRecordingById.mockResolvedValueOnce(
      rec({ transcripts: [{ lang: 'en', uri: 'https://x/t', mimeType: 'application/json' }] })
    );
    const { GET } = await import('@/app/api/recordings/[id]/transcript/route');
    const res = await GET(get(), ctx);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://signed.example/transcript.json');
    expect(m.getSignedDownloadUrl).toHaveBeenCalledWith(
      'k.transcript.json',
      300,
      'b'
    );
  });

  it('serves the WebVTT object when ?format=vtt', async () => {
    m.getRecordingById.mockResolvedValueOnce(
      rec({ transcripts: [{ lang: 'en', uri: 'https://x/t', mimeType: 'application/json' }] })
    );
    const { GET } = await import('@/app/api/recordings/[id]/transcript/route');
    const req = new NextRequest(
      'http://localhost/api/recordings/rec1/transcript?format=vtt'
    );
    const res = await GET(req, ctx);
    expect(res.status).toBe(302);
    expect(m.getSignedDownloadUrl).toHaveBeenCalledWith('k.transcript.vtt', 300, 'b');
  });

  it('404s when the recording has no transcript', async () => {
    m.getRecordingById.mockResolvedValueOnce(rec({ transcripts: [] }));
    const { GET } = await import('@/app/api/recordings/[id]/transcript/route');
    expect((await GET(get(), ctx)).status).toBe(404);
  });

  it('404s for a recording that does not exist', async () => {
    m.getRecordingById.mockResolvedValueOnce(null);
    const { GET } = await import('@/app/api/recordings/[id]/transcript/route');
    expect((await GET(get(), ctx)).status).toBe(404);
  });

  it('describes a not-ready recording only to its host', async () => {
    const { GET } = await import('@/app/api/recordings/[id]/transcript/route');
    m.getRecordingById.mockResolvedValue(
      rec({ status: 'starting', transcripts: [{ lang: 'en', uri: 'u' }] })
    );
    m.getCurrentUser.mockResolvedValueOnce(null);
    expect((await GET(get(), ctx)).status).toBe(404);
    m.getCurrentUser.mockResolvedValueOnce({ did: 'did:plc:other', handle: 'bob' });
    expect((await GET(get(), ctx)).status).toBe(404);
    m.getCurrentUser.mockResolvedValueOnce({ did: 'did:plc:host', handle: 'host' });
    expect((await GET(get(), ctx)).status).toBe(409);
  });

  it('404s an outsider for a restricted show', async () => {
    m.getRecordingById.mockResolvedValue(rec({ transcripts: [{ lang: 'en', uri: 'u' }] }));
    m.getSpaceById.mockResolvedValue(
      makeSpace({ id: 'sp1', hostId: 'did:plc:host', audience: 'followers' })
    );
    m.getCurrentUser.mockResolvedValueOnce({ did: 'did:plc:outsider', handle: 'bob' });
    // Reset first: an earlier test's unconsumed mockResolvedValueOnce can leak
    // into the once-queue and be consumed by this route's first call.
    m.canJoinRestrictedSpace.mockReset();
    m.canJoinRestrictedSpace.mockResolvedValueOnce(false);
    const { GET } = await import('@/app/api/recordings/[id]/transcript/route');
    expect((await GET(get(), ctx)).status).toBe(404);
  });
});
