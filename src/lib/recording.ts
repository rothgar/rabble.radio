// src/lib/recording.ts
//
// Service helpers for the Recording table (one row per LiveKit egress, i.e.
// one per show). Status values:
//   - "starting" : egress started, file not yet visible in R2/S3
//   - "available": file present, download URL issued
//   - "failed"   : egress could not produce a usable file
//   - "expired"  : past the retention window, object deleted
//
// Podcast publishing: a host can publish an "available" recording as an
// episode. Published recordings are listed in the host's RSS feed
// (/podcast/[handle]/feed.xml), the listener's aggregated "shows I follow"
// feed (/podcast/following/[token]/feed.xml), are fetchable
// through /api/recordings/[id]/audio, and are skipped by the expiry sweep.
// A restricted show's recording can't be published at all, and its audio
// route stays behind the same audience gate as the show itself.

import { prisma } from '@/lib/db';
import { chunk, BIND_CHUNK_SIZE } from '@/lib/bind-limit';
import { SPACE_AUDIENCE } from '@/lib/audience';
import {
  deleteObject,
  getObjectSize,
  getSignedDownloadUrl,
  getStorageConfig,
} from '@/lib/storage';
import { runInBackground } from '@/lib/background';
import { logger } from '@/lib/logger';
import { syncSharedRecordAudioUrl } from '@/lib/recording-pds';
import { retractRecordingLabels } from '@/lib/show-labels';
import { resolvePodcastCustomization, spaceInclude, withTags } from '@/lib/spaces';
import type { Locale } from '@/lib/locale';

export type RecordingStatus = 'starting' | 'available' | 'failed' | 'expired';

/**
 * One entry of a recording's `transcripts` list (issue #1047): a single
 * transcript in one language and format. A recording carries one entry per
 * (language, format) pair it has been rendered in — e.g. the JSON and WebVTT
 * renderings of the same segments.
 */
export interface TranscriptEntry {
  /** BCP-47 language tag of the transcript (e.g. "en", "ja"). */
  lang: string;
  /** https URL (or AT-URI) of the transcript file. */
  uri: string;
  /** MIME type of the file at `uri`, e.g. `application/json` or `text/vtt`. */
  mimeType?: string;
}

export interface RecordingRow {
  id: string;
  spaceId: string;
  egressId: string;
  status: RecordingStatus;
  startedAt: Date;
  endedAt: Date | null;
  expiresAt: Date;
  s3Key: string;
  s3Bucket: string;
  contentType: string;
  sizeBytes: number | null;
  downloadUrl: string | null;
  hostDid: string;
  published: boolean;
  publishedAt: Date | null;
  /** PDS copy status: "pending" | "success" | "failed" | "skipped", or null. */
  pdsUploadStatus: string | null;
  /** CID of the recording's blob on the host's PDS, once uploaded. */
  pdsBlobCid: string | null;
  /** AT URI of the shared `community.lexicon.media.audio.recording` record. */
  pdsSharedRecordUri: string | null;
  /** AT URI of the `radio.rabble.show.recording` sidecar record. */
  pdsRecordUri: string | null;
  pdsUploadError: string | null;
  /**
   * The recording's transcripts (issue #1047): one entry per (language,
   * format) pair it has been rendered in. Empty until transcribed.
   */
  transcripts: TranscriptEntry[];
  /** Last transcription error message, when the transcription failed. */
  transcriptError: string | null;
  /**
   * How many times the transcription-retry backstop (issue #1035) has
   * re-enqueued this recording after a failed attempt.
   */
  transcriptAttempts: number;
  /**
   * 0-3 auto-classified topic slugs (issue #1026), e.g. `["music","gaming"]`.
   * Empty until the recording has been classified.
   */
  topics: string[];
  createdAt: Date;
  updatedAt: Date;
}

export const RECORDING_TTL_DAYS = 30;
const SIGNED_URL_TTL_SECONDS = 300;

/**
 * Build a deterministic S3 object key for a given egress session.
 */
export function buildRecordingKey(roomName: string, startedAt: Date): string {
  const safeRoom = roomName.replace(/[^a-zA-Z0-9._-]/g, '_');
  const ts = startedAt.getTime();
  return `recordings/${safeRoom}-${ts}.mp4`;
}

/**
 * The S3 key of a recording's transcript file (issue #1025): stored next to
 * the audio object it was derived from, so the two lifecycle together.
 */
