// tests/lib/labeler.test.ts
//
// Covers the app-side labeler client (issue #1037): the POST /admin/labels
// call, the classify-and-emit orchestration, and the configuration gate.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const m = vi.hoisted(() => ({
  classifyShowTopics: vi.fn(),
  setRecordingTopics: vi.fn(),
}));

vi.mock('@/lib/show-topics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/show-topics')>();
  return { ...actual, classifyShowTopics: m.classifyShowTopics };
});
vi.mock('@/lib/recording', () => ({
  setRecordingTopics: m.setRecordingTopics,
}));

import {
  classifyAndEmitTopics,
  emitLabel,
  emitShowTopicLabels,
} from '@/lib/labeler';
import type { RecordingRow } from '@/lib/recording';

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function makeRecording(): RecordingRow {
  return {
    id: 'rec1',
    spaceId: 'space1',
    egressId: 'egress1',
    status: 'available',
    startedAt: new Date(),
    endedAt: new Date(),
    expiresAt: new Date(),
    s3Key: 'k',
    s3Bucket: 'b',
    contentType: 'audio/mpeg',
    sizeBytes: 1,
    downloadUrl: null,
    hostDid: 'did:plc:host',
    published: false,
    publishedAt: null,
    pdsUploadStatus: null,
    pdsBlobCid: null,
    pdsSharedRecordUri: null,
    pdsRecordUri: null,
    pdsUploadError: null,
    transcriptUrl: null,
    transcriptError: null,
    topics: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  } as RecordingRow;
}

const SPACE = {
  id: 'space1',
  hostId: 'did:plc:host',
  title: 'My Show',
  description: 'About things',
  calendarEventUri: 'at://did:plc:host/community.lexicon.calendar.event/rkey1',
};

