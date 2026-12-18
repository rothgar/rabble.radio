// src/lib/transcription.ts
//
// Transcription of recorded shows (issue #1025).
//
// When a public show ends, its recording is transcribed with a Workers AI
// Whisper model into a timestamped transcript: a list of segments, each with
// `start`, `end` and `text`. The transcript is stored as a JSON file next to
// the audio in the recordings bucket, and its URL is recorded on the
// recording row and (best-effort) on the show's shared PDS record, next to
// the audio — the transcript lives as a URL on the episode object in the
// host's PDS (owner's decision in #1022).
//
// Only shows that save to a PDS get a transcript (same gate as the PDS copy,
// issue #939): a restricted show's words must not leave its audience, so a
// restricted show is never transcribed.
//
// The transcription runs in the background PDS-copy queue (issue #924) so it
// never blocks the end-of-show request.

import { PutObjectCommand } from '@aws-sdk/client-s3';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import { logger } from '@/lib/logger';
import { getStorageClient } from '@/lib/storage';
import { getSpaceById, defaultPublicOrigin, showSavesToPds } from '@/lib/spaces';
import { prisma } from '@/lib/db';
import { transcriptKeyFor, type RecordingRow } from '@/lib/recording';
import { syncSharedRecordTranscriptUrl } from '@/lib/recording-pds';
import { classifyAndEmitTopics } from '@/lib/labeler';

/** The Workers AI Whisper model used for transcription. */
export const WHISPER_MODEL = '@cf/openai/whisper-large-v3-turbo';

/**
 * Largest recording we will transcribe. The whole object is buffered and
 * base64-encoded into a single Workers AI call, so peak memory is a few times
 * the file size; this keeps a default (128 MB) worker comfortably in bounds.
 * Larger recordings are skipped rather than risk an out-of-memory failure.
 * Raise only if the worker's memory limit is raised, or replace with chunked
 * transcription to support longer shows.
 */
export const MAX_TRANSCRIBABLE_BYTES = 24 * 1024 * 1024; // 24 MB

/** One timestamped segment of a transcript. */
export interface TranscriptSegment {
  /** Segment start, seconds from the start of the recording. */
  start: number;
  /** Segment end, seconds from the start of the recording. */
  end: number;
  /** The transcribed text of the segment. */
  text: string;
}

/** The normalised result of one Whisper run. */
export interface Transcription {
  /** The complete transcription of the audio. */
  text: string;
  /** Timestamped segments; a single full-span segment when the model
   *  returned plain text without timings. */
  segments: TranscriptSegment[];
  /** Detected language code, when the model reports one. */
  language?: string;
  /** Total duration of the audio in seconds, when reported. */
  durationSeconds?: number;
  /** Total word count, when reported. */
  wordCount?: number;
}

/** The document stored as the transcript file next to the audio. */
export interface TranscriptDocument {
  version: 1;
  recordingId: string;
  model: string;
  /** ISO datetime the transcript was generated. */
  generatedAt: string;
  text: string;
  segments: TranscriptSegment[];
  language?: string;
  durationSeconds?: number;
  wordCount?: number;
}

interface AiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

/**
 * The stable, public URL of a recording's transcript (issue #1025). Mirrors
 * `recordingAudioUrl` in recording-pds.ts: the route redirects to a
 * short-lived signed URL of the transcript object in the recordings bucket.
 */
export function recordingTranscriptUrl(recordingId: string): string {
  return `${defaultPublicOrigin()}/api/recordings/${recordingId}/transcript`;
}

/**
 * Run the Whisper model over the given audio bytes. Requires the WORKERS_AI
 * binding, so it only works inside the deployed Worker: in tests the binding
 * is absent, and in `next dev` it is present but its run() rejects with
 * "needs to be run remotely" — either way this throws.
 */
export async function transcribeAudio(audio: Uint8Array): Promise<Transcription> {
  const { env } = getCloudflareContext();
  const ai = (env as { WORKERS_AI?: AiBinding }).WORKERS_AI;
  if (!ai) throw new Error('WORKERS_AI binding is not available');
  // The Workers AI API takes the audio as a base64 string.
  const base64 = Buffer.from(audio).toString('base64');
  const raw = (await ai.run(WHISPER_MODEL, {
    audio: base64,
    task: 'transcribe',
  })) as Record<string, unknown>;
  return normalizeTranscription(raw);
}

/**
 * Normalise a raw Whisper response into a {@link Transcription}. Tolerates
 * the model returning plain text without segment timings: in that case the
 * whole text becomes a single segment spanning the whole recording, so the
 * transcript always keeps its "list of {start, end, text} segments" shape.
 */