export function transcriptKeyFor(s3Key: string): string {
  return `${s3Key}.transcript.json`;
}

/**
 * The S3 key of a recording's WebVTT transcript (issue #1047): the VTT
 * rendering of the same segments as the JSON transcript, stored next to it so
 * the two lifecycle together.
 */
export function transcriptVttKeyFor(s3Key: string): string {
  return `${s3Key}.transcript.vtt`;
}

/**
 * Delete a recording's transcript objects (the JSON document and its WebVTT
 * rendering, issue #1047). Best-effort: a missing object is not an error, so a
 * recording that was never transcribed is a no-op.
 */
async function deleteTranscriptObjects(s3Key: string, bucket: string): Promise<void> {
  await deleteObject(transcriptKeyFor(s3Key), bucket).catch(() => false);
  await deleteObject(transcriptVttKeyFor(s3Key), bucket).catch(() => false);
}

/** D1 hands back ISO strings or epoch numbers for DATETIME columns. */
function toDate(value: unknown): Date {
  if (value instanceof Date) return value;
  if (typeof value === 'number') return new Date(value);
  if (typeof value === 'string') return new Date(value);
  return new Date(NaN);
}

function toDateOrNull(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  const d = toDate(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Parse the `topics` column (a JSON array of slugs, or null) into a string
 * array. Tolerant of a missing or malformed value: anything that is not a
 * clean JSON array of strings yields [].
 */
function parseTopics(value: unknown): string[] {
  if (typeof value !== 'string' || value.trim() === '') return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((s): s is string => typeof s === 'string');
  } catch {
    return [];
  }
}

/**
 * Parse the `transcripts` column (a JSON array of {lang, uri, mimeType?}
 * entries, or null) into a typed list. Tolerant of a missing or malformed
 * value: anything that is not a clean JSON array of entries yields [].
 */
function parseTranscripts(value: unknown): TranscriptEntry[] {
  if (typeof value !== 'string' || value.trim() === '') return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is TranscriptEntry =>
        e != null &&
        typeof e === 'object' &&
        typeof (e as TranscriptEntry).lang === 'string' &&
        typeof (e as TranscriptEntry).uri === 'string'
    );
  } catch {
    return [];
  }
}

function rowToRecording(row: Record<string, unknown>): RecordingRow {
  return {
    id: String(row.id),
    spaceId: String(row.spaceId),
    egressId: String(row.egressId),
    status: (row.status as RecordingStatus) ?? 'starting',
    startedAt: toDate(row.startedAt),
    endedAt: toDateOrNull(row.endedAt),
    expiresAt: toDate(row.expiresAt),
    s3Key: String(row.s3Key),
    s3Bucket: String(row.s3Bucket),
    contentType: String(row.contentType ?? 'audio/mpeg'),
    sizeBytes: typeof row.sizeBytes === 'number' ? row.sizeBytes : null,
    downloadUrl: (row.downloadUrl as string | null) ?? null,
    hostDid: String(row.hostDid),
    published: Boolean(row.published),
    publishedAt: toDateOrNull(row.publishedAt),
    pdsUploadStatus: (row.pdsUploadStatus as string | null) ?? null,
    pdsBlobCid: (row.pdsBlobCid as string | null) ?? null,
    pdsSharedRecordUri: (row.pdsSharedRecordUri as string | null) ?? null,
    pdsRecordUri: (row.pdsRecordUri as string | null) ?? null,
    pdsUploadError: (row.pdsUploadError as string | null) ?? null,
    transcripts: parseTranscripts(row.transcripts),
    transcriptError: (row.transcriptError as string | null) ?? null,
    transcriptAttempts: (row.transcriptAttempts as number | undefined) ?? 0,
    topics: parseTopics(row.topics),
    createdAt: toDate(row.createdAt),
    updatedAt: toDate(row.updatedAt),
  };
}

/**
 * Insert a new `Recording` row in the "starting" state. Returns the
 * created row. Throws if a row with the same `egressId` already exists.
 */
