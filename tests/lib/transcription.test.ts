// tests/lib/transcription.test.ts
//
// Verifies the transcription pipeline (issue #1025): the eligibility gate,
// the (mocked) Workers AI Whisper call, the stored transcript document, the
// URL recorded on the row, the best-effort PDS record sync, and the queue
// enqueueing.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  getCloudflareContext: vi.fn(),
  getStorageClient: vi.fn(),
  getSpaceById: vi.fn(),
  showSavesToPds: vi.fn(),
  defaultPublicOrigin: () => 'https://rabble.rodeo',
  recordingUpdate: vi.fn(async () => ({ count: 1 })),
  recordingFindMany: vi.fn(),
  recordingUpdateMany: vi.fn(),
  speakerTimelineFindMany: vi.fn<
    () => Promise<Array<{ timeMs: bigint; speakers: string }>>
  >(async () => []),
  agentForDid: vi.fn(),
  listAcceptedCoHosts: vi.fn(async () => []),
  classifyShowTopics: vi.fn(async () => [] as string[]),
  emitShowTopicLabels: vi.fn(async () => undefined),
  retractStaleTopicLabels: vi.fn(async () => undefined),
  retractRecordingLabels: vi.fn(async () => undefined),
  getRecordingById: vi.fn<() => Promise<RecordingRow | null>>(),
  setRecordingTopics: vi.fn<() => Promise<RecordingRow | null>>(
    async () => null
  ),
}));

vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: m.getCloudflareContext,
}));
vi.mock('@/lib/storage', () => ({ getStorageClient: m.getStorageClient }));
vi.mock('@/lib/spaces', () => ({
  getSpaceById: m.getSpaceById,
  defaultPublicOrigin: m.defaultPublicOrigin,
  showSavesToPds: m.showSavesToPds,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    recording: {
      update: m.recordingUpdate,
      findMany: m.recordingFindMany,
      updateMany: m.recordingUpdateMany,
    },
    speakerTimelineEvent: { findMany: m.speakerTimelineFindMany },
  },
}));
vi.mock('@/lib/atproto', () => ({ agentForDid: m.agentForDid }));
vi.mock('@/lib/cohosts', () => ({ listAcceptedCoHosts: m.listAcceptedCoHosts }));
vi.mock('@/lib/show-topics', () => ({
  classifyShowTopics: m.classifyShowTopics,
}));
vi.mock('@/lib/show-labels', () => ({
  emitShowTopicLabels: m.emitShowTopicLabels,
  retractStaleTopicLabels: m.retractStaleTopicLabels,
  retractRecordingLabels: m.retractRecordingLabels,
}));
vi.mock('@/lib/recording', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/recording')>()),
  setRecordingTopics: m.setRecordingTopics,
  getRecordingById: m.getRecordingById,
}));

import {
  MAX_TRANSCRIBABLE_BYTES,
  MAX_TRANSCRIPT_ATTEMPTS,
  WHISPER_MODEL,
  attributeSpeakersToSegments,
  enqueueTranscription,
  enqueueTranscriptionIfEligible,
  normalizeTranscription,
  recordingTranscriptUrl,
  retryFailedTranscriptions,
  transcribeRecording,
} from '@/lib/transcription';
import type { RecordingRow } from '@/lib/recording';

const AUDIO_BYTES = Buffer.from('fake-audio-bytes');

const aiRun = vi.fn();
const queueSend = vi.fn(async () => undefined);

const agent = {
  com: {
    atproto: {
      repo: {
        getRecord: vi.fn(),
        putRecord: vi.fn(),
      },
    },
  },
};

function makeRecording(overrides: Partial<RecordingRow> = {}): RecordingRow {
  return {
    id: 'rec1',
    spaceId: 'space1',
    egressId: 'egress1',
    status: 'available',
    startedAt: new Date('2026-01-01T18:00:00.000Z'),
    endedAt: new Date('2026-01-01T19:00:00.000Z'),
    expiresAt: new Date('2026-02-01T00:00:00.000Z'),
    s3Key: 'recordings/show-123.mp4',
    s3Bucket: 'bucket',
    contentType: 'audio/mp4',
    sizeBytes: AUDIO_BYTES.byteLength,
    downloadUrl: null,
    hostDid: 'did:plc:host',
    published: false,
    publishedAt: null,
    pdsUploadStatus: null,
    pdsBlobCid: null,
    pdsSharedRecordUri: null,
    pdsRecordUri: null,
    pdsUploadError: null,
    transcripts: [],
    transcriptError: null,
    transcriptAttempts: 0,
    topics: [],
    createdAt: new Date('2026-01-01T18:00:00.000Z'),
    updatedAt: new Date('2026-01-01T19:00:00.000Z'),
    ...overrides,
  };
}

