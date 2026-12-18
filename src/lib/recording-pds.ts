// src/lib/recording-pds.ts
//
// Copies a finished recording to the show owner's PDS and writes two records
// under the same record key (a TID):
//
//   - community.lexicon.media.audio.recording  (the shared audio record)
//   - radio.rabble.show.recording              (rabble's sidecar)
//
// The audio is streamed straight from the object store to the PDS — it is never
// buffered whole in memory, so a long recording cannot blow the Workers isolate
// memory limit. The copy is only made for shows whose audience is unrestricted
// (see showSavesToPds, issue #939): a restricted show's audio must not be
// copied to a PDS where anyone with the owner's DID and the blob CID could
// retrieve it.
//
// The shared record's NSID and field mapping live here in one place so that a
// rename after the forum review of the community lexicon is a one-line change.
// rabble does not publish the community.lexicon.* lexicons itself; the draft
// schema is kept in lexicons/ for tests.

import { GetObjectCommand } from '@aws-sdk/client-s3';
import type { Agent } from '@atproto/api';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import { logger } from '@/lib/logger';
import { getStorageClient } from '@/lib/storage';
import { getSpaceById, defaultPublicOrigin, showSavesToPds } from '@/lib/spaces';
import { listAcceptedCoHosts } from '@/lib/cohosts';
import { isRestrictedAudience } from '@/lib/audience';
import { prisma } from '@/lib/db';
import { agentForDid } from '@/lib/atproto';
import { showRecordAtUri } from '@/lib/show-records';
import { getRecordingById } from '@/lib/recording';
import type { RecordingRow, TranscriptEntry } from '@/lib/recording';
import { parseSlugList } from '@/lib/space-topics';
import {
  emitTopicLabelsFor,
  retractRecordingLabels,
  retractStaleTopicLabels,
} from '@/lib/show-labels';

// The single source of truth for the two record namespaces written here. If the
// shared record is renamed after forum review, change it here (and in the
// lexicons/ draft) — nothing else needs to move.
export const SHARED_AUDIO_RECORD_NSID = 'community.lexicon.media.audio.recording';
export const RECORDING_SIDECAR_NSID = 'radio.rabble.show.recording';

/** The content type the recording blob is uploaded to the PDS as. */
const UPLOAD_CONTENT_TYPE = 'audio/mp4';

// --- TID generation ---------------------------------------------------------
// Mirrors @atproto/common-web's TID: a 13-char, time-ordered, base32
// ("s32") identifier. Reimplemented here rather than imported so this module
// does not depend on a transitive package.

const S32_CHARSET = '234567abcdefghijklmnopqrstuvwxyz';

function s32Encode(value: number): string {
  let out = '';
  let i = value;
  while (i) {
    const c = i % 32;
    i = Math.floor(i / 32);
    out = S32_CHARSET.charAt(c) + out;
  }
  return out;
}

let tidCounter = 0;
let lastTidMs = 0;

/**
 * Generate a fresh, valid ATProto TID to use as the shared record key. Time-
 * ordered and unique enough for record keys; the bottom bits add a per-process
 * counter and a random clock id so same-millisecond calls never collide.
 */
export function nextTid(): string {
  const now = Date.now();
  const time = Math.max(now, lastTidMs);
  if (time === lastTidMs) tidCounter += 1;
  lastTidMs = time;
  const timestamp = time * 1000 + tidCounter;
  const clockId = Math.floor(Math.random() * 32);
  return `${s32Encode(timestamp)}${s32Encode(clockId).padStart(2, '2')}`;
}

// --- Record builders --------------------------------------------------------

export interface Contributor {
  displayName: string;
  did: string;
  role: string;
}

export interface SharedAudioRecordInput {
  title: string;
  /** CID of the audio blob as stored on the PDS. */
  audioCid: string;
  /** Present only while the recording is a published episode. */
  audioUrl?: string;
  /** The recording's transcripts, one entry per (language, format) pair. */
  transcripts?: TranscriptEntry[];
  durationSeconds?: number | null;
  contributors: Contributor[];
  /** ISO datetime the recording started. */
  recordedAt: string;
  /** ISO datetime the recording was first published, if it is published. */
  publishedAt?: string | null;
  createdAt: string;
}

/**
 * Build the `community.lexicon.media.audio.recording` record. Exported for
 * tests and for the publish/unpublish audioUrl updates.
 */