export async function createRecording(input: {
  spaceId: string;
  hostDid: string;
  egressId: string;
  s3Key: string;
  s3Bucket?: string;
  expiresAt?: Date;
  contentType?: string;
  now?: Date;
}): Promise<RecordingRow> {
  const now = input.now ?? new Date();
  const expiresAt =
    input.expiresAt ??
    new Date(now.getTime() + RECORDING_TTL_DAYS * 24 * 60 * 60 * 1000);
  const cfg = getStorageConfig();
  const row = await prisma.recording.create({
    data: {
      spaceId: input.spaceId,
      egressId: input.egressId,
      status: 'starting',
      startedAt: now,
      expiresAt,
      s3Key: input.s3Key,
      s3Bucket: input.s3Bucket ?? cfg.bucket,
      contentType: input.contentType ?? 'audio/mpeg',
      hostDid: input.hostDid,
    },
  });
  return rowToRecording(row as unknown as Record<string, unknown>);
}

/**
 * Look up an active (non-expired) recording for a space. Returns `null`
 * when none exists.
 */
export async function findActiveRecordingForSpace(
  spaceId: string
): Promise<RecordingRow | null> {
  const row = await prisma.recording.findFirst({
    where: { spaceId, status: { in: ['starting', 'available'] } },
    orderBy: { startedAt: 'desc' },
  });
  return row ? rowToRecording(row as unknown as Record<string, unknown>) : null;
}

/**
 * Look up the most recent recording for a space regardless of status.
 */
export async function getRecordingForSpace(
  spaceId: string
): Promise<RecordingRow | null> {
  const row = await prisma.recording.findFirst({
    where: { spaceId },
    orderBy: { startedAt: 'desc' },
  });
  return row ? rowToRecording(row as unknown as Record<string, unknown>) : null;
}

export async function getRecordingById(id: string): Promise<RecordingRow | null> {
  const row = await prisma.recording.findUnique({ where: { id } });
  return row ? rowToRecording(row as unknown as Record<string, unknown>) : null;
}

/**
 * Append one active-speaker observation to a recording's timeline (issue
 * #1030): the set of speaker identities that were on air at the moment the
 * report arrived. The server stamps it with its own clock (epoch ms) so the
 * timeline shares a time base with `startedAt` and the transcript segment
 * offsets. Returns the recorded time (epoch ms).
 */
export async function recordSpeakerTimelineEvent(
  recordingId: string,
  speakers: string[],
  now: Date = new Date()
): Promise<number> {
  const timeMs = now.getTime();
  await prisma.speakerTimelineEvent.create({
    data: {
      recordingId,
      timeMs: BigInt(timeMs),
      speakers: JSON.stringify(speakers),
    },
  });
  return timeMs;
}

/**
 * Read a recording's full active-speaker timeline (issue #1030), oldest
 * first. Each entry is the set of speaker identities that were on air from
 * `timeMs` until the next event. Empty when the show captured no timeline.
 */
export async function getSpeakerTimeline(
  recordingId: string
): Promise<Array<{ timeMs: number; speakers: string[] }>> {
  const rows = await prisma.speakerTimelineEvent.findMany({
    where: { recordingId },
    orderBy: { timeMs: 'asc' },
  });
  return rows.map((r) => ({
    timeMs: Number(r.timeMs),
    speakers: parseSpeakerList(r.speakers),
  }));
}

/**
 * Parse the `speakers` column (a JSON array of identities, or null) into a
 * string array. Tolerant of a missing or malformed value: anything that is
 * not a clean JSON array of strings yields [].
 */
function parseSpeakerList(value: unknown): string[] {
  if (typeof value !== 'string' || value.trim() === '') return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((s): s is string => typeof s === 'string' && s.length > 0);
  } catch {
    return [];
  }
}

/** Every recording a host owns, newest first (the account page). */
export async function getRecordingsForHost(hostDid: string): Promise<RecordingRow[]> {
  const rows = await prisma.recording.findMany({
    where: { hostDid },
    orderBy: { startedAt: 'desc' },
  });
  return rows.map((r) => rowToRecording(r as unknown as Record<string, unknown>));
}

export interface PublishedEpisode {
  recording: RecordingRow;
  space: { id: string; title: string; description: string | null; tags: string[] };
}

function rowToPublishedEpisode(
  row: Record<string, unknown> & {
    space: {
      id: string;
      title: string;
      description: string | null;
      tags: Array<{ tag: string } | string>;
    };
  }
): PublishedEpisode {
  const { space, ...rest } = row;
  return {
    recording: rowToRecording(rest),
    space: {
      id: space.id,
      title: space.title,
      description: space.description,
      tags: (space.tags ?? []).map((t) => (typeof t === 'string' ? t : t.tag)),
    },
  };
}