function makeSpace(overrides: Record<string, unknown> = {}) {
  return {
    id: 'space1',
    hostId: 'did:plc:owner',
    audience: 'public',
    title: 'My Show',
    language: 'en',
    ...overrides,
  };
}

/** A storage client whose send() answers Get/Put by command name. */
function makeStorageClient(overrides: { getError?: Error } = {}) {
  const calls: Array<{ name: string; cmd: Record<string, unknown> }> = [];
  const client = {
    send: vi.fn(async (cmd: { constructor: { name: string }; Key?: string }) => {
      calls.push({ name: cmd.constructor.name, cmd: cmd as Record<string, unknown> });
      if (cmd.constructor.name === 'GetObjectCommand') {
        if (overrides.getError) throw overrides.getError;
        return { Body: new Uint8Array(AUDIO_BYTES) };
      }
      if (cmd.constructor.name === 'PutObjectCommand') return { $metadata: {} };
      throw new Error(`unexpected command ${cmd.constructor.name}`);
    }),
  };
  return { client, calls };
}

const putCalls = () => storage.calls.filter((c) => c.name === 'PutObjectCommand');
let storage: ReturnType<typeof makeStorageClient>;

beforeEach(() => {
  vi.clearAllMocks();
  storage = makeStorageClient();
  m.getStorageClient.mockReturnValue(storage.client);
  m.getCloudflareContext.mockReturnValue({
    env: { WORKERS_AI: { run: aiRun }, PDS_COPY_QUEUE: { send: queueSend } },
  });
  m.getSpaceById.mockResolvedValue(makeSpace());
  m.showSavesToPds.mockReturnValue(true);
  m.recordingUpdate.mockResolvedValue({ count: 1 });
  // The row exists by default; a test that simulates a mid-run deletion
  // overrides this with a null return.
  m.setRecordingTopics.mockResolvedValue(makeRecording());
  // Likewise the post-emit re-read finds the row by default; a test that
  // simulates a delete-mid-emit overrides it with a null return.
  m.getRecordingById.mockResolvedValue(makeRecording());
  aiRun.mockReset();
});

const WHISPER_OK = {
  text: 'hello world',
  word_count: 2,
  segments: [
    { start: 0, end: 1.5, text: 'hello' },
    { start: 1.5, end: 3, text: 'world' },
  ],
  transcription_info: { language: 'en', duration: 3.2 },
};

