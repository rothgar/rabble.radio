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
import { emitLabel, isLabelerConfigured } from '@/lib/labeler';
import { showRecordAtUri } from '@/lib/show-records';
import { getTopicSlugsBySpace, parseSlugList } from '@/lib/space-topics';
import { TOPIC_SLUGS } from '@/lib/show-topics';
import { showSavesToPds } from '@/lib/spaces';

const VALID_LABEL_SLUGS: ReadonlySet<string> = new Set(TOPIC_SLUGS);

// The labeler's own subject checks (MAX_SRC_LENGTH, AT_URI_RE and DID_RE, now
// in labeler/src/validation.ts): a subject the labeler would refuse is never
// tracked or emitted. These are the app's copies of the labeler's constants —
// the drift test in tests/labeler/labeler-drift.test.ts fails CI if they
// diverge.
export const MAX_SUBJECT_LENGTH = 256;
export const AT_URI_RE = /^at:\/\/[A-Za-z0-9._~:-]+(?:\/[A-Za-z0-9._~-]+)*\/?$/;
// A DID (did:<method>:<method-specific-id>), e.g. the host's own `did:plc:…`
// account, the subject of the account-level rollup label.
export const DID_RE = /^did:[a-z][a-z0-9+.-]*:[A-Za-z0-9._~:-]+$/;

/**
 * True when `subject` and `value` would pass the labeler's own validation
 * (labeler/src/index.ts `validateCreateLabelBody`): the subject is an AT URI or
 * DID within the length cap, and the value is one of the labeler's published
 * label values. Used to tell a 400 that is the labeler's own validation
 * refusing an invalid label (safe to drop the tracking row) from one that is
 * not (a proxy, a misconfigured LABELER_URL, a tightened labeler), in which
 * case the label may still be live and the row must stay.
 */
export function isLabelerValidSubjectAndValue(
  subject: string,
  value: string
): boolean {
  const subjectOk =
    typeof subject === 'string' &&
    subject.length <= MAX_SUBJECT_LENGTH &&
    (AT_URI_RE.test(subject) || DID_RE.test(subject));
  return subjectOk && VALID_LABEL_SLUGS.has(value);
}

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
    src.startsWith(`at://${hostDid}/`) &&
    src.length <= MAX_SUBJECT_LENGTH &&
    AT_URI_RE.test(src)
  );
}

/**
 * Filter a list of topic slugs down to the labeler's own label values
 * (the same slugs as ALLOWED_LABEL_VALUES in labeler/src/validation.ts),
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

// --- Label state tracking (issue #1067) ------------------------------------
//
// The labeler is append-only and the app previously kept no record of what it
// asked it to issue, so a retraction the labeler rejected or timed out on was
// lost, and a repeated retraction re-issued a negation for a label that was not
// (or no longer was) outstanding. A LabelEmission row per (subject, value)
// records the current state so retractions are issued only for labels that are
// actually outstanding, are retried until the labeler accepts them, and are
// never re-issued for a label that is not currently outstanding.

// Kept low on purpose: each attempt costs up to the labeler's own timeout, and
// the retraction runs inside a user-facing request, so a hung labeler must not
// be able to hold it for long. The "until accepted" guarantee is carried by the
// pendingRetraction state (retried by the next operation), not by piling on
// attempts here.
const MAX_EMIT_ATTEMPTS = 2;
const RETRY_DELAY_MS = 300;

// How many pending retractions one sweep of retryPendingRetractions will drive.
// Each attempt can cost up to the labeler's own timeout, so the cap keeps a
// large backlog from holding a single cron tick open for longer than its
// interval; anything left over is picked up on a later tick.
const MAX_RETRACTIONS_PER_SWEEP = 25;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getLabelState(subject: string, value: string) {
  return prisma.labelEmission.findUnique({
    where: { subject_value: { subject, value } },
  });
}

async function clearLabelState(
  subject: string,
  value: string,
  updatedAt: Date
): Promise<void> {
  // Only delete the row if it is still the one we read. A concurrent positive
  // re-marks the same row outstanding in between, which bumps its updatedAt;
  // deleting unconditionally would drop that live label and leave it
  // unretractable.
  await prisma.labelEmission.deleteMany({
    where: { subject, value, updatedAt },
  });
}

async function markRetractionPending(
  rowId: string,
  markGen: number
): Promise<void> {
  // Guarded on the row's id as well as markGen: a deleted-and-recreated row
  // starts at markGen 0 again, so markGen alone would let a retraction that
  // read the old row mark the new one pending. The id pins the mark to the
  // exact row read; a new positive marked since the read bumps markGen and
  // stays unmarked, while the post-emit touch of a positive already in flight
  // (which only bumps updatedAt) does not undo the mark.
  await prisma.labelEmission.updateMany({
    where: { id: rowId, markGen },
    data: { outstanding: true, pendingRetraction: true },
  });
}

/**
 * Mark one (subject, value) pair as pending retraction, best-effort.
 *
 * This is a durability backstop, not the retraction itself: it lets the cron
 * sweep (retryPendingRetractions) finish a retraction that the in-request path
 * could not complete. It is called the moment a pair is known to need
 * retracting — *before* any further "still carries" read — so that a D1 error
 * in a later read cannot strand the retraction (issue #1097).
 *
 * The mark is pinned to the row's (id, markGen), exactly like
 * {@link markRetractionPending}: a concurrent positive re-emit bumps markGen,
 * so a stale decision can never flag the fresh row it superseded. We read the
 * row first to learn that identity; the read still happens before any "still
 * carries" read, so the #1097 guarantee holds. If the read (or the pinned
 * write) hits a D1 error we fall back to an unguarded (subject, value) mark so
 * the retraction is not stranded — the sweep re-validates the row before it
 * retracts, so the fallback can at worst over-mark, never strand.
 */