const publishedEpisodeInclude = {
  space: {
    select: { id: true, title: true, description: true, tags: { select: { tag: true } } },
  },
} as const;

/** Published, playable recordings for a host's podcast feed, newest first.
 *  Restricted to `audience: "public"` shows: a restricted show's guests
 *  agreed to speak to that audience, not to a public feed. When `locale` is
 *  given, only shows in that language are included (issue #1004). */
export async function getPublishedEpisodesForHost(
  hostDid: string,
  locale?: Locale
): Promise<PublishedEpisode[]> {
  const rows = await prisma.recording.findMany({
    where: {
      hostDid,
      published: true,
      status: 'available',
      space: { audience: SPACE_AUDIENCE.PUBLIC, ...(locale ? { language: locale } : {}) },
    },
    orderBy: { startedAt: 'desc' },
    include: publishedEpisodeInclude,
  });
  return rows.map((r) => rowToPublishedEpisode(r as unknown as Parameters<typeof rowToPublishedEpisode>[0]));
}

/**
 * One show of a host, rendered as a podcast card: the resolved feed
 * title/description/cover plus how many episodes it has and when its newest
 * one aired. The single source for the host page's per-show cards and the
 * apps' host payload (issue #886).
 */
export interface HostShowPodcast {
  /** The show (space) this card represents. */
  spaceId: string;
  /** Resolved feed <title>: the host's override, else the derived default. */
  title: string;
  /** Resolved feed <description>: override, else the show's, else derived. */
  description: string;
  /** Absolute URL of the cover art (uploaded art, else the generated cover). */
  artUrl: string;
  /** The show's podcast landing page; null when it has no feed of its own. */
  pageUrl: string | null;
  /** Number of published, playable episodes for this show. */
  episodeCount: number;
  /** ISO date of the show's newest published episode. */
  latestAt: string;
}

/**
 * Every show of a host that has at least one published, playable episode, as
 * a podcast card, newest episode first. One card per show: an episode of a
 * show with no feed of its own still counts, so it can't vanish (issue #886).
 */
export async function getHostShowPodcasts(
  hostDid: string,
  origin?: string | null,
  preFetchedEpisodes?: PublishedEpisode[],
  locale?: Locale
): Promise<HostShowPodcast[]> {
  // When the caller didn't prefetch, the episodes are fetched here and so
  // take the locale filter; prefetched episodes are already filtered.
  const episodes =
    preFetchedEpisodes ?? (await getPublishedEpisodesForHost(hostDid, locale));
  if (episodes.length === 0) return [];

  const aggregate = new Map<string, { count: number; latest: Date }>();
  for (const episode of episodes) {
    const entry =
      aggregate.get(episode.space.id) ?? { count: 0, latest: episode.recording.startedAt };
    entry.count += 1;
    if (episode.recording.startedAt > entry.latest) entry.latest = episode.recording.startedAt;
    aggregate.set(episode.space.id, entry);
  }

  const rows = await prisma.space.findMany({
    where: { id: { in: [...aggregate.keys()] } },
    include: spaceInclude,
  });
  const byId = new Map(rows.map((row) => [row.id, withTags(row)]));

  const cards: HostShowPodcast[] = [];
  for (const [spaceId, agg] of aggregate) {
    const space = byId.get(spaceId);
    // A show deleted after its episodes were published can't be linked to.
    if (!space) continue;
    const pod = resolvePodcastCustomization(space, origin ?? null);
    cards.push({
      spaceId,
      title: pod.title,
      description: pod.description,
      artUrl: pod.artUrl,
      pageUrl: pod.pageUrl,
      episodeCount: agg.count,
      latestAt: agg.latest.toISOString(),
    });
  }
  cards.sort((a, b) => b.latestAt.localeCompare(a.latestAt));
  return cards;
}

/** Published, playable recordings for one show's own podcast feed, newest
 *  first. Restricted to `audience: "public"`: a restricted show's own feed
 *  URL is still guessable from its handle and id. When `locale` is given,
 *  the feed is empty unless the show is in that language (issue #1004). */