describe('emitLabel', () => {
  it('posts the label to the labeler admin endpoint', async () => {
    vi.stubEnv('LABELER_URL', 'https://labeler.rabble.radio');
    vi.stubEnv('LABELER_ADMIN_TOKEN', 'tok');
    fetchMock.mockResolvedValue({ ok: true, status: 201 });

    const ok = await emitLabel('at://did:plc:h/radio.rabble.show/s1', 'Music');

    expect(ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://labeler.rabble.radio/admin/labels');
    expect(init.method).toBe('POST');
    expect(init.headers['content-type']).toBe('application/json');
    expect(init.headers.authorization).toBe('Bearer tok');
    expect(JSON.parse(init.body)).toEqual({
      src: 'at://did:plc:h/radio.rabble.show/s1',
      val: 'Music',
    });
  });

  it('strips a trailing slash from the configured base URL', async () => {
    vi.stubEnv('LABELER_URL', 'https://labeler.rabble.radio/');
    vi.stubEnv('LABELER_ADMIN_TOKEN', 'tok');
    fetchMock.mockResolvedValue({ ok: true, status: 201 });

    await emitLabel('at://x', 'Music');

    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://labeler.rabble.radio/admin/labels'
    );
  });

  it('skips without fetching when not configured', async () => {
    vi.stubEnv('LABELER_URL', '');
    vi.stubEnv('LABELER_ADMIN_TOKEN', '');

    const ok = await emitLabel('at://x', 'Music');

    expect(ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses to send the token over a non-https URL', async () => {
    vi.stubEnv('LABELER_URL', 'http://labeler.rabble.radio');
    vi.stubEnv('LABELER_ADMIN_TOKEN', 'tok');

    const ok = await emitLabel('at://x', 'Music');

    expect(ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns false when the labeler rejects the label', async () => {
    vi.stubEnv('LABELER_URL', 'https://labeler.rabble.radio');
    vi.stubEnv('LABELER_ADMIN_TOKEN', 'tok');
    fetchMock.mockResolvedValue({ ok: false, status: 401 });

    const ok = await emitLabel('at://x', 'Music');

    expect(ok).toBe(false);
  });

  it('returns false when the request fails', async () => {
    vi.stubEnv('LABELER_URL', 'https://labeler.rabble.radio');
    vi.stubEnv('LABELER_ADMIN_TOKEN', 'tok');
    fetchMock.mockRejectedValue(new Error('network down'));

    const ok = await emitLabel('at://x', 'Music');

    expect(ok).toBe(false);
  });
});

describe('emitShowTopicLabels', () => {
  it('emits one label per record URI and topic', async () => {
    vi.stubEnv('LABELER_URL', 'https://labeler.rabble.radio');
    vi.stubEnv('LABELER_ADMIN_TOKEN', 'tok');
    fetchMock.mockResolvedValue({ ok: true, status: 201 });

    await emitShowTopicLabels(
      ['at://a/one', 'at://a/two'],
      ['music', 'gaming']
    );

    expect(fetchMock).toHaveBeenCalledTimes(4);
    const bodies = fetchMock.mock.calls.map(
      ([, init]) => JSON.parse(init.body)
    );
    expect(bodies).toEqual(
      expect.arrayContaining([
        { src: 'at://a/one', val: 'Music' },
        { src: 'at://a/one', val: 'Gaming' },
        { src: 'at://a/two', val: 'Music' },
        { src: 'at://a/two', val: 'Gaming' },
      ])
    );
  });

  it('drops slugs that have no category', async () => {
    vi.stubEnv('LABELER_URL', 'https://labeler.rabble.radio');
    vi.stubEnv('LABELER_ADMIN_TOKEN', 'tok');
    fetchMock.mockResolvedValue({ ok: true, status: 201 });

    await emitShowTopicLabels(['at://a/one'], ['not-a-real-category']);

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('classifyAndEmitTopics', () => {
  it('classifies, stores the topics and emits a label per record and topic', async () => {
    vi.stubEnv('LABELER_URL', 'https://labeler.rabble.radio');
    vi.stubEnv('LABELER_ADMIN_TOKEN', 'tok');
    fetchMock.mockResolvedValue({ ok: true, status: 201 });
    m.classifyShowTopics.mockResolvedValue(['music', 'gaming']);
    m.setRecordingTopics.mockResolvedValue({
      pdsSharedRecordUri:
        'at://did:plc:host/community.lexicon.media.audio.recording/t1',
      pdsRecordUri: 'at://did:plc:host/radio.rabble.show.recording/t1',
    });

    await classifyAndEmitTopics(makeRecording(), SPACE, 'the transcript text');

    expect(m.classifyShowTopics).toHaveBeenCalledWith({
      transcript: 'the transcript text',
      title: 'My Show',
      description: 'About things',
    });
    expect(m.setRecordingTopics).toHaveBeenCalledWith('rec1', [
      'music',
      'gaming',
    ]);

    // One label per (record URI x topic): 4 records x 2 topics.
    expect(fetchMock).toHaveBeenCalledTimes(8);
    const bodies = fetchMock.mock.calls.map(
      ([, init]) => JSON.parse(init.body)
    );
    expect(bodies).toEqual(
      expect.arrayContaining([
        {
          src: 'at://did:plc:host/radio.rabble.show/space1',
          val: 'Music',
        },
        {
          src: 'at://did:plc:host/community.lexicon.calendar.event/rkey1',
          val: 'Gaming',
        },
        {
          src: 'at://did:plc:host/community.lexicon.media.audio.recording/t1',
          val: 'Music',
        },
        {
          src: 'at://did:plc:host/radio.rabble.show.recording/t1',
          val: 'Gaming',
        },
      ])
    );
  });

  it('stores an empty classification and emits nothing', async () => {
    vi.stubEnv('LABELER_URL', 'https://labeler.rabble.radio');
    vi.stubEnv('LABELER_ADMIN_TOKEN', 'tok');
    fetchMock.mockResolvedValue({ ok: true, status: 201 });
    m.classifyShowTopics.mockResolvedValue([]);

    await classifyAndEmitTopics(makeRecording(), SPACE, 'text');

    expect(m.setRecordingTopics).toHaveBeenCalledWith('rec1', []);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stores the topics but skips emission when the labeler is not configured', async () => {
    vi.stubEnv('LABELER_URL', '');
    vi.stubEnv('LABELER_ADMIN_TOKEN', '');
    m.classifyShowTopics.mockResolvedValue(['music']);
    m.setRecordingTopics.mockResolvedValue({});

    await classifyAndEmitTopics(makeRecording(), SPACE, 'text');

    expect(m.setRecordingTopics).toHaveBeenCalledWith('rec1', ['music']);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('propagates a classification failure', async () => {
    m.classifyShowTopics.mockRejectedValue(new Error('model down'));

    await expect(
      classifyAndEmitTopics(makeRecording(), SPACE, 'text')
    ).rejects.toThrow('model down');
    expect(m.setRecordingTopics).not.toHaveBeenCalled();
  });
});