describe('transcribeRecording', () => {
  it('transcribes an eligible show and records the transcript URL', async () => {
    aiRun.mockResolvedValue(WHISPER_OK);

    await transcribeRecording(makeRecording());

    // The model ran on the raw audio bytes, base64-encoded.
    expect(aiRun).toHaveBeenCalledTimes(1);
    const [model, input] = aiRun.mock.calls[0];
    expect(model).toBe(WHISPER_MODEL);
    expect(input.task).toBe('transcribe');
    expect(Buffer.from(input.audio as string, 'base64').toString('utf8')).toBe(
      AUDIO_BYTES.toString('utf8')
    );

    // Both the JSON and the VTT were stored next to the audio.
    const puts = putCalls();
    expect(puts).toHaveLength(2);
    const [jsonPut, vttPut] = puts.map(
      (c) =>
        c.cmd as {
          input: { Key: string; Bucket: string; Body: string; ContentType: string };
        }
    );
    expect(jsonPut.input.Key).toBe('recordings/show-123.mp4.transcript.json');
    expect(jsonPut.input.Bucket).toBe('bucket');
    expect(jsonPut.input.ContentType).toBe('application/json');
    expect(vttPut.input.Key).toBe('recordings/show-123.mp4.transcript.vtt');
    expect(vttPut.input.ContentType).toBe('text/vtt');
    expect(vttPut.input.Body).toBe(
      'WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nhello\n\n00:00:01.500 --> 00:00:03.000\nworld\n'
    );

    const doc = JSON.parse(jsonPut.input.Body);
    expect(doc.version).toBe(1);
    expect(doc.recordingId).toBe('rec1');
    expect(doc.model).toBe(WHISPER_MODEL);
    expect(doc.text).toBe('hello world');
    expect(doc.segments).toEqual([
      { start: 0, end: 1.5, text: 'hello', speaker: null },
      { start: 1.5, end: 3, text: 'world', speaker: null },
    ]);
    expect(doc.language).toBe('en');
    expect(doc.durationSeconds).toBeCloseTo(3.2);
    expect(doc.wordCount).toBe(2);

    // Both entries are recorded on the row, in the detected language.
    expect(m.recordingUpdate).toHaveBeenCalledWith({
      where: { id: 'rec1' },
      data: {
        transcripts: JSON.stringify([
          {
            lang: 'en',
            uri: 'https://rabble.rodeo/api/recordings/rec1/transcript',
            mimeType: 'application/json',
          },
          {
            lang: 'en',
            uri: 'https://rabble.rodeo/api/recordings/rec1/transcript?format=vtt',
            mimeType: 'text/vtt',
          },
        ]),
        transcriptError: null,
      },
    });
  });

  it('attributes each segment to the speaker who was on air (issue #1030)', async () => {
    const t0 = new Date('2026-01-01T18:00:00.000Z').getTime();
    // "a" is on air from the start until +2s, then "b" takes over.
    m.speakerTimelineFindMany.mockResolvedValue([
      { timeMs: BigInt(t0), speakers: '["did:plc:a"]' },
      { timeMs: BigInt(t0 + 2000), speakers: '["did:plc:b"]' },
    ]);
    aiRun.mockResolvedValue(WHISPER_OK);

    await transcribeRecording(makeRecording());

    const doc = JSON.parse((putCalls()[0].cmd as { input: { Body: string } }).input.Body);
    // Segment [0, 1.5] is entirely within "a"'s turn; segment [1.5, 3] spans
    // the handoff but "b" is on air longer (2.0-3.0) than "a" (1.5-2.0).
    expect(doc.segments).toEqual([
      { start: 0, end: 1.5, text: 'hello', speaker: 'did:plc:a' },
      { start: 1.5, end: 3, text: 'world', speaker: 'did:plc:b' },
    ]);
  });

  it('leaves speaker null when the show captured no timeline', async () => {
    m.speakerTimelineFindMany.mockResolvedValue([]);
    aiRun.mockResolvedValue(WHISPER_OK);

    await transcribeRecording(makeRecording());

    const doc = JSON.parse((putCalls()[0].cmd as { input: { Body: string } }).input.Body);
    expect(doc.segments).toEqual([
      { start: 0, end: 1.5, text: 'hello', speaker: null },
      { start: 1.5, end: 3, text: 'world', speaker: null },
    ]);
  });

  it('adds the transcripts to the shared PDS record when one exists', async () => {
    aiRun.mockResolvedValue(WHISPER_OK);
    m.agentForDid.mockResolvedValue(agent);
    agent.com.atproto.repo.getRecord.mockResolvedValue({
      data: { value: { $type: 'community.lexicon.media.audio.recording', title: 'My Show' } },
    });
    agent.com.atproto.repo.putRecord.mockResolvedValue({ data: { uri: 'at://x' } });

    await transcribeRecording(
      makeRecording({
        pdsSharedRecordUri:
          'at://did:plc:owner/community.lexicon.media.audio.recording/TID1',
      })
    );

    expect(m.agentForDid).toHaveBeenCalledWith('did:plc:owner');
    expect(agent.com.atproto.repo.putRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        repo: 'did:plc:owner',
        record: expect.objectContaining({
          transcripts: [
            {
              lang: 'en',
              uri: 'https://rabble.rodeo/api/recordings/rec1/transcript',
              mimeType: 'application/json',
            },
            {
              lang: 'en',
              uri: 'https://rabble.rodeo/api/recordings/rec1/transcript?format=vtt',
              mimeType: 'text/vtt',
            },
          ],
        }),
      })
    );
  });

  it('does nothing for a recording that already has a transcript', async () => {
    await transcribeRecording(
      makeRecording({
        transcripts: [
          { lang: 'en', uri: 'https://x/t', mimeType: 'application/json' },
        ],
      })
    );
    expect(aiRun).not.toHaveBeenCalled();
    expect(m.recordingUpdate).not.toHaveBeenCalled();
  });

  it('falls back to the show language when the model reports none', async () => {
    aiRun.mockResolvedValue({
      text: 'hello',
      transcription_info: { duration: 1 },
    });
    m.getSpaceById.mockResolvedValue(makeSpace({ language: 'ja' }));

    await transcribeRecording(makeRecording());

    expect(m.recordingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          transcripts: JSON.stringify([
            {
              lang: 'ja',
              uri: 'https://rabble.rodeo/api/recordings/rec1/transcript',
              mimeType: 'application/json',
            },
            {
              lang: 'ja',
              uri: 'https://rabble.rodeo/api/recordings/rec1/transcript?format=vtt',
              mimeType: 'text/vtt',
            },
          ]),
        }),
      })
    );
  });

  it('skips without transcribing when the show is not eligible (restricted)', async () => {
    m.showSavesToPds.mockReturnValue(false);
    await transcribeRecording(makeRecording());
    expect(aiRun).not.toHaveBeenCalled();
    expect(putCalls()).toHaveLength(0);
    expect(m.recordingUpdate).not.toHaveBeenCalled();
  });

  it('skips a recording larger than the transcribable limit', async () => {
    const tooLarge = MAX_TRANSCRIBABLE_BYTES + 1;
    await transcribeRecording(makeRecording({ sizeBytes: tooLarge }));
    expect(aiRun).not.toHaveBeenCalled();
    expect(putCalls()).toHaveLength(0);
    expect(m.recordingUpdate).toHaveBeenCalledWith({
      where: { id: 'rec1' },
      data: {
        transcriptError:
          `recording too large to transcribe: ${tooLarge}B exceeds the ` +
          `${MAX_TRANSCRIBABLE_BYTES}B limit`,
      },
    });
  });

  it('records the error and stores nothing when the model call fails', async () => {
    aiRun.mockRejectedValue(new Error('model exploded'));

    await transcribeRecording(makeRecording());

    expect(putCalls()).toHaveLength(0);
    expect(m.recordingUpdate).toHaveBeenCalledWith({
      where: { id: 'rec1' },
      data: { transcriptError: 'model exploded' },
    });
  });

  it('skips without recording an error in `next dev` (remote bindings disabled)', async () => {
    // In `next dev` the WORKERS_AI binding is present but its run() rejects
    // with "needs to be run remotely"; that failure is expected there and
    // must not be recorded on the row.
    vi.stubEnv('NODE_ENV', 'development');
    try {
      aiRun.mockRejectedValue(
        new Error('Binding WORKERS_AI needs to be run remotely')
      );

      await transcribeRecording(makeRecording());

      expect(aiRun).toHaveBeenCalledTimes(1);
      expect(putCalls()).toHaveLength(0);
      expect(m.recordingUpdate).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('records the error when the audio cannot be read', async () => {
    storage = makeStorageClient({ getError: new Error('object gone') });
    m.getStorageClient.mockReturnValue(storage.client);

    await transcribeRecording(makeRecording());

    expect(aiRun).not.toHaveBeenCalled();
    expect(m.recordingUpdate).toHaveBeenCalledWith({
      where: { id: 'rec1' },
      data: { transcriptError: 'object gone' },
    });
  });

  it('classifies the transcript, stores the topics, and emits their labels', async () => {
    aiRun.mockResolvedValue(WHISPER_OK);
    m.classifyShowTopics.mockResolvedValueOnce(['music', 'gaming']);

    await transcribeRecording(makeRecording());

    expect(m.classifyShowTopics).toHaveBeenCalledWith({
      transcript: 'hello world',
      title: 'My Show',
      description: undefined,
    });
    expect(m.setRecordingTopics).toHaveBeenCalledWith('rec1', [
      'music',
      'gaming',
    ]);
    expect(m.emitShowTopicLabels).toHaveBeenCalledWith({
      hostDid: 'did:plc:owner',
      spaceId: 'space1',
      calendarEventUri: undefined,
      sidecarUri: null,
      slugs: ['music', 'gaming'],
    });
  });

  it('re-checks the show after emitting and retracts anything that went stale', async () => {
    aiRun.mockResolvedValue(WHISPER_OK);
    m.classifyShowTopics.mockResolvedValueOnce(['music', 'gaming']);

    await transcribeRecording(makeRecording());

    // After emitting, the just-emitted slugs are re-checked against the show's
    // current state so a restriction/exclusion that landed mid-emit is caught.
    // The show record is the only subject passed: this recording has no
    // calendar event and no PDS sidecar yet.
    expect(m.retractStaleTopicLabels).toHaveBeenCalledTimes(1);
    expect(m.retractStaleTopicLabels).toHaveBeenCalledWith(
      'did:plc:owner',
      'space1',
      ['music', 'gaming'],
      ['at://did:plc:owner/radio.rabble.show/space1']
    );
  });

  it('retracts through the recording-aware path when the recording is deleted mid-emit', async () => {
    aiRun.mockResolvedValue(WHISPER_OK);
    m.classifyShowTopics.mockResolvedValueOnce(['music', 'gaming']);
    // The host deleted the recording while we were still emitting: the
    // post-emit re-read finds no row, so the just-emitted labels must be
    // retracted through the recording-aware path (which knows whether a sibling
    // recording still carries each topic).
    m.getRecordingById.mockResolvedValueOnce(null);

    await transcribeRecording(makeRecording());

    expect(m.retractRecordingLabels).toHaveBeenCalledTimes(1);
    expect(m.retractRecordingLabels).toHaveBeenCalledWith({
      id: 'rec1',
      spaceId: 'space1',
      hostDid: 'did:plc:owner',
      pdsRecordUri: null,
      topics: ['music', 'gaming'],
      calendarEventUri: null,
    });
  });

  it('does not retract through the recording-aware path while the recording still exists', async () => {
    aiRun.mockResolvedValue(WHISPER_OK);
    m.classifyShowTopics.mockResolvedValueOnce(['music', 'gaming']);
    // getRecordingById resolves to the row by default (see beforeEach), so the
    // recording-aware retraction must not fire.

    await transcribeRecording(makeRecording());

    expect(m.retractRecordingLabels).not.toHaveBeenCalled();
  });

  it('stores an empty classification without emitting any labels', async () => {
    aiRun.mockResolvedValue(WHISPER_OK);
    m.classifyShowTopics.mockResolvedValueOnce([]);

    await transcribeRecording(makeRecording());

    expect(m.setRecordingTopics).toHaveBeenCalledWith('rec1', []);
    expect(m.emitShowTopicLabels).not.toHaveBeenCalled();
  });

  it('stores excluded topics but does not emit labels for them', async () => {
    aiRun.mockResolvedValue(WHISPER_OK);
    m.classifyShowTopics.mockResolvedValueOnce(['music', 'gaming']);
    m.getSpaceById.mockResolvedValue(
      makeSpace({ excludedTopics: JSON.stringify(['music']) })
    );

    await transcribeRecording(makeRecording());

    // The row keeps the raw classification...
    expect(m.setRecordingTopics).toHaveBeenCalledWith('rec1', [
      'music',
      'gaming',
    ]);
    // ...but the excluded topic is not emitted.
    expect(m.emitShowTopicLabels).toHaveBeenCalledWith({
      hostDid: 'did:plc:owner',
      spaceId: 'space1',
      calendarEventUri: undefined,
      sidecarUri: null,
      slugs: ['gaming'],
    });
  });

  it('emits nothing when every classified topic is excluded', async () => {
    aiRun.mockResolvedValue(WHISPER_OK);
    m.classifyShowTopics.mockResolvedValueOnce(['music']);
    m.getSpaceById.mockResolvedValue(
      makeSpace({ excludedTopics: JSON.stringify(['music']) })
    );

    await transcribeRecording(makeRecording());

    expect(m.setRecordingTopics).toHaveBeenCalledWith('rec1', ['music']);
    expect(m.emitShowTopicLabels).not.toHaveBeenCalled();
  });

  it('emits no labels when the show is restricted while the model runs', async () => {
    aiRun.mockResolvedValue(WHISPER_OK);
    m.classifyShowTopics.mockResolvedValueOnce(['music', 'gaming']);
    // Public when first read at the start of transcription, but restricted by
    // the re-read that happens once classification has completed.
    m.getSpaceById
      .mockResolvedValueOnce(makeSpace())
      .mockResolvedValueOnce(makeSpace({ audience: 'followers' }));
    m.showSavesToPds.mockReturnValueOnce(true).mockReturnValueOnce(false);

    await transcribeRecording(makeRecording());

    // The topics were still stored (store-first), but no labels were minted.
    expect(m.setRecordingTopics).toHaveBeenCalledWith('rec1', [
      'music',
      'gaming',
    ]);
    expect(m.emitShowTopicLabels).not.toHaveBeenCalled();
  });

  it('emits no labels when the recording is deleted while the model runs', async () => {
    aiRun.mockResolvedValue(WHISPER_OK);
    m.classifyShowTopics.mockResolvedValueOnce(['music', 'gaming']);
    // The host deleted the recording while the model ran, so storing the topics
    // finds no row and returns null.
    m.setRecordingTopics.mockResolvedValueOnce(null);

    await transcribeRecording(makeRecording());

    // The classification still ran and tried to store, but with no row left to
    // carry the topics nothing may be emitted.
    expect(m.setRecordingTopics).toHaveBeenCalledWith('rec1', [
      'music',
      'gaming',
    ]);
    expect(m.emitShowTopicLabels).not.toHaveBeenCalled();
  });

  it('still stores the transcript when classification fails', async () => {
    aiRun.mockResolvedValue(WHISPER_OK);
    m.classifyShowTopics.mockRejectedValueOnce(new Error('model down'));

    await transcribeRecording(makeRecording());

    // The transcript is stored regardless of the classification failure.
    expect(m.recordingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'rec1' } })
    );
    expect(m.setRecordingTopics).not.toHaveBeenCalled();
    expect(m.emitShowTopicLabels).not.toHaveBeenCalled();
  });
});