export async function getPublishedEpisodesForSpace(
  spaceId: string,
  locale?: Locale
): Promise<PublishedEpisode[]> {
  const rows = await prisma.recording.findMany({
    where: {
      spaceId,
      published: true,
      status: 'available',
      space: { audience: SPACE_AUDIENCE.PUBLIC, ...(locale ? { language: locale } : {}) },
    },
    orderBy: { startedAt: 'desc' },
    include: publishedEpisodeInclude,
  });
  return rows.map((r) => rowToPublishedEpisode(r as unknown as Parameters<typeof rowToPublishedEpisode>[0]));
}

/** Caps the aggregated "shows I follow" feed: a listener can follow thousands of hosts. */
const FOLLOWING_FEED_EPISODE_LIMIT = 300;

/**
 * Published, playable recordings across every host in `hostDids`, newest
 * first. Chunked so a listener following more than `BIND_CHUNK_SIZE` hosts
 * (silent Bluesky-follow import has no cap) doesn't cross D1's 98-bind-
 * parameter limit the way host-follows.ts did — each chunk takes
 * its own top `FOLLOWING_FEED_EPISODE_LIMIT`, enough to
 * guarantee the true top `FOLLOWING_FEED_EPISODE_LIMIT` across every chunk
 * survives the merge, then the merged rows are re-sorted and re-capped.
 */
export async function getPublishedEpisodesForFollowedHosts(
  hostDids: string[],
  locale?: Locale
): Promise<PublishedEpisode[]> {
  if (hostDids.length === 0) return [];
  const episodes: PublishedEpisode[] = [];
  for (const batch of chunk(hostDids, BIND_CHUNK_SIZE)) {
    const rows = await prisma.recording.findMany({
      where: {
        hostDid: { in: batch },
        published: true,
        status: 'available',
        space: { audience: SPACE_AUDIENCE.PUBLIC, ...(locale ? { language: locale } : {}) },
      },
      orderBy: { startedAt: 'desc' },
      include: publishedEpisodeInclude,
      take: FOLLOWING_FEED_EPISODE_LIMIT,
    });
    episodes.push(
      ...rows.map((r) => rowToPublishedEpisode(r as unknown as Parameters<typeof rowToPublishedEpisode>[0]))
    );
  }
  episodes.sort((a, b) => b.recording.startedAt.getTime() - a.recording.startedAt.getTime());
  return episodes.slice(0, FOLLOWING_FEED_EPISODE_LIMIT);
}

export interface PodcastHost {
  handle: string;
}

/**
 * Every host with at least one published, playable recording from a public
 * show: drives the sitemap's `/podcast/[handle]/feed.xml`
 * entries. Restricted to `audience: "public"` recordings so the sitemap
 * doesn't advertise a host's feed on the strength of a restricted show's
 * episode — the same invariant `visibleSpacesWhere` already applies to
 * search and the show list (a restricted show "is never surfaced to anyone
 * but its host", `prisma/schema.prisma`'s `Space.audience`). The feed itself
 * now applies the same filter, so this is redundant with it,
 * but kept so a restricted show's feed never appears in the sitemap even if
 * it's briefly empty. `distinct` is on `hostDid`, not the included handle,
 * so a host who has since changed their handle (space.host is the live row,
 * not a snapshot) still lists once under their current one.
 */
export async function getPodcastHosts(locale?: Locale): Promise<PodcastHost[]> {
  const rows = await prisma.recording.findMany({
    where: {
      published: true,
      status: 'available',
      space: { audience: SPACE_AUDIENCE.PUBLIC, ...(locale ? { language: locale } : {}) },
    },
    distinct: ['hostDid'],
    select: { space: { select: { host: { select: { handle: true } } } } },
  });
  return rows.map((r) => ({ handle: r.space.host.handle }));
}

export interface PodcastShow {
  id: string;
  handle: string;
}

/**
 * Every public show with its own enabled podcast feed that actually has a
 * published episode: `podcastFeedEnabled` alone would list a
 * feed that 404s (the route itself also requires the flag, but an empty
 * feed with no episodes isn't worth a sitemap entry either). Excludes a
 * restricted show for the same reason `getPodcastHosts` does.
 */
export async function getSpacesWithOwnPodcastFeeds(locale?: Locale): Promise<PodcastShow[]> {
  const rows = await prisma.space.findMany({
    where: {
      podcastFeedEnabled: true,
      audience: SPACE_AUDIENCE.PUBLIC,
      ...(locale ? { language: locale } : {}),
      recordings: { some: { published: true, status: 'available' } },
    },
    select: { id: true, host: { select: { handle: true } } },
  });
  return rows.map((r) => ({ id: r.id, handle: r.host.handle }));
}

