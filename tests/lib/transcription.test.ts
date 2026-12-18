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
  agentForDid: vi.fn(),
  listAcceptedCoHosts: vi.fn(async () => []),
  classifyAndEmitTopics: vi.fn(async () => undefined),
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
  prisma: { recording: { update: m.recordingUpdate } },
}));
vi.mock('@/lib/atproto', () => ({ agentForDid: m.agentForDid }));
vi.mock('@/lib/cohosts', () => ({ listAcceptedCoHosts: m.listAcceptedCoHosts }));
vi.mock('@/lib/labeler', () => ({
  classifyAndEmitTopics: m.classifyAndEmitTopics,
}));

import {
  MAX_TRANSCRIBABLE_BYTES,
  WHISPER_MODEL,
  enqueueTranscription,
  enqueueTranscriptionIfEligible,
  normalizeTranscription,
  recordingTranscriptUrl,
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
    transcriptUrl: null,
    transcriptError: null,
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
    ...overrides,
  };
}

/** A storage client whose send() answers Get/Put by command name. */
function makeStorageClient(
  overrides: { getError?: Error; getObjectBody?: Uint8Array } = {}
) {
  const calls: Array<{ name: string; cmd: Record<string, unknown> }> = [];
  const client = {
    send: vi.fn(async (cmd: { constructor: { name: string }; Key?: string }) => {
      calls.push({ name: cmd.constructor.name, cmd: cmd as Record<string, unknown> });
      if (cmd.constructor.name === 'GetObjectCommand') {
        if (overrides.getError) throw overrides.getError;
        return { Body: overrides.getObjectBody ?? new Uint8Array(AUDIO_BYTES) };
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

    // The transcript file was stored next to the audio.
    const puts = putCalls();
    expect(puts).toHaveLength(1);
    const put = puts[0].cmd as {
      input: { Key: string; Bucket: string; Body: string; ContentType: string };
    };
    expect(put.input.Key).toBe('recordings/show-123.mp4.transcript.json');
    expect(put.input.Bucket).toBe('bucket');
    expect(put.input.ContentType).toBe('application/json');
    const doc = JSON.parse(put.input.Body);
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

    // The URL is recorded on the row.
    expect(m.recordingUpdate).toHaveBeenCalledWith({
      where: { id: 'rec1' },
      data: {
        transcriptUrl: 'https://rabble.rodeo/api/recordings/rec1/transcript',
        transcriptError: null,
      },
    });
  });

  it('adds the transcript URL to the shared PDS record when one exists', async () => {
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
          transcriptUrl: 'https://rabble.rodeo/api/recordings/rec1/transcript',
        }),
      })
    );
  });

  it('does nothing for a recording that already has a transcript and topics', async () => {
    await transcribeRecording(
      makeRecording({ transcriptUrl: 'https://x/t', topics: ['music'] })
    );
    expect(aiRun).not.toHaveBeenCalled();
    expect(m.recordingUpdate).not.toHaveBeenCalled();
    expect(storage.calls).toHaveLength(0);
  });

  it('resumes classification from the stored transcript when a run was interrupted', async () => {
    const doc = {
      version: 1,
      recordingId: 'rec1',
      model: WHISPER_MODEL,
      generatedAt: '2026-01-01T19:00:00.000Z',
      text: 'stored transcript text',
      segments: [{ start: 0, end: 3, text: 'stored transcript text' }],
    };
    storage = makeStorageClient({
      getObjectBody: new TextEncoder().encode(JSON.stringify(doc)),
    });
    m.getStorageClient.mockReturnValue(storage.client);

    await transcribeRecording(makeRecording({ transcriptUrl: 'https://x/t' }));

    // It classifies from the stored transcript; it does not re-run the model.
    expect(aiRun).not.toHaveBeenCalled();
    expect(m.classifyAndEmitTopics).toHaveBeenCalledTimes(1);
    expect(m.classifyAndEmitTopics).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'stored transcript text'
    );
  });

  it('does not classify a restricted show when resuming', async () => {
    m.showSavesToPds.mockReturnValue(false);
    const doc = { text: 'stored transcript text' };
    storage = makeStorageClient({
      getObjectBody: new TextEncoder().encode(JSON.stringify(doc)),
    });
    m.getStorageClient.mockReturnValue(storage.client);

    await transcribeRecording(makeRecording({ transcriptUrl: 'https://x/t' }));

    expect(m.classifyAndEmitTopics).not.toHaveBeenCalled();
  });

  it('gives up resuming when the stored transcript is unreadable', async () => {
    // The default storage mock answers GetObject with non-JSON bytes.
    await transcribeRecording(makeRecording({ transcriptUrl: 'https://x/t' }));

    expect(aiRun).not.toHaveBeenCalled();
    expect(m.classifyAndEmitTopics).not.toHaveBeenCalled();
    expect(m.recordingUpdate).not.toHaveBeenCalled();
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

  it('classifies the transcript and hands the topics to the labeler', async () => {
    aiRun.mockResolvedValue(WHISPER_OK);
    const recording = makeRecording();
    const space = await m.getSpaceById('space1');

    await transcribeRecording(recording);

    expect(m.classifyAndEmitTopics).toHaveBeenCalledTimes(1);
    expect(m.classifyAndEmitTopics).toHaveBeenCalledWith(
      recording,
      space,
      'hello world'
    );
  });

  it('does not classify a show that is not eligible (restricted)', async () => {
    m.showSavesToPds.mockReturnValue(false);
    aiRun.mockResolvedValue(WHISPER_OK);

    await transcribeRecording(makeRecording());

    expect(m.classifyAndEmitTopics).not.toHaveBeenCalled();
  });

  it('still stores the transcript when classification fails', async () => {
    aiRun.mockResolvedValue(WHISPER_OK);
    m.classifyAndEmitTopics.mockRejectedValueOnce(new Error('labeler down'));

    await expect(transcribeRecording(makeRecording())).resolves.toBeUndefined();

    expect(m.recordingUpdate).toHaveBeenCalledWith({
      where: { id: 'rec1' },
      data: {
        transcriptUrl: 'https://rabble.rodeo/api/recordings/rec1/transcript',
        transcriptError: null,
      },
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