async function markPairPendingRetraction(
  subject: string,
  value: string
): Promise<void> {
  try {
    const row = await prisma.labelEmission.findUnique({
      where: { subject_value: { subject, value } },
      select: { id: true, markGen: true },
    });
    if (!row) return; // no row: the label was never emitted, nothing to mark
    await prisma.labelEmission.updateMany({
      where: { id: row.id, markGen: row.markGen },
      data: { pendingRetraction: true },
    });
  } catch (err) {
    // The read (or the pinned write) hit a D1 error. Fall back to an
    // unguarded (subject, value) mark so the retraction is not stranded; the
    // sweep re-reads and re-validates the row before it retracts.
    try {
      await prisma.labelEmission.updateMany({
        where: { subject, value },
        data: { pendingRetraction: true },
      });
    } catch (err2) {
      logger.warn('show_labels.mark_pending_failed', {
        err: err2,
        subject,
        value,
      });
    }
  }
}

/**
 * Mark (subject, value) as an outstanding positive label so it can later be
 * retracted. Called optimistically *before* the positive is emitted, so a label
 * the labeler accepts stays retractable even if our own timeout fires first. A
 * new positive supersedes any in-flight retraction of the same label.
 */
export async function markLabelOutstanding(
  subject: string,
  value: string
): Promise<void> {
  await prisma.labelEmission.upsert({
    where: { subject_value: { subject, value } },
    update: { outstanding: true, pendingRetraction: false, markGen: { increment: 1 } },
    create: { subject, value, outstanding: true, pendingRetraction: false },
  });
}

/**
 * Best-effort wrapper around {@link markLabelOutstanding} used at the emit
 * sites: record the label as outstanding *before* we ask the labeler to issue
 * it, so an accepted positive is always retractable. Returns false (and logs)
 * when the tracking write fails; the caller must then skip the emit so we never
 * create a label we could not later retract.
 */
async function recordOutstanding(
  subject: string,
  value: string
): Promise<boolean> {
  try {
    await markLabelOutstanding(subject, value);
    return true;
  } catch (err) {
    logger.warn('show_labels.track_failed', { err, subject, value });
    return false;
  }
}

/**
 * After an emit, bump the tracking row's updatedAt (so a retraction whose
 * negation crossed this positive does not delete it) or recreate it if a
 * retraction already did, so an accepted positive is never left untracked.
 * pendingRetraction and markGen are left alone, so a retraction that started
 * after this emit's first mark stays pending.
 */
async function touchOutstanding(subject: string, value: string): Promise<void> {
  try {
    const { count } = await prisma.labelEmission.updateMany({
      where: { subject, value },
      data: { outstanding: true, updatedAt: new Date() },
    });
    if (count > 0) return;
    await prisma.labelEmission.create({
      data: { subject, value, outstanding: true, pendingRetraction: false },
    });
  } catch (err) {
    if (await getLabelState(subject, value).catch(() => null)) return;
    logger.warn('show_labels.track_failed', { err, subject, value });
  }
}