/**
 * Publish or unpublish a recording as a podcast episode. Only "available"
 * recordings can be published; returns null when the row does not exist.
 */
export async function setRecordingPublished(
  id: string,
  published: boolean,
  now: Date = new Date()
): Promise<RecordingRow | null> {
  const current = await getRecordingById(id);
  if (!current) return null;
  if (published && current.status !== 'available') {
    throw new RecordingStateError(
      'not_ready',
      `Recording is in status '${current.status}' and cannot be published.`
    );
  }
  const row = await prisma.recording.update({
    where: { id },
    data: {
      published,
      publishedAt: published ? current.publishedAt ?? now : null,
    },
  });
  const updated = rowToRecording(row as unknown as Record<string, unknown>);
  // Keep the shared PDS record's audioUrl in step with publish state: present
  // while published, removed when unpublished. Best-effort and off the response
  // path — a failed sync must not fail the publish itself.
  if (updated.pdsSharedRecordUri) {
    runInBackground(
      syncSharedRecordAudioUrl(updated, published),
      'pds_audio_url_sync'
    );
  }
  return updated;
}

/**
 * Store the auto-classified topic slugs (issue #1026) on a recording. Stores
 * the slugs as a JSON array so a classified-but-empty result (`[]`) is kept
 * distinct from a never-classified recording (null). Returns the updated row,
 * or null when the recording does not exist.
 */
export async function setRecordingTopics(
  id: string,
  topics: string[]
): Promise<RecordingRow | null> {
  const existing = await getRecordingById(id);
  if (!existing) return null;
  const row = await prisma.recording.update({
    where: { id },
    data: { topics: JSON.stringify(topics) },
  });
  return rowToRecording(row as unknown as Record<string, unknown>);
}

export class RecordingStateError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'RecordingStateError';
    this.code = code;
  }
}

/**
 * Delete one recording: its S3 object (best-effort) and its DB row. A
 * published recording leaves the podcast feed as soon as the row is gone,
 * since the feed queries list `Recording` rows directly. Returns null when
 * the row does not exist.
 *
 * Refuses a `starting` recording: its egress is still running,
 * and track-composite egress only uploads the file once it ends, so
 * deleting now would drop the row out from under a file that lands in the
 * bucket later with nothing pointing at it, while the egress itself keeps
 * recording the room after the row says there's nothing to show for it. The
 * host ends the show first, which stops the egress and moves the recording
 * out of `starting`.
 */
export async function deleteRecording(id: string): Promise<RecordingRow | null> {
  const current = await getRecordingById(id);
  if (!current) return null;
  if (current.status === 'starting') {
    throw new RecordingStateError(
      'in_progress',
      'Recording is still in progress. End the show before deleting it.'
    );
  }
  await deleteObject(current.s3Key, current.s3Bucket).catch(() => false);
  // The transcripts (issue #1025) are derivatives of this object: remove them
  // with the audio so no orphaned transcript outlives its recording.
  await deleteTranscriptObjects(current.s3Key, current.s3Bucket);
  // Capture the show's calendar-event URI BEFORE deleting the row: the
  // retraction below runs after the delete, and a concurrent show delete may
  // remove the space row in between (issue #1068).
  const space = await prisma.space.findUnique({
    where: { id: current.spaceId },
    select: { calendarEventUri: true },
  });
  // Delete the row and read back the row that was actually removed in the
  // same statement: a topic classification can finish after any earlier read,
  // and RETURNING hands back the topics and sidecar URI the row held at the
  // moment of deletion, so the retraction below covers those too (issue
  // #1087). A concurrent show delete cascades Space down to this row, so the
  // row may already be gone; a vanished row is a successful no-op, and the
  // retraction below still runs on the read at the top of this function.
  const [deleted] = await prisma.$queryRaw<Record<string, unknown>[]>`
    DELETE FROM "Recording" WHERE "id" = ${id} RETURNING *
  `;
  const source = deleted ? rowToRecording(deleted) : current;
  // The delete above ran BEFORE the retraction so the retraction's "still
  // carries" checks see the post-delete state: a concurrently-deleted sibling
  // is already gone, so the last delete to run retracts the show record and
  // host-DID rollup instead of both assuming the other will (issue #1057).
  // The calendar event was captured before the delete, since a concurrent
  // show delete may have removed the space row by now. Best-effort: a labeler
  // hiccup never blocks the delete itself.
  await retractRecordingLabels({
    ...source,
    calendarEventUri: space?.calendarEventUri ?? null,
  }).catch((err) => {
    logger.warn('recording.delete.retract_failed', { err, id });
  });
  return current;
}

