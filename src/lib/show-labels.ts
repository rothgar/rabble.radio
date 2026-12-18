// src/lib/show-labels.ts
//
// Emit and retract a show's topic labels (issue #1028, retraction #1057).
// Each topic is labelled on the show's PDS records and on the host's own DID
// (the account-level rollup). Labels go through the Rabble labeler
// (issue #1027), which signs and stores them; see src/lib/labeler.ts.
//
// Every record subject we hand the labeler must be a record in the host's own
// repo (an AT URI of the form at://<hostDid>/...). The labeler signs labels
// permanently, so we never label a subject we did not construct or verify: a
// hostile PDS could otherwise answer a createRecord call with a foreign URI and
// have a permanent label minted on someone else's record. The host's own DID is
// the one subject that is not a record URI; it is trusted because it comes from
// our own database, not a PDS reply.

import { prisma } from '@/lib/db';
import { SPACE_AUDIENCE } from '@/lib/audience';
import { logger } from '@/lib/logger';
import { emitLabel } from '@/lib/labeler';
import { showRecordAtUri } from '@/lib/show-records';
import { getTopicSlugsBySpace, parseSlugList } from '@/lib/space-topics';
import { TOPIC_SLUGS } from '@/lib/show-topics';

const VALID_LABEL_SLUGS: ReadonlySet<string> = new Set(TOPIC_SLUGS);

/**
 * True when `src` is an AT URI inside the given host's own repo
 * (`at://<hostDid>/...`). The trailing slash in the prefix keeps a host's
 * prefix from matching a longer DID that merely shares it as a prefix.
 * Anything else — a bare DID, or a URI in someone else's repo — is refused as
 * a label subject.
 */
export function isHostRecordUri(src: string, hostDid: string): boolean {
  return (
    typeof src === 'string' &&
    hostDid !== '' &&
    src.startsWith(`at://${hostDid}/`)
  );
}

/**
 * Filter a list of topic slugs down to the labeler's own label values
 * (the same slugs as ALLOWED_LABEL_VALUES in labeler/src/index.ts),
 * de-duplicated. Anything not a real topic slug is dropped.
 */
function slugsToLabelValues(slugs: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const slug of slugs) {
    if (VALID_LABEL_SLUGS.has(slug) && !seen.has(slug)) {
      seen.add(slug);
      out.push(slug);
    }
  }
  return out;
}

/**
 * Emit one label per topic on a single AT URI, but only if that URI is a
 * record in the host's own repo. Best-effort: emitLabel never throws, so this
 * never does either.
 */
export async function emitTopicLabelsFor(
  src: string,
  slugs: readonly string[],
  hostDid: string
): Promise<void> {
  if (!isHostRecordUri(src, hostDid)) {
    logger.warn('show_labels.skip_foreign_subject', { src, hostDid });
    return;
  }
  for (const val of slugsToLabelValues(slugs)) {
    await emitLabel(src, val);
  }
}

export interface ShowTopicLabelsInput {
  /** The show host's DID — every label subject must live in this repo. */
  hostDid: string;
  spaceId: string;
  /** The show's topic slugs (already validated against the category list). */
  slugs: readonly string[];
  /**
   * AT URI of the show's `community.lexicon.calendar.event` record, when the
   * show has one (only scheduled shows do).
   */
  calendarEventUri?: string | null;
  /** AT URI of the show's `radio.rabble.show.recording` sidecar, if written. */
  sidecarUri?: string | null;
}

/**
 * Emit a show's topic labels on its records:
 *
 * - the show's `radio.rabble.show` record,
 * - its calendar event, when the show has one, and
 * - its recording sidecar, when one has been written.
 *
 * Only records inside the host's own repo are labelled; any subject outside it
 * is skipped and logged (a hostile PDS could otherwise get a permanent label
 * minted on a foreign record). Best-effort throughout: a label that cannot be
 * emitted is logged and skipped, never thrown.
 */