describe('enqueueTranscription', () => {
  it('sends a transcribe message on the PDS-copy queue', () => {
    enqueueTranscription('rec1');
    expect(queueSend).toHaveBeenCalledWith({ kind: 'transcribe', recordingId: 'rec1' });
  });

  it('enqueueTranscriptionIfEligible enqueues only eligible shows', async () => {
    m.showSavesToPds.mockReturnValue(true);
    await enqueueTranscriptionIfEligible(makeRecording());
    expect(queueSend).toHaveBeenCalledTimes(1);

    queueSend.mockClear();
    m.showSavesToPds.mockReturnValue(false);
    await enqueueTranscriptionIfEligible(makeRecording());
    expect(queueSend).not.toHaveBeenCalled();
  });
});

describe('normalizeTranscription', () => {
  it('maps segments and metadata from the model response', () => {
    const t = normalizeTranscription(WHISPER_OK);
    expect(t.text).toBe('hello world');
    expect(t.segments).toEqual([
      { start: 0, end: 1.5, text: 'hello' },
      { start: 1.5, end: 3, text: 'world' },
    ]);
    expect(t.language).toBe('en');
    expect(t.durationSeconds).toBeCloseTo(3.2);
    expect(t.wordCount).toBe(2);
  });

  it('falls back to a single full-span segment when only text is returned', () => {
    const t = normalizeTranscription({ text: 'just words', transcription_info: { duration: 12 } });
    expect(t.segments).toEqual([{ start: 0, end: 12, text: 'just words' }]);
  });

  it('drops malformed segments', () => {
    const t = normalizeTranscription({
      text: 'x',
      segments: [
        { start: 0, end: 1, text: 'ok' },
        { start: 'nope', end: 1, text: 'bad start' },
        { start: 0, end: 1 },
        'garbage',
      ],
    });
    expect(t.segments).toEqual([{ start: 0, end: 1, text: 'ok' }]);
  });

  it('throws on an empty transcription', () => {
    expect(() => normalizeTranscription({})).toThrow();
    expect(() => normalizeTranscription(null)).toThrow();
  });
});

