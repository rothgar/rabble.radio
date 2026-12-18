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
import {
  getRecordingById,
  getSpeakerTimeline,
  setRecordingTopics,
  transcriptKeyFor,
  transcriptVttKeyFor,
  type RecordingRow,
  type TranscriptEntry,
} from '@/lib/recording';
import { syncSharedRecordTranscripts } from '@/lib/recording-pds';
import { classifyShowTopics } from '@/lib/show-topics';
import { parseSlugList } from '@/lib/space-topics';
import {
  emitShowTopicLabels,
  retractRecordingLabels,
  retractStaleTopicLabels,
} from '@/lib/show-labels';
import { showRecordAtUri } from '@/lib/show-records';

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

/**
 * How many times the transcription-retry backstop (issue #1035) will re-drive a
 * recording whose transcription failed before giving up. Each retry lands on a
 * later 5-minute cron tick, so this caps both the number of attempts and the
 * wall-clock window a permanently broken recording (corrupt or oversized
 * audio) is retried for.
 */
export const MAX_TRANSCRIPT_ATTEMPTS = 12;

/** One timestamped segment of a transcript. */
export interface TranscriptSegment {
  /** Segment start, seconds from the start of the recording. */
  start: number;
  /** Segment end, seconds from the start of the recording. */
  end: number;
  /** The transcribed text of the segment. */
  text: string;
  /**
   * The DID of the speaker who was on air for most of this segment (issue
   * #1030), or null when nobody was on air or the speaker was not a
   * signed-in user. Absent on segments produced before attribution.
   */
  speaker?: string | null;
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
 * The stable, public URL of a recording's WebVTT transcript (issue #1047):
 * the same route as {@link recordingTranscriptUrl}, selecting the VTT
 * rendering via the `format` query param.
 */
export function recordingTranscriptVttUrl(recordingId: string): string {
  return `${recordingTranscriptUrl(recordingId)}?format=vtt`;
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
 * Render a transcript's segments as a WebVTT document (issue #1047): one cue
 * per segment, so any VTT-capable player can show the words alongside the
 * audio without knowing rabble's JSON shape.
 */
export function segmentsToVtt(segments: TranscriptSegment[]): string {
  const cues = segments.map(
    (seg) =>
      `${vttTimestamp(seg.start)} --> ${vttTimestamp(seg.end)}\n${escapeVttText(seg.text)}`
  );
  return `WEBVTT\n\n${cues.join('\n\n')}\n`;
}

/** Format a seconds value as a WebVTT cue timestamp (`HH:MM:SS.mmm`). */
function vttTimestamp(seconds: number): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(totalMs / 3_600_000);
  const m = Math.floor((totalMs % 3_600_000) / 60_000);
  const s = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}.${String(ms).padStart(3, '0')}`;
}

/** Escape the handful of characters WebVTT treats as markup or entities. */
function escapeVttText(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/**
 * Attribute each transcript segment to the speaker who was on air for the
 * longest part of it (issue #1030). `segments` carry times in seconds from
 * the start of the recording; `timeline` is the show's active-speaker
 * timeline (epoch ms, server clock); `recordingStartedAtMs` is the epoch-ms
 * of the recording's start, which puts the two on the same clock. Returns a
 * new array in which every segment carries a `speaker`: the DID that was on
 * air for the longest time within the segment, or null when nobody was on
 * air (or no timeline was captured).
 */
export function attributeSpeakersToSegments(
  segments: TranscriptSegment[],
  timeline: Array<{ timeMs: number; speakers: string[] }>,
  recordingStartedAtMs: number
): TranscriptSegment[] {
  if (timeline.length === 0) {
    return segments.map((s) => ({ ...s, speaker: null }));
  }
  const sorted = [...timeline].sort((a, b) => a.timeMs - b.timeMs);
  return segments.map((seg) => {
    const startMs = recordingStartedAtMs + seg.start * 1000;
    const endMs = recordingStartedAtMs + seg.end * 1000;
    return { ...seg, speaker: dominantSpeaker(startMs, endMs, sorted) };
  });
}

/**
 * The speaker active for the longest time within [startMs, endMs], or null
 * when nobody was on air. Walks the step function the timeline defines: the
 * active set is constant between consecutive events, so we accumulate each
 * speaker's on-air duration across the window and pick the largest. A
 * speaker counts only while they are in the active set, so overlapping
 * speakers each accrue the time they were on air.
 */
function dominantSpeaker(
  startMs: number,
  endMs: number,
  timeline: Array<{ timeMs: number; speakers: string[] }>
): string | null {
  if (endMs <= startMs) return null;

  // The active set just before the window: the last event at or before
  // startMs (the timeline is sorted, so the last such event wins).
  let state: string[] = [];
  for (const e of timeline) {
    if (e.timeMs <= startMs) state = e.speakers;
    else break;
  }

  const durations = new Map<string, number>();
  let cursor = startMs;
  for (const e of timeline) {
    if (e.timeMs > endMs) break;
    if (e.timeMs < startMs) continue;
    credit(durations, state, e.timeMs - cursor);
    cursor = e.timeMs;
    state = e.speakers;
  }
  // Tail: from the last event inside the window (or the start) to its end.
  credit(durations, state, endMs - cursor);

  let best: string | null = null;
  let bestMs = 0;
  for (const [did, ms] of durations) {
    if (ms > bestMs) {
      bestMs = ms;
      best = did;
    }
  }
  return best;
}

/** Add `ms` to each speaker in `speakers`'s accumulated on-air time. */
function credit(durations: Map<string, number>, speakers: string[], ms: number): void {
  if (ms <= 0) return;
  for (const did of speakers) {
    durations.set(did, (durations.get(did) ?? 0) + ms);
  }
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

  // Idempotent: a recording that already has a transcript is left alone.
  if (recording.transcripts.length > 0) return;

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

  // Attribute each segment to the speaker who was on air while it was spoken
  // (issue #1030). A timeline read failure must not fail the transcription,
  // so a failure degrades to no attribution (every speaker stays null).
  const timeline = await getSpeakerTimeline(recording.id).catch(() => []);
  const segments = attributeSpeakersToSegments(
    transcription.segments,
    timeline,
    recording.startedAt.getTime()
  );
  const doc = buildTranscriptDocument(recording, { ...transcription, segments });
  const vtt = segmentsToVtt(segments);
  try {
    await putTranscriptObject(
      transcriptKeyFor(recording.s3Key),
      JSON.stringify(doc, null, 2),
      'application/json',
      recording.s3Bucket
    );
    await putTranscriptObject(
      transcriptVttKeyFor(recording.s3Key),
      vtt,
      'text/vtt',
      recording.s3Bucket
    );
  } catch (err) {
    log.error('transcription.store_failed', { err });
    await recordTranscriptError(recording.id, err);
    return;
  }

  // One entry per (language, format): the JSON and VTT renderings share the
  // language Whisper detected, falling back to the show's language (issue
  // #1047).
  const lang = transcription.language ?? space.language;
  const entries: TranscriptEntry[] = [
    { lang, uri: recordingTranscriptUrl(recording.id), mimeType: 'application/json' },
    { lang, uri: recordingTranscriptVttUrl(recording.id), mimeType: 'text/vtt' },
  ];
  await prisma.recording.update({
    where: { id: recording.id },
    data: { transcripts: JSON.stringify(entries), transcriptError: null },
  });
  log.info('transcription.stored', {
    lang,
    segments: transcription.segments.length,
  });

  // Best-effort: reflect the transcripts on the show's shared PDS record when
  // the PDS copy has already run. If it has not, the copy will pick them up
  // from the row when it builds the record.
  if (recording.pdsSharedRecordUri) {
    await syncSharedRecordTranscripts(recording, entries).catch((err) => {
      log.warn('transcription.pds_sync_failed', { err });
    });
  }

  // Best-effort: classify the show's topics from the fresh transcript and
  // emit them as labels on the show's PDS records (issue #1028). A failure
  // here must never undo the transcript that was just stored.
  await classifyAndEmitTopicLabels(recording, space, transcription).catch(
    (err) => {
      log.warn('transcription.classify_failed', { err });
    }
  );
}

/**
 * The slice of the show row the topic-classification step needs.
 */
interface ClassifySpace {
  id: string;
  title: string;
  description: string | null;
  hostId: string;
  calendarEventUri?: string | null;
  excludedTopics?: string | null;
}

/**
 * Classify the show's topics from its fresh transcript, store the slugs on
 * the recording, and emit them as labels on the show's PDS records (issue
 * #1028). The caller treats the whole thing as best-effort.
 */
async function classifyAndEmitTopicLabels(
  recording: RecordingRow,
  space: ClassifySpace,
  transcription: Transcription
): Promise<void> {
  const slugs = await classifyShowTopics({
    transcript: transcription.text,
    title: space.title,
    description: space.description,
  });
  // The row keeps the raw classification; the host's topic exclusions apply
  // at emission, like on the web surfaces.
  const stored = await setRecordingTopics(recording.id, slugs);
  // The host may have deleted the recording while the model ran. In that case
  // the row is gone and setRecordingTopics returns null: emitting now would
  // mint labels for a recording that no longer exists, with nothing left to
  // retract them, so stop.
  if (!stored) return;

  // Classification takes long enough that the show may have changed since the
  // snapshot we started from, so re-read it before emitting: a show that was
  // restricted (or given new topic exclusions) while the model ran must not be
  // labelled. Storing the topics first (above) means a restriction that lands
  // after this re-read is still retracted by the normal PATCH path, which
  // reads the topics we just stored.
  const fresh = await getSpaceById(recording.spaceId);
  if (!fresh || !showSavesToPds(fresh)) return;
  const excluded = new Set(parseSlugList(fresh.excludedTopics ?? null));
  const active = slugs.filter((slug) => !excluded.has(slug));
  if (active.length === 0) return;
  await emitShowTopicLabels({
    hostDid: fresh.hostId,
    spaceId: fresh.id,
    calendarEventUri: fresh.calendarEventUri,
    sidecarUri: recording.pdsRecordUri,
    slugs: active,
  });
  // The emit loop can outlast a restriction, exclusion, or delete that lands
  // mid-emit, so re-read the show and retract anything that went stale while we
  // were still emitting. The subjects are passed in rather than re-read because
  // a concurrent delete may have removed the rows by now.
  await retractStaleTopicLabels(fresh.hostId, fresh.id, active, [
    showRecordAtUri(fresh.hostId, fresh.id),
    ...(fresh.calendarEventUri ? [fresh.calendarEventUri] : []),
    ...(recording.pdsRecordUri ? [recording.pdsRecordUri] : []),
  ]);
  // retractStaleTopicLabels re-reads only the show, so a recording deleted
  // mid-emit (deleteRecording retracts only what had been emitted before it ran)
  // would otherwise leave the labels minted above live. Re-read the recording
  // row and, if it is gone, retract what we just emitted through the
  // recording-aware path, which knows whether a sibling recording still carries
  // each topic.
  const stillThere = await getRecordingById(recording.id);
  if (!stillThere) {
    await retractRecordingLabels({
      id: recording.id,
      spaceId: recording.spaceId,
      hostDid: fresh.hostId,
      pdsRecordUri: recording.pdsRecordUri,
      topics: active,
      calendarEventUri: fresh.calendarEventUri ?? null,
    });
  }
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
  body: string,
  contentType: string,
  bucket: string
): Promise<void> {
  const client = getStorageClient();
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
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

/**
 * Cron backstop for failed transcriptions (issue #1035). The end-of-show flow
 * enqueues each recording exactly once, so a transcription that fails (Workers
 * AI error, audio read failure, ...) is never retried: the queue acks the
 * message and the row is left with a `transcriptError` and no transcript
 * forever. This sweep re-drives those rows.
 *
 * A recording is a candidate when it has a recorded transcription error, no
 * transcript yet, and has not already been re-driven {@link
 * MAX_TRANSCRIPT_ATTEMPTS} times. Each candidate is re-enqueued on the
 * transcription queue (the same queue the end-of-show flow uses) and its
 * attempt counter is bumped, so a permanently broken recording stops being
 * retried once the cap is reached. Returns the number of recordings
 * re-enqueued.
 */
export async function retryFailedTranscriptions(): Promise<number> {
  const rows = await prisma.recording.findMany({
    where: {
      transcriptError: { not: null },
      transcripts: null,
      transcriptAttempts: { lt: MAX_TRANSCRIPT_ATTEMPTS },
    },
    select: { id: true },
  });

  let retried = 0;
  for (const { id } of rows) {
    // Re-check the cap at update time so two overlapping sweeps can't push a
    // row past it; a no-op (count 0) means it already reached the cap, so skip
    // the enqueue.
    const { count } = await prisma.recording.updateMany({
      where: { id, transcriptAttempts: { lt: MAX_TRANSCRIPT_ATTEMPTS } },
      data: { transcriptAttempts: { increment: 1 } },
    });
    if (count === 0) continue;
    enqueueTranscription(id);
    retried += 1;
  }
  return retried;
}