export function normalizeTranscription(raw: unknown): Transcription {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Whisper returned no transcription');
  }
  const r = raw as Record<string, unknown>;
  const text = typeof r.text === 'string' ? r.text.trim() : '';

  const segments: TranscriptSegment[] = [];
  if (Array.isArray(r.segments)) {
    for (const s of r.segments as Array<Record<string, unknown>>) {
      if (!s || typeof s !== 'object') continue;
      const start = Number(s.start);
      const end = Number(s.end);
      const segText = typeof s.text === 'string' ? s.text.trim() : '';
      if (Number.isFinite(start) && Number.isFinite(end) && segText) {
        segments.push({ start, end, text: segText });
      }
    }
  }

  const info = (r.transcription_info ?? r.transcriptionInfo) as
    | Record<string, unknown>
    | undefined;
  const language =
    info && typeof info.language === 'string' ? info.language : undefined;
  const durationSeconds =
    info && Number.isFinite(Number(info.duration))
      ? Number(info.duration)
      : undefined;
  const wordCount = Number.isFinite(Number(r.word_count))
    ? Number(r.word_count)
    : undefined;

  if (segments.length === 0 && text) {
    // No timings from the model: keep the text as one full-span segment so
    // the transcript keeps its segment shape.
    segments.push({ start: 0, end: durationSeconds ?? 0, text });
  }
  if (segments.length === 0 && !text) {
    throw new Error('Whisper returned an empty transcription');
  }

  return { text, segments, language, durationSeconds, wordCount };
}

function buildTranscriptDocument(
  recording: RecordingRow,
  t: Transcription
): TranscriptDocument {
  const doc: TranscriptDocument = {
    version: 1,
    recordingId: recording.id,
    model: WHISPER_MODEL,
    generatedAt: new Date().toISOString(),
    text: t.text,
    segments: t.segments,
  };
  if (t.language) doc.language = t.language;
  if (t.durationSeconds != null) doc.durationSeconds = t.durationSeconds;
  if (t.wordCount != null) doc.wordCount = t.wordCount;
  return doc;
}

/**
 * Transcribe one recording end to end: read the audio from the object
 * store, run Whisper, store the transcript file next to the audio, record
 * its URL on the row, and (best-effort) on the show's shared PDS record.
 * Never throws — a failure is recorded on the row, mirroring the PDS-copy
 * behaviour; in `next dev` a missing/failing WORKERS_AI binding is expected
 * (remote bindings are disabled there) and is skipped instead of recorded.
 */
export async function transcribeRecording(recording: RecordingRow): Promise<void> {
  const log = logger.child({ recordingId: recording.id });

  // Idempotent: a recording whose transcript is stored and classified is
  // left alone. A stored transcript without topics means an interrupted run
  // (the transcript was stored, then the run died before classifying):
  // resume the classification from the stored transcript instead of
  // re-running the model.
  if (recording.transcriptUrl) {
    if (recording.topics.length > 0) return;
    await resumeClassification(recording);
    return;
  }

  const space = await getSpaceById(recording.spaceId);
  if (!space) {
    log.warn('transcription.no_space', { spaceId: recording.spaceId });
    return;
  }
  // Same gate as the PDS copy: a restricted show is never transcribed, its
  // words must not leave its audience.
  if (!showSavesToPds(space)) {
    log.info('transcription.skip_not_eligible', {
      spaceId: space.id,
      audience: space.audience,
    });
    return;
  }

  // Skip recordings too large to buffer and base64-encode within the worker's
  // memory, rather than risk an out-of-memory failure mid-call.
  if (
    recording.sizeBytes != null &&
    recording.sizeBytes > MAX_TRANSCRIBABLE_BYTES
  ) {
    log.warn('transcription.skip_too_large', {
      sizeBytes: recording.sizeBytes,
      limit: MAX_TRANSCRIBABLE_BYTES,
    });
    await recordTranscriptError(
      recording.id,
      new Error(
        `recording too large to transcribe: ${recording.sizeBytes}B exceeds the ` +
          `${MAX_TRANSCRIBABLE_BYTES}B limit`
      )
    );
    return;
  }

  let audio: Uint8Array;
  try {
    audio = await readAudioBytes(recording);
  } catch (err) {
    log.error('transcription.audio_read_failed', { err });
    await recordTranscriptError(recording.id, err);
    return;
  }

  let transcription: Transcription;
  try {
    transcription = await transcribeAudio(audio);
  } catch (err) {
    // In `next dev` remote bindings are disabled (next.config.js), so the
    // WORKERS_AI binding is present but its run() rejects with "needs to be
    // run remotely" — a failing call is expected there, so skip rather than
    // record an error. In production a failing call is a real fault and is
    // recorded on the row.
    if (process.env.NODE_ENV === 'development') {
      log.info('transcription.skip_no_ai', { err: String(err) });
      return;
    }
    log.error('transcription.ai_failed', { err });
    await recordTranscriptError(recording.id, err);
    return;
  }

  const doc = buildTranscriptDocument(recording, transcription);
  try {
    await putTranscriptObject(transcriptKeyFor(recording.s3Key), doc, recording.s3Bucket);
  } catch (err) {
    log.error('transcription.store_failed', { err });
    await recordTranscriptError(recording.id, err);
    return;
  }

  const url = recordingTranscriptUrl(recording.id);
  await prisma.recording.update({
    where: { id: recording.id },
    data: { transcriptUrl: url, transcriptError: null },
  });
  log.info('transcription.stored', {
    url,
    segments: transcription.segments.length,
  });

  // Best-effort: reflect the transcript on the show's shared PDS record when
  // the PDS copy has already run. If it has not, the copy will pick the URL
  // up from the row when it builds the record.
  if (recording.pdsSharedRecordUri) {
    await syncSharedRecordTranscriptUrl(recording, url).catch((err) => {
      log.warn('transcription.pds_sync_failed', { err });
    });
  }

  // Classify the show's topics from the transcript and hand them to the
  // labeler (issue #1037). Best-effort: the transcript is already stored, so
  // a classification or labeling failure must not undo it.
  try {
    await classifyAndEmitTopics(recording, space, transcription.text);
  } catch (err) {
    log.warn('transcription.classify_failed', { err });
  }
}