/**
 * Issue a negation label for (subject, value), retrying briefly if the labeler
 * could not be reached or answered with an error. Returns 'accepted',
 * 'rejected' when the labeler refused the negation as invalid, or 'failed'.
 */
async function issueRetraction(
  subject: string,
  value: string
): Promise<'accepted' | 'rejected' | 'failed'> {
  for (let attempt = 0; attempt < MAX_EMIT_ATTEMPTS; attempt++) {
    const result = await emitLabel(subject, value, true);
    if (result === 'accepted' || result === 'rejected') return result;
    if (attempt < MAX_EMIT_ATTEMPTS - 1) await sleep(RETRY_DELAY_MS);
  }
  return 'failed';
}

/**
 * Retract one label if it is (or was) outstanding. A label is only retracted
 * when it is currently outstanding or a retraction is already in flight for it;
 * a label that was never emitted, or already fully retracted, is left alone.
 *
 * When the labeler cannot be reached, the label is left marked as pending so a
 * later operation retries it, rather than dropping the retraction. When the
 * labeler refuses the negation (a 400), the row is dropped only if the subject
 * and value are themselves invalid per the labeler's rules — proof the 400 was
 * its own validation and no label can exist. A 400 on a valid subject/value is
 * not a validation refusal (it came from a proxy, a misconfigured LABELER_URL,
 * or a tightened labeler), so the label may still be live and the row is left
 * pending instead. Returns true when there is nothing left to retract for this
 * pair.
 */
export async function retractLabel(subject: string, value: string): Promise<boolean> {
  const state = await getLabelState(subject, value);
  if (!state || (!state.outstanding && !state.pendingRetraction)) {
    return true;
  }
  const result = await issueRetraction(subject, value);
  if (result === 'rejected') {
    // A 400 is only a definitive "no such label" when it is provably the
    // labeler's own validation refusing this subject/value. Re-check them
    // against the labeler's rules: if they are valid, the 400 came from
    // somewhere else (a proxy, a misconfigured LABELER_URL, a tightened
    // labeler) and the label may still be live, so the row must stay pending.
    // Only a subject/value the labeler itself would refuse proves no label
    // exists, so only then is the row safe to drop.
    if (isLabelerValidSubjectAndValue(subject, value)) {
      logger.error('show_labels.rejection_unexpected', { subject, value });
      await markRetractionPending(state.id, state.markGen);
      return false;
    }
    logger.warn('show_labels.retraction_rejected', { subject, value });
    await clearLabelState(subject, value, state.updatedAt);
    return true;
  }
  if (result === 'accepted') {
    // Pass the updatedAt we read so a positive re-marked in between (which
    // bumps it) survives the delete.
    await clearLabelState(subject, value, state.updatedAt);
    return true;
  }
  await markRetractionPending(state.id, state.markGen);
  return false;
}

/**
 * Cron backstop for pending retractions (issue #1077). A retraction the
 * labeler did not accept is left marked `pendingRetraction` by
 * {@link retractLabel}, but nothing re-drives it unless a later request
 * happens to retract the same subject again. For a deleted show or recording
 * no such later request ever comes, so the retraction would otherwise wait
 * forever.
 *
 * This sweep re-drives every pending retraction through {@link retractLabel},
 * which clears the row when the labeler accepts the negation and leaves it
 * pending (for the next tick) when the labeler is still unreachable. Bounded
 * per run (see MAX_RETRACTIONS_PER_SWEEP); the remainder is picked up on later
 * ticks. Returns the number of retractions driven this run.
 */