export function buildSharedAudioRecord(
  input: SharedAudioRecordInput
): Record<string, unknown> {
  const record: Record<string, unknown> = {
    $type: SHARED_AUDIO_RECORD_NSID,
    title: input.title,
    audio: { $link: input.audioCid },
    recordedAt: input.recordedAt,
    createdAt: input.createdAt,
  };
  if (input.audioUrl) record.audioUrl = input.audioUrl;
  if (input.transcripts && input.transcripts.length > 0) {
    record.transcripts = input.transcripts;
  }
  if (input.durationSeconds != null) record.durationSeconds = input.durationSeconds;
  if (input.contributors.length > 0) record.contributors = input.contributors;
  if (input.publishedAt) record.publishedAt = input.publishedAt;
  return record;
}

export interface RecordingSidecarInput {
  /** AT URI of the shared audio record this sidecar points at. */
  recordingUri: string;
  spaceId: string;
  createdAt: string;
  /** AT URI of the show's `radio.rabble.show` record, when known. */
  showUri?: string;
}

/** Build the `radio.rabble.show.recording` sidecar record. */
export function buildRecordingSidecar(
  input: RecordingSidecarInput
): Record<string, unknown> {
  const record: Record<string, unknown> = {
    $type: RECORDING_SIDECAR_NSID,
    recording: input.recordingUri,
    spaceId: input.spaceId,
    createdAt: input.createdAt,
  };
  if (input.showUri) record.show = input.showUri;
  return record;
}

/** The stable, public URL a PDS copy streams from while the record is live. */
export function recordingAudioUrl(recordingId: string): string {
  return `${defaultPublicOrigin()}/api/recordings/${recordingId}/audio?src=pds`;
}

// --- Streaming read of the recording from the object store ------------------

/**
 * Open the recording's object and return it as a Web ReadableStream, so it can
 * be piped straight to the PDS without buffering the whole file. Handles both
 * the Web ReadableStream and the Node Readable the AWS SDK may hand back
 * depending on the runtime.
 */
async function openRecordingStream(
  recording: RecordingRow
): Promise<ReadableStream<Uint8Array>> {
  const client = getStorageClient();
  const res = await client.send(
    new GetObjectCommand({ Bucket: recording.s3Bucket, Key: recording.s3Key })
  );
  const body: unknown = res.Body;
  if (!body) throw new Error(`No body for S3 object ${recording.s3Key}`);
  if (body instanceof ReadableStream) {
    return body as ReadableStream<Uint8Array>;
  }
  // AWS SDK in a Node-compat runtime returns a Node Readable for the body;
  // duck-type it rather than importing Readable's type, since the SDK's own
  // Body union (Readable | ReadableStream | Blob) doesn't narrow cleanly.
  if (
    body &&
    typeof body === 'object' &&
    typeof (body as { pipe?: unknown }).pipe === 'function'
  ) {
    const { Readable } = await import('node:stream');
    return Readable.toWeb(body as InstanceType<typeof Readable>) as unknown as ReadableStream<Uint8Array>;
  }
  throw new Error('Unsupported S3 object body type for streaming upload.');
}

// --- Orchestration ----------------------------------------------------------

interface PdsStatusUpdate {
  status: 'success' | 'failed' | 'skipped';
  blobCid?: string;
  sharedRecordUri?: string;
  recordUri?: string;
  error?: string;
}

async function writePdsStatus(
  recordingId: string,
  update: PdsStatusUpdate
): Promise<void> {
  await prisma.recording.update({
    where: { id: recordingId },
    data: {
      pdsUploadStatus: update.status,
      ...(update.blobCid !== undefined ? { pdsBlobCid: update.blobCid } : {}),
      ...(update.sharedRecordUri !== undefined
        ? { pdsSharedRecordUri: update.sharedRecordUri }
        : {}),
      ...(update.recordUri !== undefined ? { pdsRecordUri: update.recordUri } : {}),
      pdsUploadError: update.error ?? null,
    },
  });
}

async function buildContributors(
  ownerDid: string,
  ownerDisplayName: string,
  spaceId: string
): Promise<Contributor[]> {
  const contributors: Contributor[] = [
    { displayName: ownerDisplayName, did: ownerDid, role: 'host' },
  ];
  const coHosts = await listAcceptedCoHosts(spaceId).catch(() => []);
  for (const coHost of coHosts) {
    contributors.push({
      displayName: coHost.handle ?? coHost.did,
      did: coHost.did,
      role: 'host',
    });
  }
  return contributors;
}

/**
 * Copy a finished recording to the show owner's PDS and write the shared audio
 * record plus the rabble sidecar under a shared TID. Safe to call for any
 * recording: it no-ops (with a logged reason) when the show does not save to a
 * PDS, the recording is over the PDS's blob limit, or the owner has no usable
 * session. Never throws — a failed copy must not break the caller.
 */
