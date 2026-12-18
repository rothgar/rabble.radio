// src/lib/labeler.ts
//
// Client for the Rabble atproto labeler (labeler/) and the classify-and-emit
// flow that hands a show's classified topics to it (issue #1037).
//
// The labeler is a separate Worker (labeler/README.md) that issues atproto
// labels through POST /admin/labels, gated by a shared admin token. This app
// needs two pieces of configuration to use it:
//   - LABELER_URL         (var):    the labeler's public base URL
//   - LABELER_ADMIN_TOKEN (secret): the labeler's LABELER_ADMIN_TOKEN
// When either is missing the labeler is simply skipped, so the app can be
// deployed before the labeler is provisioned.

import { logger } from '@/lib/logger';
import { categoryForSlug, classifyShowTopics } from '@/lib/show-topics';
import { setRecordingTopics, type RecordingRow } from '@/lib/recording';
import { showRecordAtUri } from '@/lib/show-records';

/** The slice of a Space this flow needs (structural, no Prisma import). */
export interface ShowSpaceLike {
  id: string;
  hostId: string;
  title: string;
  description: string | null;
  calendarEventUri?: string | null;
}

/**
 * POST one label to the labeler's admin endpoint. Returns true when the
 * labeler accepted it. Never throws: a misconfigured or unreachable labeler
 * must never break the caller's flow.
 */
export async function emitLabel(src: string, val: string): Promise<boolean> {
  const base = process.env.LABELER_URL?.trim();
  const token = process.env.LABELER_ADMIN_TOKEN?.trim();
  if (!base || !token) {
    logger.debug('labeler.skip_not_configured', { src, val });
    return false;
  }
  // The bearer token mints permanent labels, so it must never cross the wire
  // unencrypted: a misconfigured (e.g. http://) LABELER_URL is treated like a
  // misconfigured labeler, not a reason to send it in the clear.
  if (!base.startsWith('https://')) {
    logger.warn('labeler.skip_insecure_url', { src, val, url: base });
    return false;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(`${base.replace(/\/+$/, '')}/admin/labels`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ src, val }),
      signal: controller.signal,
    });
    if (!res.ok) {
      logger.warn('labeler.emit_rejected', { src, val, status: res.status });
      return false;
    }
    return true;
  } catch (err) {
    logger.warn('labeler.emit_failed', { src, val, err });
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Emit one label per (record URI x topic) pair. Each topic slug is mapped
 * back to its category name (the label value the labeler accepts); slugs
 * without a category are skipped. Failures are logged, never thrown.
 */
export async function emitShowTopicLabels(
  uris: string[],
  topics: string[]
): Promise<void> {
  const values = topics
    .map((slug) => categoryForSlug(slug))
    .filter((v): v is string => v !== null);
  if (uris.length === 0 || values.length === 0) return;
  const pairs = uris.flatMap((uri) => values.map((val) => ({ uri, val })));
  await Promise.allSettled(pairs.map(({ uri, val }) => emitLabel(uri, val)));
}

/**
 * Classify a show's transcript, store the resulting topics on the recording,
 * and hand them to the labeler (issue #1037).
 *
 * The label targets are every one of the show's PDS records known at this
 * moment: the show record (always derivable), the calendar event and the
 * PDS-copy records when they exist. The PDS URIs come from the row as
 * returned by setRecordingTopics, so a PDS copy that finished while the
 * transcription was running is picked up too.
 */
export async function classifyAndEmitTopics(
  recording: RecordingRow,
  space: ShowSpaceLike,
  transcriptText: string
): Promise<void> {
  const topics = await classifyShowTopics({
    transcript: transcriptText,
    title: space.title,
    description: space.description,
  });

  const updated = await setRecordingTopics(recording.id, topics);
  if (!updated || topics.length === 0) return;

  const uris = [
    showRecordAtUri(space.hostId, space.id),
    space.calendarEventUri ?? null,
    updated.pdsSharedRecordUri,
    updated.pdsRecordUri,
  ].filter((u): u is string => Boolean(u && u.trim()));

  await emitShowTopicLabels([...new Set(uris)], topics);
}