export async function emitShowTopicLabels(
  input: ShowTopicLabelsInput
): Promise<void> {
  const { hostDid, spaceId, slugs } = input;
  const values = slugsToLabelValues(slugs);
  if (values.length === 0) return;

  // De-duplicated: a hostile PDS could otherwise report the same URI for two
  // of these (e.g. the calendar event and the show record) and mint a
  // duplicate label.
  const srcs = [
    ...new Set([
      showRecordAtUri(hostDid, spaceId),
      ...(input.calendarEventUri ? [input.calendarEventUri] : []),
      ...(input.sidecarUri ? [input.sidecarUri] : []),
    ]),
  ];

  const log = logger.child({ spaceId, hostDid, slugs: slugs.join(',') });
  let emitted = 0;
  let expected = 0;
  for (const src of srcs) {
    if (!isHostRecordUri(src, hostDid)) {
      log.warn('show_labels.skip_foreign_subject', { src, hostDid });
      continue;
    }
    for (const val of values) {
      expected += 1;
      if (await emitLabel(src, val)) emitted += 1;
    }
  }
  // The host's own DID carries a rollup of the show's topics (issue #1057), so
  // the account is discoverable by topic too. It is a DID, not a record URI, so
  // it bypasses isHostRecordUri; it is trusted because it is the host's own DID
  // from our own database, never a PDS reply.
  for (const val of values) {
    expected += 1;
    if (await emitLabel(hostDid, val)) emitted += 1;
  }
  log.info('show_labels.emitted', { emitted, expected });
}

/**
 * The subjects and topic slugs a show's labels were emitted on, read without
 * emitting anything.
 */
export interface ShowRetractions {
  values: string[];
  subjects: string[];
}

/**
 * Read (without emitting) the subjects and topic slugs a show's labels were
 * emitted on. Returns null when the show has no topics to retract.
 *
 * Must be called *before* the space row is deleted: the show's recordings
 * (and hence its topics and sidecar URIs) cascade-delete with it, so this is
 * the last chance to read them.
 */
export async function collectShowRetractions(
  hostDid: string,
  spaceId: string,
  slugs?: readonly string[]
): Promise<ShowRetractions | null> {
  const values = slugs
    ? slugsToLabelValues(slugs)
    : await getShowTopicSlugs(spaceId);
  if (values.length === 0) return null;

  const space = await prisma.space.findUnique({ where: { id: spaceId } });
  const subjects = new Set<string>([showRecordAtUri(hostDid, spaceId)]);
  if (space?.calendarEventUri) subjects.add(space.calendarEventUri);
  const recordings = await prisma.recording.findMany({
    where: { spaceId },
    select: { pdsRecordUri: true },
  });
  for (const rec of recordings) {
    if (rec.pdsRecordUri) subjects.add(rec.pdsRecordUri);
  }
  return { values, subjects: [...subjects] };
}

/**
 * Issue the negation labels for a collected retraction, retracting the host's
 * DID rollup only when no other show of the host still carries the topic.
 *
 * When retracting a deleted show, call this *after* the space row is deleted so
 * the rollup check below sees the post-delete state: a concurrently-deleted
 * sibling show is then already gone, so the last delete to run retracts the
 * rollup instead of both deletes assuming the other will (issue #1057).
 */
export async function applyShowRetractions(
  hostDid: string,
  spaceId: string,
  { values, subjects }: ShowRetractions
): Promise<void> {
  const log = logger.child({ spaceId, hostDid, slugs: values.join(',') });
  for (const val of values) {
    for (const src of subjects) {
      if (!isHostRecordUri(src, hostDid)) {
        log.warn('show_labels.skip_foreign_subject', { src, hostDid });
        continue;
      }
      await emitLabel(src, val, true);
    }
    // Retract the host's DID rollup only when no other show of the host still
    // carries the topic; otherwise the label must stay up (issue #1057).
    if (!(await hostStillCarriesTopic(hostDid, val, spaceId))) {
      await emitLabel(hostDid, val, true);
    }
  }
  log.info('show_labels.retracted', { slugs: values.length });
}

/**
 * Retract a show's topic labels (issue #1057): issue a negation label for each
 * of the show's records, and for the host's DID rollup too when no other show
 * of the host still carries the topic.
 *
 * `slugs` names the topics to retract. When omitted, every topic the show's
 * recordings were ever classified with is retracted — the right default when a
 * show's audience is restricted or a topic is excluded, since then none of its
 * labels should survive. Best-effort: emitLabel never throws, so this never
 * does.
 *
 * Use this when the space row is *not* being deleted (audience restriction,
 * topic exclusion). When the show is being deleted, collect and apply in two
 * steps around the delete instead (see {@link collectShowRetractions} and
 * {@link applyShowRetractions}).
 */
export async function retractShowTopicLabels(
  hostDid: string,
  spaceId: string,
  slugs?: readonly string[]
): Promise<void> {
  const collected = await collectShowRetractions(hostDid, spaceId, slugs);
  if (!collected) return;
  await applyShowRetractions(hostDid, spaceId, collected);
}