export async function retryPendingRetractions(): Promise<number> {
  const rows = await prisma.labelEmission.findMany({
    where: { pendingRetraction: true },
    orderBy: { updatedAt: 'asc' },
    take: MAX_RETRACTIONS_PER_SWEEP,
    select: { subject: true, value: true },
  });
  let retried = 0;
  for (const { subject, value } of rows) {
    // Re-read the row rather than trusting the SELECT snapshot: a fresh
    // positive emitted after the SELECT supersedes the pending retraction (it
    // flips pendingRetraction back to false), and retractLabel would happily
    // retract it — it retracts any outstanding label, pending or not. Only
    // re-drive rows that are still pending retractions.
    const current = await prisma.labelEmission.findUnique({
      where: { subject_value: { subject, value } },
    });
    if (!current?.pendingRetraction) continue;
    await retractLabel(subject, value);
    retried += 1;
  }
  return retried;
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
  if (!isLabelerConfigured()) return;
  for (const val of slugsToLabelValues(slugs)) {
    // Record the label as outstanding *before* emitting so that an accepted
    // positive is always tracked and retractable, even if our own timeout fires
    // first or the tracking write is the only thing that survives. If the
    // tracking write fails we skip the emit rather than create a label we
    // could never retract.
    if (await recordOutstanding(src, val)) {
      await emitLabel(src, val);
      await touchOutstanding(src, val);
    }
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
  // With no labeler provisioned no labels can exist, so there is nothing to
  // track; skipping also avoids accumulating tracking rows that could never be
  // retracted (issue #1067).
  if (!isLabelerConfigured()) return;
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
      // Record before emitting (see emitTopicLabelsFor) so an accepted
      // positive is always tracked; skip the emit if the tracking write fails.
      if (await recordOutstanding(src, val)) {
        if ((await emitLabel(src, val)) === 'accepted') emitted += 1;
        await touchOutstanding(src, val);
      }
    }
  }
  // The host's own DID carries a rollup of the show's topics (issue #1057), so
  // the account is discoverable by topic too. It is a DID, not a record URI, so
  // it bypasses isHostRecordUri; it is trusted because it is the host's own DID
  // from our own database, never a PDS reply.
  for (const val of values) {
    expected += 1;
    if (await recordOutstanding(hostDid, val)) {
      if ((await emitLabel(hostDid, val)) === 'accepted') emitted += 1;
      await touchOutstanding(hostDid, val);
    }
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
 * Union two collected retractions, de-duplicating values and subjects. Either
 * may be null (a no-op collect); the result is null only when both are.
 */
export function mergeShowRetractions(
  a: ShowRetractions | null,
  b: ShowRetractions | null
): ShowRetractions | null {
  if (!a) return b;
  if (!b) return a;
  return {
    values: [...new Set([...a.values, ...b.values])],
    subjects: [...new Set([...a.subjects, ...b.subjects])],
  };
}

/**
 * Delete the show's recording rows and return a retraction built from the
 * topics and sidecar URIs the rows held at the moment of deletion (issue
 * #1095). A topic classification can finish between any earlier read and the
 * space-row delete, so only the rows' state at deletion time — read back in
 * the same statement via RETURNING — reflects what the cascade is about to
 * remove.
 *
 * Must be called *before* the space row is deleted: the calendar-event URI is
 * read from the space row here, and the recording rows are removed by this
 * call, so the caller's subsequent space-row delete finds nothing left to
 * cascade. Returns null when there is nothing to retract.
 */
export async function deleteShowRecordingsAndCollectRetractions(
  hostDid: string,
  spaceId: string
): Promise<ShowRetractions | null> {
  // Read the calendar-event URI before the caller deletes the space row.
  const space = await prisma.space.findUnique({
    where: { id: spaceId },
    select: { calendarEventUri: true },
  });

  const rows = await prisma.$queryRaw<
    { topics: string | null; pdsRecordUri: string | null }[]
  >`DELETE FROM "Recording" WHERE "spaceId" = ${spaceId} RETURNING "topics", "pdsRecordUri"`;

  const subjects = new Set<string>([showRecordAtUri(hostDid, spaceId)]);
  if (space?.calendarEventUri) subjects.add(space.calendarEventUri);
  const values = new Set<string>();
  for (const row of rows) {
    for (const slug of parseSlugList(row.topics)) values.add(slug);
    if (row.pdsRecordUri) subjects.add(row.pdsRecordUri);
  }
  const labelValues = slugsToLabelValues([...values]);
  if (labelValues.length === 0) return null;
  return { values: labelValues, subjects: [...subjects] };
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

  // Mark each pair pending the moment it is known, before any further D1 read
  // (issue #1097): a D1 error in a later read must not strand an already-decided
  // retraction. The record subjects need no read to decide, so they are marked
  // first; the host-DID rollup is marked as soon as its "still carries" check
  // resolves.
  const pairs: Array<{ subject: string; value: string }> = [];
  for (const val of values) {
    for (const src of subjects) {
      if (!isHostRecordUri(src, hostDid)) {
        log.warn('show_labels.skip_foreign_subject', { src, hostDid });
        continue;
      }
      await markPairPendingRetraction(src, val);
      pairs.push({ subject: src, value: val });
    }
    // Retract the host's DID rollup only when no other show of the host still
    // carries the topic (issue #1057). A failed "still carries" read must not
    // drop the retraction: fail safe to retracting rather than stranding it.
    let stillCarries = true;
    try {
      stillCarries = await hostStillCarriesTopic(hostDid, val, spaceId);
    } catch (err) {
      log.warn('show_labels.rollup_check_failed', { err, value: val });
      stillCarries = false;
    }
    if (!stillCarries) {
      await markPairPendingRetraction(hostDid, val);
      pairs.push({ subject: hostDid, value: val });
    }
  }

  for (const { subject, value } of pairs) {
    await retractLabel(subject, value);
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
 * Re-read the show and retract any of the labels just emitted that are no
 * longer valid. An emit loop runs for up to a labeler round-trip per label, so
 * a restriction, topic exclusion, or delete that lands mid-emit is invisible to
 * it: the labels it mints after that change's own retraction would otherwise
 * stay live on a show that is no longer public.
 *
 * `emittedSubjects` are the record AT URIs the emit just labelled (the show
 * record and, when present, its calendar event and recording sidecar). They are
 * passed in rather than re-read, because a concurrent delete may have removed
 * the space and recording rows by the time this runs — the caller's copy is
 * then the only reliable one. The host's DID rollup is retracted too, under the
 * same "no other show carries the topic" rule as a normal retraction.
 *
 * Best-effort: a failure is logged, never thrown, so it can never break the
 * caller.
 */
export async function retractStaleTopicLabels(
  hostDid: string,
  spaceId: string,
  emittedSlugs: readonly string[],
  emittedSubjects: readonly string[]
): Promise<void> {
  if (emittedSlugs.length === 0 || emittedSubjects.length === 0) return;
  try {
    const fresh = await prisma.space.findUnique({ where: { id: spaceId } });
    // A deleted show no longer saves to a PDS either, so a missing row is
    // treated like a restricted one: everything just emitted is stale.
    const stillSaves = fresh ? showSavesToPds(fresh) : false;
    const excluded = new Set(parseSlugList(fresh?.excludedTopics ?? null));
    const stale = emittedSlugs.filter(
      (slug) => !stillSaves || excluded.has(slug)
    );
    if (stale.length === 0) return;
    await applyShowRetractions(hostDid, spaceId, {
      values: stale,
      subjects: [...emittedSubjects],
    });
  } catch (err) {
    logger.warn('show_labels.stale_retract_failed', {
      err,
      spaceId,
      slugs: emittedSlugs,
    });
  }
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

  // Mark each pair pending the moment it is known, before any further D1 read
  // (issue #1097): a D1 error in a later read must not strand an already-decided
  // retraction. The sidecar needs no read to decide, so it is marked first; the
  // show-level subjects and the host-DID rollup are marked as soon as their
  // "still carries" checks resolve (or fail).
  const pairs: Array<{ subject: string; value: string }> = [];
  for (const val of values) {
    // The recording's own sidecar is always retracted: it is this recording's
    // own label, independent of any other recording, and needs no read to
    // decide, so it is marked first.
    if (pdsRecordUri && isHostRecordUri(pdsRecordUri, hostDid)) {
      await markPairPendingRetraction(pdsRecordUri, val);
      pairs.push({ subject: pdsRecordUri, value: val });
    }
    // The show-level subjects and the host-DID rollup are retracted only when
    // no other recording of the show still carries the topic. A failed "still
    // carries" read must not drop the retraction: fail safe to retracting
    // rather than stranding it.
    let anotherCarries = false;
    try {
      anotherCarries = await anotherRecordingInSpaceCarriesTopic(
        spaceId,
        recordingId,
        val
      );
    } catch (err) {
      log.warn('recording_labels.carries_check_failed', { err, value: val });
    }
    if (anotherCarries) continue;
    for (const src of showSubjects) {
      if (isHostRecordUri(src, hostDid)) {
        await markPairPendingRetraction(src, val);
        pairs.push({ subject: src, value: val });
      }
    }
    let stillCarries = true;
    try {
      stillCarries = await hostStillCarriesTopic(hostDid, val, spaceId);
    } catch (err) {
      log.warn('recording_labels.rollup_check_failed', { err, value: val });
      stillCarries = false;
    }
    if (!stillCarries) {
      await markPairPendingRetraction(hostDid, val);
      pairs.push({ subject: hostDid, value: val });
    }
  }

  for (const { subject, value } of pairs) {
    await retractLabel(subject, value);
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