describe('recordingTranscriptUrl', () => {
  it('builds the stable transcript URL', () => {
    expect(recordingTranscriptUrl('abc123')).toBe(
      'https://rabble.rodeo/api/recordings/abc123/transcript'
    );
  });
});

describe('retryFailedTranscriptions', () => {
  it('re-enqueues a failed recording and bumps its attempt counter', async () => {
    m.recordingFindMany.mockResolvedValue([{ id: 'rec1' }]);
    m.recordingUpdateMany.mockResolvedValue({ count: 1 });

    const retried = await retryFailedTranscriptions();

    // Only rows with a recorded error, no transcript yet, and under the cap.
    expect(m.recordingFindMany).toHaveBeenCalledWith({
      where: {
        transcriptError: { not: null },
        transcripts: null,
        transcriptAttempts: { lt: MAX_TRANSCRIPT_ATTEMPTS },
      },
      select: { id: true },
    });
    // The attempt counter is bumped (capped) and the recording re-enqueued.
    expect(m.recordingUpdateMany).toHaveBeenCalledWith({
      where: { id: 'rec1', transcriptAttempts: { lt: MAX_TRANSCRIPT_ATTEMPTS } },
      data: { transcriptAttempts: { increment: 1 } },
    });
    expect(queueSend).toHaveBeenCalledWith({ kind: 'transcribe', recordingId: 'rec1' });
    expect(retried).toBe(1);
  });

  it('does not re-enqueue a row that has reached the attempt cap', async () => {
    // Found as a candidate, but by the time it is re-checked it is at the cap,
    // so the guarded update is a no-op and nothing is enqueued.
    m.recordingFindMany.mockResolvedValue([{ id: 'rec1' }]);
    m.recordingUpdateMany.mockResolvedValue({ count: 0 });

    const retried = await retryFailedTranscriptions();

    expect(queueSend).not.toHaveBeenCalled();
    expect(retried).toBe(0);
  });

  it('is a no-op when there are no stuck recordings', async () => {
    m.recordingFindMany.mockResolvedValue([]);

    const retried = await retryFailedTranscriptions();

    expect(retried).toBe(0);
    expect(m.recordingUpdateMany).not.toHaveBeenCalled();
    expect(queueSend).not.toHaveBeenCalled();
  });
});