/**
 * Retract the topic labels a single recording contributed (issue #1057): its
 * own sidecar always, plus the show record, calendar event and host-DID
 * rollup when no other recording of the show — and no other show of the host —
 * still carries the topic.
 *
 * Call this *after* the recording row is deleted: the "still carries" checks
 * below must see the post-delete state so the last deleter to run retracts the
 * shared show and host-DID labels. Topics, sidecar URI and calendar-event URI
 * all come from the caller, captured *before* the delete: a concurrent show
 * delete may have removed the space row by the time this runs, so it must not
 * be read here (issue #1068). Best-effort: emitLabel never throws, so this
 * never does either.
 */
export async function retractRecordingLabels(recording: {
  id: string;
  spaceId: string;
  hostDid: string;
  pdsRecordUri: string | null;
  topics: readonly string[];
  /**
   * The show's calendar-event AT URI, read from the space row before the
   * recording row was deleted (the space row may be gone by now). Required:
   * a retraction that did not capture it has no business running.
   */
  calendarEventUri: string | null;
}): Promise<void> {
  const values = slugsToLabelValues(recording.topics);
  if (values.length === 0) return;

  const { id: recordingId, spaceId, hostDid, pdsRecordUri, calendarEventUri } =
    recording;
  const log = logger.child({
    spaceId,
    hostDid,
    recordingId,
    slugs: values.join(','),
  });

  // The calendar event is labelled with the show's topics too, so it is
  // retracted alongside the show record when the last carrier goes away.
  const showSubjects = [
    showRecordAtUri(hostDid, spaceId),
    ...(calendarEventUri ? [calendarEventUri] : []),
  ];

  for (const val of values) {
    // The recording's own sidecar is always retracted: it is this recording's
    // own label, independent of any other recording.
    if (pdsRecordUri && isHostRecordUri(pdsRecordUri, hostDid)) {
      await emitLabel(pdsRecordUri, val, true);
    }
    // The show-level subjects (show record, calendar event) and the host-DID
    // rollup are retracted only when no other recording of the show still
    // carries the topic.
    if (await anotherRecordingInSpaceCarriesTopic(spaceId, recordingId, val)) {
      continue;
    }
    for (const src of showSubjects) {
      if (isHostRecordUri(src, hostDid)) {
        await emitLabel(src, val, true);
      }
    }
    if (!(await hostStillCarriesTopic(hostDid, val, spaceId))) {
      await emitLabel(hostDid, val, true);
    }
  }
  log.info('recording_labels.retracted', { slugs: values.length });
}

/**
 * True when some OTHER recording in the same space (i.e. not the one being
 * deleted) is classified with `slug`.
 */
async function anotherRecordingInSpaceCarriesTopic(
  spaceId: string,
  excludeRecordingId: string,
  slug: string
): Promise<boolean> {
  const recordings = await prisma.recording.findMany({
    where: { spaceId, id: { not: excludeRecordingId } },
    select: { topics: true },
  });
  return recordings.some((rec) => parseSlugList(rec.topics).includes(slug));
}

/**
 * Every topic slug a show's recordings were classified with (issue #1057). The
 * union across recordings, de-duplicated and restricted to real topic slugs.
 */
async function getShowTopicSlugs(spaceId: string): Promise<string[]> {
  const bySpace = await getTopicSlugsBySpace([spaceId]);
  return slugsToLabelValues(bySpace.get(spaceId) ?? []);
}

/**
 * True when some OTHER public show of this host still carries `slug`: a public
 * show (other than `excludeSpaceId`) that does not exclude the slug and has a
 * recording classified with it. Decides whether the host's DID rollup label for
 * the slug can be retracted (issue #1057).
 */
async function hostStillCarriesTopic(
  hostDid: string,
  slug: string,
  excludeSpaceId: string
): Promise<boolean> {
  const spaces = await prisma.space.findMany({
    where: {
      hostId: hostDid,
      audience: SPACE_AUDIENCE.PUBLIC,
      id: { not: excludeSpaceId },
    },
    include: { recordings: { select: { topics: true } } },
  });
  return spaces.some((space) => {
    const excluded = new Set(parseSlugList(space.excludedTopics));
    if (excluded.has(slug)) return false;
    return space.recordings.some((rec) =>
      parseSlugList(rec.topics).includes(slug)
    );
  });
}