export interface RecordingObjectRef {
  s3Key: string;
  s3Bucket: string;
}

/**
 * The S3 location of every recording belonging to one show, read before its
 * `Space` row is deleted: `Recording.space` cascades the DB rows
 * (`prisma/schema.prisma`), so this is the last chance to know which
 * objects that cascade is about to orphan.
 */
export async function listRecordingObjectsForSpace(spaceId: string): Promise<RecordingObjectRef[]> {
  const rows = await prisma.recording.findMany({ where: { spaceId } });
  return rows.map((raw) => {
    const row = rowToRecording(raw as unknown as Record<string, unknown>);
    return { s3Key: row.s3Key, s3Bucket: row.s3Bucket };
  });
}

/**
 * Best-effort delete of the given S3 objects. Called *after* the `Space`
 * row that owned them is gone: if that delete fails, nothing here has run
 * yet and no object is lost; if it fails here instead, the objects are
 * merely orphaned (storage cost only), never a DB row pointing at a
 * recording whose file is already gone.
 */
export async function deleteRecordingObjects(refs: RecordingObjectRef[]): Promise<void> {
  for (const { s3Key, s3Bucket } of refs) {
    await deleteObject(s3Key, s3Bucket).catch(() => false);
    // The transcripts (issue #1025) are derivatives of this object: remove
    // them with the audio so a deleted space leaves no orphaned transcript.
    await deleteTranscriptObjects(s3Key, s3Bucket);
  }
}

/**
 * Mark a recording as completed: sets `endedAt`, attempts to populate
 * `sizeBytes` from S3, generates a fresh signed URL, and flips status to
 * `available`.
 */
export async function completeRecording(
  egressId: string,
  options: { endedAt?: Date; sizeBytes?: number | null } = {}
): Promise<RecordingRow | null> {
  const existing = await prisma.recording.findUnique({ where: { egressId } });
  if (!existing) return null;
  const current = rowToRecording(existing as unknown as Record<string, unknown>);
  // Only a `starting` recording can be completed. A redelivered egress_ended
  // webhook (or a concurrent delivery) finds the row already settled and bails
  // before doing any S3 work.
  if (current.status !== 'starting') return null;

  const endedAt = options.endedAt ?? new Date();
  const detectedSize =
    options.sizeBytes !== undefined
      ? options.sizeBytes
      : await getObjectSize(current.s3Key, current.s3Bucket);
  const downloadUrl = await getSignedDownloadUrl(
    current.s3Key,
    SIGNED_URL_TTL_SECONDS,
    current.s3Bucket
  );

  // Claim the finalize atomically: only one concurrent delivery can flip
  // `starting` -> `available`, so the PDS copy / transcription are enqueued
  // exactly once even if the egress_ended webhook is redelivered mid-flight.
  const claim = await prisma.recording.updateMany({
    where: { egressId, status: 'starting' },
    data: {
      status: 'available',
      endedAt,
      sizeBytes: detectedSize ?? null,
      downloadUrl,
    },
  });
  if (claim.count === 0) return null;
  const updated = await prisma.recording.findUnique({ where: { egressId } });
  return updated ? rowToRecording(updated as unknown as Record<string, unknown>) : null;
}

/**
 * Generate a fresh signed URL for an available recording.
 */
export async function refreshSignedUrl(
  recordingId: string
): Promise<RecordingRow | null> {
  const current = await getRecordingById(recordingId);
  if (!current) return null;
  if (current.status !== 'available') return current;

  const downloadUrl = await getSignedDownloadUrl(
    current.s3Key,
    SIGNED_URL_TTL_SECONDS,
    current.s3Bucket
  );
  const updated = await prisma.recording.update({
    where: { id: recordingId },
    data: { downloadUrl },
  });
  return rowToRecording(updated as unknown as Record<string, unknown>);
}

/** A short-lived URL for streaming or downloading the object. */
export async function signedUrlFor(recording: RecordingRow): Promise<string> {
  return getSignedDownloadUrl(recording.s3Key, SIGNED_URL_TTL_SECONDS, recording.s3Bucket);
}

