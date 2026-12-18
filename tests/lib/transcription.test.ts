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
  agentForDid: vi.fn(),
  listAcceptedCoHosts: vi.fn(async () => []),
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
  },
}));
vi.mock('@/lib/atproto', () => ({ agentForDid: m.agentForDid }));
vi.mock('@/lib/cohosts', () => ({ listAcceptedCoHosts: m.listAcceptedCoHosts }));

import {
  MAX_TRANSCRIBABLE_BYTES,
  MAX_TRANSCRIPT_ATTEMPTS,
  WHISPER_MODEL,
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
      { start: 0, end: 1.5, text: 'hello' },
      { start: 1.5, end: 3, text: 'world' },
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