describe('attributeSpeakersToSegments', () => {
  const T0 = 1_700_000_000_000; // arbitrary epoch-ms base

  it('leaves every segment null when the timeline is empty', () => {
    const out = attributeSpeakersToSegments([{ start: 0, end: 5, text: 'hi' }], [], T0);
    expect(out).toEqual([{ start: 0, end: 5, text: 'hi', speaker: null }]);
  });

  it('attributes a segment to the speaker on air for its whole span', () => {
    const out = attributeSpeakersToSegments(
      [{ start: 0, end: 5, text: 'hi' }],
      [{ timeMs: T0, speakers: ['did:plc:a'] }],
      T0
    );
    expect(out[0].speaker).toBe('did:plc:a');
  });

  it('picks the speaker on air longest when a segment spans a handoff', () => {
    // "a" on air [T0, T0+2000), "b" from T0+2000 on.
    const out = attributeSpeakersToSegments(
      [{ start: 1.5, end: 3, text: 'x' }], // [T0+1500, T0+3000]
      [
        { timeMs: T0, speakers: ['did:plc:a'] },
        { timeMs: T0 + 2000, speakers: ['did:plc:b'] },
      ],
      T0
    );
    // a: 1.5-2.0 (0.5s), b: 2.0-3.0 (1.0s) -> b wins
    expect(out[0].speaker).toBe('did:plc:b');
  });

  it('returns null for a segment before any speaker was on air', () => {
    const out = attributeSpeakersToSegments(
      [{ start: 0, end: 1, text: 'x' }],
      [{ timeMs: T0 + 5000, speakers: ['did:plc:a'] }],
      T0
    );
    expect(out[0].speaker).toBeNull();
  });

  it('attributes to the last speaker for a segment after the final event', () => {
    const out = attributeSpeakersToSegments(
      [{ start: 10, end: 20, text: 'x' }],
      [{ timeMs: T0, speakers: ['did:plc:a'] }],
      T0
    );
    expect(out[0].speaker).toBe('did:plc:a');
  });
});