/**
 * Mark a recording as failed.
 */
export async function failRecording(
  egressId: string
): Promise<RecordingRow | null> {
  const result = await prisma.recording.updateMany({
    where: { egressId, status: { not: 'expired' } },
    data: { status: 'failed', endedAt: new Date() },
  });
  if (result.count === 0) return null;
  const row = await prisma.recording.findUnique({ where: { egressId } });
  return row ? rowToRecording(row as unknown as Record<string, unknown>) : null;
}

/**
 * Sweep stale recordings past their expiresAt. Deletes objects
 * (best-effort) and marks rows 'expired'. Published episodes are kept.
 */
export async function expireOldRecordings(
  now: Date = new Date()
): Promise<number> {
  const rows = await prisma.recording.findMany({
    where: {
      expiresAt: { lt: now },
      status: { in: ['starting', 'available'] },
      published: false,
    },
  });
  if (rows.length === 0) return 0;
  for (const raw of rows) {
    const row = rowToRecording(raw as unknown as Record<string, unknown>);
    await deleteObject(row.s3Key, row.s3Bucket).catch(() => false);
    // The transcripts (issue #1025) are derivatives of the audio object: they
    // expire with it.
    await deleteTranscriptObjects(row.s3Key, row.s3Bucket);
    await prisma.recording.update({
      where: { id: row.id },
      data: { status: 'expired', downloadUrl: null },
    });
  }
  return rows.length;
}

/** The newest playable recording per space, for replay buttons. */
export async function getLatestAvailableRecordings(
  spaceIds: string[]
): Promise<Map<string, RecordingRow>> {
  const out = new Map<string, RecordingRow>();
  if (spaceIds.length === 0) return out;
  const rows = await prisma.recording.findMany({
    where: { spaceId: { in: spaceIds }, status: 'available' },
    orderBy: { startedAt: 'desc' },
  });
  for (const raw of rows) {
    const row = rowToRecording(raw as unknown as Record<string, unknown>);
    if (!out.has(row.spaceId)) out.set(row.spaceId, row);
  }
  return out;
}

/**
 * Every playable recording of the given spaces, newest first per space
 * (issue #965): each `available` recording plus every published episode,
 * which outlives the 30-day retention of unpublished ones. Expired rows
 * (past retention, object deleted) are left out: they are neither
 * `available` nor published.
 */
export async function getAvailableRecordingsForSpaces(
  spaceIds: string[]
): Promise<Map<string, RecordingRow[]>> {
  const out = new Map<string, RecordingRow[]>();
  if (spaceIds.length === 0) return out;
  const rows = await prisma.recording.findMany({
    where: {
      spaceId: { in: spaceIds },
      OR: [{ status: 'available' }, { published: true }],
    },
    orderBy: { startedAt: 'desc' },
  });
  for (const raw of rows) {
    const row = rowToRecording(raw as unknown as Record<string, unknown>);
    const list = out.get(row.spaceId) ?? [];
    list.push(row);
    out.set(row.spaceId, list);
  }
  return out;
}

/** Seconds between start and end, when both are known. */
export function recordingDurationSeconds(row: RecordingRow): number | null {
  if (!row.endedAt) return null;
  const ms = row.endedAt.getTime() - row.startedAt.getTime();
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : null;
}

/**
 * Public view of a recording row, safe to send to clients.
 */
export interface PublicRecording {
  id: string;
  spaceId: string;
  status: RecordingStatus;
  startedAt: string;
  endedAt: string | null;
  expiresAt: string;
  sizeBytes: number | null;
  downloadUrl: string | null;
  contentType: string;
  published: boolean;
  publishedAt: string | null;
}

function iso(d: Date): string {
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

export function toPublicRecording(row: RecordingRow): PublicRecording {
  return {
    id: row.id,
    spaceId: row.spaceId,
    status: row.status,
    startedAt: iso(row.startedAt),
    endedAt: row.endedAt ? iso(row.endedAt) : null,
    expiresAt: iso(row.expiresAt),
    sizeBytes: row.sizeBytes,
    downloadUrl: row.downloadUrl,
    contentType: row.contentType,
    published: row.published,
    publishedAt: row.publishedAt ? iso(row.publishedAt) : null,
  };
}