/**
 * Resume classification for a recording whose transcript is stored but whose
 * classification never completed (an interrupted run). Re-reads the stored
 * transcript instead of re-running the model, and applies the same
 * eligibility gate as the main flow: a restricted show is never classified.
 */
async function resumeClassification(recording: RecordingRow): Promise<void> {
  const log = logger.child({ recordingId: recording.id });
  const space = await getSpaceById(recording.spaceId);
  if (!space || !showSavesToPds(space)) return;
  let doc: TranscriptDocument | null;
  try {
    doc = await readStoredTranscript(recording);
  } catch (err) {
    log.warn('transcription.resume_read_failed', { err });
    return;
  }
  if (!doc) return;
  try {
    await classifyAndEmitTopics(recording, space, doc.text);
  } catch (err) {
    log.warn('transcription.classify_failed', { err });
  }
}

/** Read the stored transcript document back from the recordings bucket. */
async function readStoredTranscript(
  recording: RecordingRow
): Promise<TranscriptDocument | null> {
  const client = getStorageClient();
  const res = await client.send(
    new GetObjectCommand({
      Bucket: recording.s3Bucket,
      Key: transcriptKeyFor(recording.s3Key),
    })
  );
  const bytes = await collectBytes(res.Body);
  const doc = JSON.parse(new TextDecoder().decode(bytes)) as TranscriptDocument;
  if (!doc || typeof doc.text !== 'string') return null;
  return doc;
}

/** Read the whole recording object into memory (it must be whole for the model). */
async function readAudioBytes(recording: RecordingRow): Promise<Uint8Array> {
  const client = getStorageClient();
  const res = await client.send(
    new GetObjectCommand({ Bucket: recording.s3Bucket, Key: recording.s3Key })
  );
  return collectBytes(res.Body);
}

async function collectBytes(body: unknown): Promise<Uint8Array> {
  if (body instanceof Uint8Array) return body;
  if (body instanceof ReadableStream) {
    return collectFromStream(body);
  }
  // AWS SDK in a Node-compat runtime returns a Node Readable for the body.
  if (
    body &&
    typeof body === 'object' &&
    typeof (body as { pipe?: unknown }).pipe === 'function'
  ) {
    const { Readable } = await import('node:stream');
    const web = Readable.toWeb(
      body as InstanceType<typeof Readable>
    ) as unknown as ReadableStream<Uint8Array>;
    return collectFromStream(web);
  }
  throw new Error('Unsupported S3 object body type for transcription.');
}

async function collectFromStream(
  stream: ReadableStream<Uint8Array>
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      length += value.byteLength;
    }
  }
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function putTranscriptObject(
  key: string,
  doc: TranscriptDocument,
  bucket: string
): Promise<void> {
  const client = getStorageClient();
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: JSON.stringify(doc, null, 2),
      ContentType: 'application/json',
    })
  );
}

async function recordTranscriptError(
  recordingId: string,
  err: unknown
): Promise<void> {
  const message = err instanceof Error ? err.message : String(err);
  await prisma.recording
    .update({
      where: { id: recordingId },
      data: { transcriptError: message },
    })
    .catch(() => undefined);
}

// --- Enqueueing -------------------------------------------------------------

/**
 * Hand a finished recording to the transcription queue. Reuses the PDS-copy
 * queue (issue #924): the message carries `kind: "transcribe"` so the
 * consumer (custom-worker.ts) routes it to /api/recordings/transcribe.
 * A no-op outside a Workers runtime (tests, `next dev`), where the queue
 * binding is absent.
 */
export function enqueueTranscription(recordingId: string): void {
  try {
    const { env } = getCloudflareContext();
    const queue = (
      env as {
        PDS_COPY_QUEUE?: {
          send(msg: { kind: string; recordingId: string }): Promise<void>;
        };
      }
    ).PDS_COPY_QUEUE;
    if (queue) void queue.send({ kind: 'transcribe', recordingId });
  } catch {
    // No Workers context (tests, `next dev`): nothing to enqueue.
  }
}

/**
 * Enqueue a transcription only when the show is currently eligible (the same
 * gate as the PDS copy: unrestricted audience, an owner, uploads enabled).
 * The transcription re-checks eligibility when it actually runs, so a show
 * whose audience tightens after enqueue is still skipped there.
 */
export async function enqueueTranscriptionIfEligible(
  recording: RecordingRow
): Promise<void> {
  const space = await getSpaceById(recording.spaceId).catch(() => null);
  if (space && showSavesToPds(space)) enqueueTranscription(recording.id);
}