export async function copyRecordingToPds(recording: RecordingRow): Promise<void> {
  const log = logger.child({ recordingId: recording.id });

  // A recording that already has a copy is left untouched (idempotent).
  if (recording.pdsUploadStatus === 'success') return;

  const space = await getSpaceById(recording.spaceId);
  if (!space) {
    log.warn('recording_pds.no_space', { spaceId: recording.spaceId });
    return;
  }

  // Re-check the audience now, at copy time: it may have changed since the
  // show ended, and a restricted show must never be copied to a PDS.
  if (!showSavesToPds(space)) {
    // Only a restricted audience is a meaningful "skip" to record; the other
    // ineligibilities (uploads disabled site-wide, no owner) are silent no-ops.
    if (space.hostId && isRestrictedAudience(space.audience)) {
      await writePdsStatus(recording.id, {
        status: 'skipped',
        error: 'show audience is restricted',
      });
    }
    log.info('recording_pds.skip_not_eligible', {
      spaceId: space.id,
      audience: space.audience,
    });
    return;
  }

  const ownerDid = space.hostId;
  let agent: Agent;
  try {
    agent = await agentForDid(ownerDid);
  } catch (err) {
    log.warn('recording_pds.no_owner_session', { ownerDid, err });
    await writePdsStatus(recording.id, {
      status: 'failed',
      error: 'no owner OAuth session available',
    });
    return;
  }

  // Size gate: skip (not fail) when the recording exceeds the PDS blob limit.
  let blobLimit: number | undefined;
  try {
    const { data: serverInfo } = await agent.com.atproto.server.describeServer();
    blobLimit = serverInfo.blobUploadLimit;
  } catch (err) {
    log.warn('recording_pds.describe_failed', { err });
  }
  if (
    blobLimit != null &&
    recording.sizeBytes != null &&
    recording.sizeBytes > blobLimit
  ) {
    log.info('recording_pds.skip_too_large', {
      sizeBytes: recording.sizeBytes,
      limit: blobLimit,
    });
    await writePdsStatus(recording.id, {
      status: 'skipped',
      error: `recording ${recording.sizeBytes}B exceeds blob limit ${blobLimit}B`,
    });
    return;
  }

  // Stream the object straight to the PDS without buffering it whole.
  let blobCid: string;
  try {
    const stream = await openRecordingStream(recording);
    const { data } = await agent.com.atproto.repo.uploadBlob(
      stream as unknown as Uint8Array,
      { encoding: UPLOAD_CONTENT_TYPE }
    );
    blobCid = data.blob.ref.toString();
  } catch (err) {
    log.error('recording_pds.upload_failed', { err });
    await writePdsStatus(recording.id, {
      status: 'failed',
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  // Write the two records under one shared TID.
  const tid = nextTid();
  const nowIso = new Date().toISOString();
  const contributors = await buildContributors(
    ownerDid,
    space.host.displayName ?? space.host.handle,
    recording.spaceId
  );

  const sharedRecord = buildSharedAudioRecord({
    title: space.title,
    audioCid: blobCid,
    audioUrl: recording.published ? recordingAudioUrl(recording.id) : undefined,
    // The transcripts (issue #1047) may have been stored before the PDS copy
    // ran; carry them onto the shared record when they already exist.
    transcripts: recording.transcripts,
    durationSeconds: durationSecondsOf(recording),
    contributors,
    recordedAt: recording.startedAt.toISOString(),
    publishedAt: recording.publishedAt ? recording.publishedAt.toISOString() : undefined,
    createdAt: nowIso,
  });

  try {
    // The shared record's AT URI is fixed by the repo, collection and record
    // key we chose, so build it here rather than trusting the PDS's reply: a
    // hostile PDS could otherwise point it at a foreign repo, which the later
    // audio/transcript syncs would then write into with that repo's own
    // session.
    const sharedUri = `at://${ownerDid}/${SHARED_AUDIO_RECORD_NSID}/${tid}`;
    await agent.com.atproto.repo.createRecord({
      repo: ownerDid,
      collection: SHARED_AUDIO_RECORD_NSID,
      rkey: tid,
      record: sharedRecord,
    });

    const sidecar = buildRecordingSidecar({
      recordingUri: sharedUri,
      spaceId: recording.spaceId,
      createdAt: nowIso,
      showUri: showRecordAtUri(space.hostId, space.id),
    });
    // The sidecar's AT URI is fixed by the repo, collection and record key we
    // chose, so build it here rather than trusting the PDS's reply: a hostile
    // PDS could otherwise answer with a foreign URI and have a permanent label
    // minted on someone else's record.
    const sidecarUri = `at://${ownerDid}/${RECORDING_SIDECAR_NSID}/${tid}`;
    await agent.com.atproto.repo.createRecord({
      repo: ownerDid,
      collection: RECORDING_SIDECAR_NSID,
      rkey: tid,
      record: sidecar,
    });

    await writePdsStatus(recording.id, {
      status: 'success',
      blobCid,
      sharedRecordUri: sharedUri,
      recordUri: sidecarUri,
    });

    // The sidecar can outlive the show's topic classification: when the topics
    // are already known, label it now; otherwise the classification step labels
    // it later. The blob upload above can outlast the show's state, so re-read
    // the show and the row before emitting: a show that was restricted (or
    // given new topic exclusions) while we copied must not be labelled, and we
    // label the row's current topics, not the snapshot we started from.
    // Best-effort and isolated from the record writes above: a failure here
    // must not taint a copy that already succeeded (writePdsStatus recorded
    // 'success' above), which the idempotency guard at the top relies on.
    try {
      const freshSpace = await getSpaceById(recording.spaceId);
      if (freshSpace && showSavesToPds(freshSpace)) {
        const fresh = await getRecordingById(recording.id);
        // The recording may have been deleted while the copy ran. If the fresh
        // read finds no row, skip rather than labelling from the (now stale)
        // snapshot we started from: a deleted recording's labels would have
        // nothing to anchor to and nothing left to retract them.
        if (fresh) {
          const excluded = new Set(parseSlugList(freshSpace.excludedTopics ?? null));
          const topicSlugs = fresh.topics.filter((slug) => !excluded.has(slug));
          if (topicSlugs.length > 0) {
            await emitTopicLabelsFor(sidecarUri, topicSlugs, ownerDid);
            // The emit can outlast a restriction, exclusion, or delete that
            // lands mid-emit, so re-read the show and retract anything that
            // went stale while we were still emitting. Only this recording's
            // sidecar was labelled here, so it is the only subject to retract.
            await retractStaleTopicLabels(ownerDid, recording.spaceId, topicSlugs, [
              sidecarUri,
            ]);
            // retractStaleTopicLabels re-reads only the show, so a recording
            // deleted mid-emit would otherwise leave its just-emitted sidecar
            // label live. Re-read the row and, if it is gone, retract through
            // the recording-aware path.
            const stillThere = await getRecordingById(recording.id);
            if (!stillThere) {
              await retractRecordingLabels({
                id: recording.id,
                spaceId: recording.spaceId,
                hostDid: ownerDid,
                pdsRecordUri: sidecarUri,
                topics: topicSlugs,
                calendarEventUri: freshSpace.calendarEventUri ?? null,
              });
            }
          }
        }
      }
    } catch (err) {
      log.warn('recording_pds.label_failed', { err });
    }

    log.info('recording_pds.copied', {
      blobCid,
      sharedUri,
      sidecarUri,
    });
  } catch (err) {
    log.error('recording_pds.record_failed', { err });
    await writePdsStatus(recording.id, {
      status: 'failed',
      blobCid,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Resolve the shared-record target for a recording, refusing any stored URI
 * that is not bound to the show's own host repo and the shared-audio
 * collection. The stored URI was written by an earlier code path that trusted
 * the PDS's answer, so it is untrusted input: before it is used to pick an
 * OAuth session and drive a putRecord it must be re-validated against the
 * show's host (the same host binding the label code applies). A URI naming any
 * other repo or collection is refused, so a stored value can never steer a
 * write at a repo we do not own.
 */
async function resolveSharedRecordTarget(
  recording: RecordingRow,
  uri: string
): Promise<[string, string, string] | null> {
  const parsed = parseAtUri(uri);
  if (!parsed) return null;
  const [repo, collection] = parsed;
  if (collection !== SHARED_AUDIO_RECORD_NSID) {
    logger.warn('recording_pds.stored_uri_refused', {
      recordingId: recording.id,
      reason: 'foreign_collection',
      collection,
    });
    return null;
  }
  const space = await getSpaceById(recording.spaceId).catch(() => null);
  if (!space || space.hostId !== repo) {
    logger.warn('recording_pds.stored_uri_refused', {
      recordingId: recording.id,
      reason: 'foreign_repo',
      repo,
      hostId: space ? space.hostId : null,
    });
    return null;
  }
  return parsed;
}

/**
 * Add (publish) or remove (unpublish) the `audioUrl` on a recording's shared
 * record, when a PDS copy exists. Best-effort: a failure here must never break
 * the publish/unpublish action itself.
 */
export async function syncSharedRecordAudioUrl(
  recording: RecordingRow,
  published: boolean
): Promise<void> {
  if (!recording.pdsSharedRecordUri) return;

  const target = await resolveSharedRecordTarget(
    recording,
    recording.pdsSharedRecordUri
  );
  if (!target) return;
  const [repo, collection, rkey] = target;

  try {
    const agent = await agentForDid(repo);
    const { data } = await agent.com.atproto.repo.getRecord({
      repo,
      collection,
      rkey,
    });
    const record: Record<string, unknown> = {
      $type: collection,
      ...(data.value as Record<string, unknown>),
    };
    if (published) {
      record.audioUrl = recordingAudioUrl(recording.id);
    } else {
      delete record.audioUrl;
    }
    await agent.com.atproto.repo.putRecord({
      repo,
      collection,
      rkey,
      record,
    });
  } catch (err) {
    logger.warn('recording_pds.audio_url_sync_failed', {
      recordingId: recording.id,
      published,
      err,
    });
  }
}

/**
 * Merge a recording's transcript entries into its shared record, when one
 * exists (issue #1047). Entries already present (matched by uri) are not
 * duplicated, so a later transcript — e.g. a translation — is appended without
 * touching the rest. Best-effort: a failure here must never break the
 * transcription flow itself.
 */
export async function syncSharedRecordTranscripts(
  recording: RecordingRow,
  entries: TranscriptEntry[]
): Promise<void> {
  if (!recording.pdsSharedRecordUri || entries.length === 0) return;

  const target = await resolveSharedRecordTarget(
    recording,
    recording.pdsSharedRecordUri
  );
  if (!target) return;
  const [repo, collection, rkey] = target;

  try {
    const agent = await agentForDid(repo);
    const { data } = await agent.com.atproto.repo.getRecord({
      repo,
      collection,
      rkey,
    });
    const record: Record<string, unknown> = {
      $type: collection,
      ...(data.value as Record<string, unknown>),
    };
    const existing: TranscriptEntry[] = Array.isArray(record.transcripts)
      ? (record.transcripts as TranscriptEntry[])
      : [];
    const known = new Set(existing.map((t) => t.uri));
    record.transcripts = [...existing, ...entries.filter((e) => !known.has(e.uri))];
    await agent.com.atproto.repo.putRecord({
      repo,
      collection,
      rkey,
      record,
    });
  } catch (err) {
    logger.warn('recording_pds.transcripts_sync_failed', {
      recordingId: recording.id,
      err,
    });
  }
}

/** Split an AT URI (`at://<repo>/<collection>/<rkey>`) into its parts. */
function parseAtUri(
  uri: string
): [string, string, string] | null {
  if (!uri.startsWith('at://')) return null;
  const parts = uri.slice('at://'.length).split('/');
  if (parts.length < 3) return null;
  return [parts[0], parts[1], parts[parts.length - 1]];
}

function durationSecondsOf(recording: RecordingRow): number | null {
  if (!recording.endedAt) return null;
  const ms = recording.endedAt.getTime() - recording.startedAt.getTime();
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : null;
}

// --- Enqueueing the copy ----------------------------------------------------

/**
 * Hand a finished recording to the PDS-copy queue, which runs the copy in a
 * background consumer rather than inside the end-of-show request (the upload
 * streams a potentially large file and must not hold the caller's isolate).
 * A no-op outside a Workers runtime (tests, `next dev`), where the queue
 * binding is absent.
 */
export function enqueuePdsCopy(recordingId: string): void {
  try {
    const { env } = getCloudflareContext();
    const queue = (
      env as { PDS_COPY_QUEUE?: { send(msg: { recordingId: string }): Promise<void> } }
    ).PDS_COPY_QUEUE;
    if (queue) void queue.send({ recordingId });
  } catch {
    // No Workers context (tests, `next dev`): nothing to enqueue.
  }
}

/**
 * Enqueue a PDS copy only when the show is currently eligible (unrestricted
 * audience, an owner, uploads enabled). The copy re-checks eligibility when it
 * actually runs, so a show whose audience tightens after enqueue is still
 * skipped there — this is just an early filter to keep ineligible shows out of
 * the queue.
 */
export async function enqueuePdsCopyIfEligible(recording: RecordingRow): Promise<void> {
  const space = await getSpaceById(recording.spaceId).catch(() => null);
  if (space && showSavesToPds(space)) enqueuePdsCopy(recording.id);
}
