// src/lib/spaces.ts
//
// Service functions for the Space model. All Prisma access for spaces goes
// through here so the API routes and server components stay thin.

import { prisma } from '@/lib/db';
import { getRoomParticipantSummary, roomNameForSpace } from '@/lib/livekit';
import { normalizeTags } from '@/lib/tags';
import { endShowSession } from '@/lib/metrics';
import { isSystemHost, SYSTEM_HOST_AVATAR_URL, SYSTEM_HOST_DID } from '@/lib/system-host';
import { getTopicLabelsBySpace } from '@/lib/space-topics';
import { SPACE_AUDIENCE, isRestrictedAudience } from '@/lib/audience';
import { tipsEnabled } from '@/lib/payments';
import type { Locale } from '@/lib/locale';
import type { PlanBadge } from '@/lib/plans';
import type { PublicHost, PublicReplay, PublicSpace, ShowInviteEntry } from '@/types';

// Local model shapes that mirror the Prisma schema. We define them by hand so
// the service module compiles even when the generated Prisma client is not
// available in the build environment (CI / typecheck without engine fetch).
export interface SpaceModel {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  hostId: string;
  isLive: boolean;
  /** Bumped by every isLive flip (setSpaceLive); see src/lib/live.ts#endLiveShow (issue #557). */
  liveGeneration: number;
  scheduledAt: Date | null;
  expiresAt: Date | null;
  emptySince: Date | null;
  status: string;
  listenerCount: number;
  speakerCount: number;
  reactionCount: number;
  /** Running count of share taps, cumulative for the life of the show (issue #458). */
  shareCount: number;
  likeCount: number;
  sessionCount: number;
  totalListeners: number;
  hostedSeconds: number;
  lastLiveAt: Date | null;
  /** Pre-show music mood id (src/lib/music.ts), null for silence. */
  musicMood?: string | null;
  /** True while music sits on stage; false once removed while on air. Ignored off air. */
  musicOnStage?: boolean;
  /** True once the host has turned this show into its own podcast feed. */
  podcastFeedEnabled: boolean;
  /** Unused: mirrors a DB column nothing reads or writes anymore — the
   *  PDS-copy decision is computed by showSavesToPds() instead (issue #939). */
  saveToPds: boolean;
  /** Host's override for the feed's <title>; null means derive it (issue #857). */
  podcastTitle?: string | null;
  /** Host's override for the feed's <description>; null means derive it. */
  podcastDescription?: string | null;
  /** R2 key of the uploaded album art, or null for the generated cover. */
  podcastArtKey?: string | null;
  podcastArtWidth?: number | null;
  podcastArtHeight?: number | null;
  /** True for the auto-titled default show from an untitled "Start a show". */
  isDefaultTitled: boolean;
  /** AT URI of the published `community.lexicon.calendar.event` record, null if none. */
  calendarEventUri?: string | null;
  calendarEventCid?: string | null;
  /** Set once the popular-show watcher has posted for this show; null until then. */
  announcedAt?: Date | null;
  /** Failed announce-post attempts for this show. */
  announceAttempts?: number;
  /** "public" (default), "followers", "following" or "invited" (issue #331). */
  audience: string;
  /** The show's language (a SUPPORTED_LOCALES value); lists filter on it (issue #1004). */
  language: string;
  /** Topic slugs the host removed from this show (issue #1029): a JSON array
   *  of slugs, or null when nothing has been removed. */
  excludedTopics?: string | null;
  /**
   * Non-null only for the automatic suggested placeholders (issue #1006):
   * the source key that produced the show (e.g. "bsky:<topicId>").
   */
  suggestedSource: string | null;
  tags: string[];
  createdAt: Date;
  updatedAt: Date;
}

export interface HostUser {
  id: string;
  did: string;
  handle: string;
  displayName: string | null;
  avatarUrl: string | null;
  /** Set on this host's first verified Stripe tip (issue #260); null until then. */
  firstTipAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type SpaceWithHost = SpaceModel & {
  host: HostUser;
};

/** Prisma include that fetches the host and the tag rows for a space. */
export const spaceInclude = { host: true, tags: { select: { tag: true } } } as const;

/** Flatten the SpaceTag join rows into the `tags: string[]` the app uses. */
export function withTags<T extends { tags?: Array<{ tag: string } | string> }>(
  row: T
): Omit<T, 'tags'> & { tags: string[] } {
  const { tags, ...rest } = row;
  return { ...rest, tags: (tags ?? []).map((t) => (typeof t === 'string' ? t : t.tag)) };
}

export interface CreateSpaceInput {
  title: string;
  description?: string | null;
  hostId: string;
  /** Up to 3 category tags (validated against the YouTube category list). */
  tags?: string[];
  /**
   * Optional ISO string or Date for when the space is scheduled to go live.
   * If null/undefined the space is "active" immediately and gets a 24h
   * `expiresAt`. If set and in the future, the space starts as "scheduled"
   * and `expiresAt` is left null until after the scheduled time passes.
   */
  scheduledAt?: Date | string | null;
  /**
   * True when `title` is the auto-generated default ("Start a show" with no
   * title typed), so `findDefaultHostedSpace` can find this row later no
   * matter how the host's handle or display name changes afterward.
   */
  isDefaultTitled?: boolean;
  /**
   * Who may join (issue #331): "public" (default), "followers", "following"
   * or "invited". A restricted show cannot carry a future `scheduledAt`
   * (checked by the route, not here).
   */
  audience?: string;
  /**
   * The show's language (a SUPPORTED_LOCALES value). Set from the creator's
   * locale at creation; defaults to the default locale when omitted (issue
   * #1004). The route validates it is a supported locale.
   */
  language?: Locale;
  /**
   * Marks an automatic suggested placeholder (issue #1006) with the source
   * key that produced it (e.g. "bsky:<topicId>"). Null/undefined for regular
   * shows and admin-created hostless placeholders.
   */
  suggestedSource?: string;
  /**
   * Override the TTL used to compute `expiresAt`. The suggested-placeholder
   * cron passes its own 60-minute window; everything else keeps the
   * system-host/empty-room defaults.
   */
  ttlMs?: number;
}

export interface CreateSpaceOptions {
  /** Override slug generation; primarily for tests. */
  slugFactory?: () => string;
  /** Override "now" for tests. */
  now?: () => Date;
}

const SUFFIX_LENGTH = 8;

/** Status constants used by the scheduling feature. */
export const SPACE_STATUS = {
  SCHEDULED: 'scheduled',
  ACTIVE: 'active',
  LIVE: 'live',
  ENDED: 'ended',
  EXPIRED: 'expired',
} as const;
export type SpaceStatus = (typeof SPACE_STATUS)[keyof typeof SPACE_STATUS];

/** How long an empty room stays around before the occupancy sweep expires it. */
export const EMPTY_SPACE_TTL_MS = 10 * 60 * 1000;

/**
 * Hard upper bound for how long an active space can stay around before the
 * fallback sweep expires it, regardless of occupancy. Kept much larger than
 * EMPTY_SPACE_TTL_MS so occupancy is the primary expiry driver.
 */
export const ACTIVE_SPACE_TTL_MS = 24 * 60 * 60 * 1000;

/** Visibility window for a scheduled space (show for ~1h after start). */
export const SCHEDULED_VISIBILITY_WINDOW_MS = 60 * 60 * 1000;

/** Skip recently-created rows when running the expiration sweep. */
export const EXPIRATION_GRACE_MS = 5 * 60 * 1000;

/**
 * A show the occupancy sweep has not managed to read for this long is
 * expired anyway. Every successful LiveKit reading writes the row, so only a
 * sweep that keeps failing (LiveKit unreachable, bad credentials) lets a row
 * go untouched this long; without this a `live` show would stay live
 * forever, since the hard TTL above covers only `active` ones.
 */
export const UNREADABLE_SPACE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * How long a hostless placeholder (issue #265, the reserved system host in
 * src/lib/system-host.ts) stays around: from creation if nobody ever claims
 * it, or from going live if a claimer does, after which it ends like any
 * other show. Replaces EMPTY_SPACE_TTL_MS/ACTIVE_SPACE_TTL_MS for a space
 * while it's still system-hosted — it is exempt from the 10-minute empty
 * room rule (expireStaleSpaces enforces this TTL directly instead).
 */
export const SYSTEM_HOST_SPACE_TTL_MS = 2 * 60 * 60 * 1000;

/**
 * How long an automatic suggested placeholder (issue #1006) stays open
 * before the suggestion cron ends it and creates a replacement. Shorter
 * than SYSTEM_HOST_SPACE_TTL_MS on purpose: suggested shows rotate hourly,
 * while a hostless placeholder an admin created by hand keeps the 2-hour
 * cap above.
 */
export const SUGGESTED_PLACEHOLDER_TTL_MS = 60 * 60 * 1000;

/**
 * Generate a short, URL-safe random suffix (base36) for slug uniqueness.
 */
export function generateSlugSuffix(length: number = SUFFIX_LENGTH): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let suffix = '';
  for (const byte of bytes) {
    suffix += (byte % 36).toString(36);
    if (suffix.length >= length) break;
  }
  return suffix.slice(0, length);
}

/**
 * Generate a URL-safe slug for a space. The suffix is a short random string so
 * the result is globally unique without an extra database round-trip.
 *
 * If `title` is provided, the slug is `<slugified-title>-<suffix>`; otherwise
 * the slug is just `<suffix>`.
 */
export function buildSpaceSlug(title: string, suffix?: string): string {
  const tail = suffix ?? generateSlugSuffix();
  const slugified = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slugified ? `${slugified}-${tail}` : tail;
}

/**
 * Normalize a `scheduledAt` input (Date, ISO string, or null/undefined) into
 * either a valid Date or null. Throws if the value is the wrong type or
 * unparseable.
 */
function normalizeScheduledAt(
  value: Date | string | null | undefined
): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new Error('scheduledAt is not a valid date.');
    }
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const d = new Date(trimmed);
    if (Number.isNaN(d.getTime())) {
      throw new Error('scheduledAt is not a valid ISO date string.');
    }
    return d;
  }
  throw new Error('scheduledAt must be a Date, ISO string, or null.');
}

/**
 * Create a new Space row. Throws if the host does not exist or if the slug
 * generator collides (callers should retry with a different suffix).
 */
export async function createSpace(
  input: CreateSpaceInput,
  options: CreateSpaceOptions = {}
): Promise<SpaceWithHost> {
  const title = input.title.trim();
  if (!title) {
    throw new Error('Title is required.');
  }

  const host = await prisma.user.findUnique({
    where: { did: input.hostId },
    select: { did: true },
  });
  if (!host) {
    throw new Error(`Host user not found: ${input.hostId}`);
  }

  const slugFactory = options.slugFactory ?? (() => buildSpaceSlug(title));
  const slug = slugFactory();

  const description =
    input.description && input.description.trim().length > 0
      ? input.description.trim()
      : null;

  const tags = normalizeTags(input.tags);

  const now = (options.now ?? (() => new Date()))();
  const scheduledAt = normalizeScheduledAt(input.scheduledAt);

  const isFutureSchedule =
    scheduledAt !== null && scheduledAt.getTime() > now.getTime();

  const status: SpaceStatus = isFutureSchedule
    ? SPACE_STATUS.SCHEDULED
    : SPACE_STATUS.ACTIVE;

  // For immediate spaces, the room starts empty, so start the empty
  // countdown now (it expires EMPTY_SPACE_TTL_MS later if nobody joins) —
  // SYSTEM_HOST_SPACE_TTL_MS instead for a hostless placeholder, which is
  // exempt from that 10-minute rule (expireStaleSpaces enforces this TTL
  // directly rather than via occupancy).
  // expiresAt is a hard upper-bound fallback for the sweep.
  // For scheduled spaces, leave expiresAt/emptySince null until they go live.
  // An automatic suggested placeholder (issue #1006) passes its own shorter
  // TTL so the cron's 60-minute expiry is also the row's hard cap.
  const ttlMs =
    input.ttlMs ??
    (isSystemHost(input.hostId) ? SYSTEM_HOST_SPACE_TTL_MS : EMPTY_SPACE_TTL_MS);
  const expiresAt = isFutureSchedule
    ? null
    : new Date(now.getTime() + ttlMs);
  const emptySince = isFutureSchedule ? null : now;

  const row = await prisma.space.create({
    data: {
      slug,
      title,
      description,
      tags: { create: tags.map((tag) => ({ tag })) },
      hostId: input.hostId,
      scheduledAt,
      expiresAt,
      emptySince,
      status,
      isDefaultTitled: input.isDefaultTitled ?? false,
      audience: input.audience ?? SPACE_AUDIENCE.PUBLIC,
      // The show's language: the creator's locale, resolved by the route
      // (issue #1004). Falls back to the schema default when omitted.
      language: input.language,
      // Non-null only for automatic suggested placeholders (issue #1006).
      suggestedSource: input.suggestedSource ?? null,
    },
    include: spaceInclude,
  });
  return withTags(row);
}

export interface UpdateSpaceInput {
  title?: string;
  description?: string | null;
  tags?: string[];
  musicMood?: string | null;
  /** Host only: move music on/off the stage without changing the mood. */
  musicOnStage?: boolean;
  podcastFeedEnabled?: boolean;
  /** Host's override for the feed's <title>; null/empty clears it (issue #857). */
  podcastTitle?: string | null;
  /** Host's override for the feed's <description>; null/empty clears it. */
  podcastDescription?: string | null;
  /** Who may join (issue #331): "public", "followers", "following" or "invited". */
  audience?: string;
}

/**
 * Edit a station's title, description and tags. Hosts do this from inside
 * the room after an instant "Start a show", so every field is optional and
 * only the supplied ones change. Tags are replaced as a set.
 */
export async function updateSpace(
  id: string,
  input: UpdateSpaceInput
): Promise<SpaceWithHost> {
  const data: Record<string, unknown> = {};
  if (input.title !== undefined) {
    const title = input.title.trim();
    if (!title) throw new Error('Title is required.');
    data.title = title;
    // A host-supplied title is never the auto-generated default, even if it
    // happens to read the same, so it stops matching findDefaultHostedSpace.
    data.isDefaultTitled = false;
  }
  if (input.description !== undefined) {
    const description = input.description?.trim() ?? '';
    data.description = description.length > 0 ? description : null;
  }
  if (input.tags !== undefined) {
    const tags = normalizeTags(input.tags);
    data.tags = { deleteMany: {}, create: tags.map((tag) => ({ tag })) };
  }
  if (input.musicMood !== undefined) {
    data.musicMood = input.musicMood;
    // Picking (or clearing) a mood is the host deciding what music is on
    // stage right now, so it always lands on stage; a caller who also wants
    // to move it straight to the audience passes musicOnStage explicitly,
    // handled below.
    data.musicOnStage = true;
  }
  if (input.musicOnStage !== undefined) {
    data.musicOnStage = input.musicOnStage;
  }
  if (input.podcastFeedEnabled !== undefined) {
    data.podcastFeedEnabled = input.podcastFeedEnabled;
  }
  if (input.podcastTitle !== undefined) {
    // An empty/whitespace override is the same as no override: fall back to
    // the derived title rather than storing an empty string.
    const title = input.podcastTitle?.trim() ?? '';
    data.podcastTitle = title.length > 0 ? title : null;
  }
  if (input.podcastDescription !== undefined) {
    const description = input.podcastDescription?.trim() ?? '';
    data.podcastDescription = description.length > 0 ? description : null;
  }
  if (input.audience !== undefined) {
    data.audience = input.audience;
  }
  const row = await prisma.space.update({
    where: { id },
    data,
    include: spaceInclude,
  });
  return withTags(row);
}

/**
 * Store (or clear) the uri/cid of the `community.lexicon.calendar.event`
 * record published for a scheduled space, so a later update can target the
 * same record.
 */
export async function setCalendarEvent(
  id: string,
  event: { uri: string; cid: string | null } | null
): Promise<SpaceWithHost> {
  const row = await prisma.space.update({
    where: { id },
    data: {
      calendarEventUri: event?.uri ?? null,
      calendarEventCid: event?.cid ?? null,
    },
    include: spaceInclude,
  });
  return withTags(row);
}

/**
 * Every station a user hosts, regardless of status, most recently live
 * first (never-live stations fall back to creation time). Used by the
 * account page. Includes shows the user co-hosts (an accepted ShowHost
 * row), not just owns (issue #682).
 */
export async function getHostedSpaces(hostDid: string): Promise<SpaceWithHost[]> {
  const rows = await prisma.space.findMany({
    where: {
      OR: [
        { hostId: hostDid },
        { coHosts: { some: { did: hostDid, status: 'accepted' } } },
      ],
    },
    orderBy: [{ lastLiveAt: 'desc' }, { createdAt: 'desc' }],
    include: spaceInclude,
  });
  return rows.map(withTags);
}

/**
 * The show a host's untitled "Start a show" lands in: their existing
 * auto-titled default show, if they have one. Scheduled rows are skipped so
 * a planned show keeps its date. Null when the host has never started one.
 *
 * Looks up the `isDefaultTitled` marker directly rather than recomputing and
 * matching the rendered title, so this keeps finding the same show after the
 * host's handle or Bluesky display name changes (issue #33).
 */
export async function findDefaultHostedSpace(
  hostDid: string
): Promise<SpaceWithHost | null> {
  const row = await prisma.space.findFirst({
    where: {
      hostId: hostDid,
      isDefaultTitled: true,
      status: { not: SPACE_STATUS.SCHEDULED },
    },
    orderBy: [{ lastLiveAt: 'desc' }, { createdAt: 'desc' }],
    include: spaceInclude,
  });
  return row ? withTags(row) : null;
}

/**
 * Put an existing show back in the off-air, joinable state for a new
 * session: active, not live, empty countdown restarted. Ended and expired
 * shows come back; a live one is left live.
 *
 * `newTitle`, when given, also refreshes the row's title (used to resync a
 * default-titled show's rendered name with the host's handle/display name as
 * of their last login, on reopen; issue #44).
 */
export async function reopenSpace(
  id: string,
  now: Date = new Date(),
  newTitle?: string
): Promise<SpaceWithHost> {
  const current = await prisma.space.findUnique({ where: { id }, select: { status: true } });
  if (current?.status === SPACE_STATUS.LIVE) {
    const live = await getSpaceById(id);
    if (!live) throw new Error(`Space not found: ${id}`);
    return live;
  }
  const data: Record<string, unknown> = {
    status: SPACE_STATUS.ACTIVE,
    isLive: false,
    scheduledAt: null,
    emptySince: now,
    expiresAt: new Date(now.getTime() + EMPTY_SPACE_TTL_MS),
  };
  if (newTitle) {
    data.title = newTitle;
  }
  const row = await prisma.space.update({
    where: { id },
    data,
    include: spaceInclude,
  });
  return withTags(row);
}

/**
 * The default title for a show started without one: the host's display
 * name when they have one, falling back to their handle.
 */
export function defaultShowTitle(handle: string, displayName?: string | null): string {
  const trimmedHandle = handle.trim() || 'new host';
  const fallback = trimmedHandle.startsWith('@') ? trimmedHandle : `@${trimmedHandle}`;
  const name = displayName?.trim() || fallback;
  return `The ${name} show`;
}

/**
 * Whether this title is one the host never chose: the current default or
 * its pre-#23 shape. A listener can't usefully "follow this show" by name
 * when it has no name of its own yet.
 */
export function isDefaultShowTitle(title: string, handle: string, displayName?: string | null): boolean {
  return title === defaultShowTitle(handle, displayName) || title === legacyDefaultShowTitle(handle);
}

/** The default title's shape before issue #23: handle only, no display name. */
function legacyDefaultShowTitle(handle: string): string {
  const trimmedHandle = handle.trim() || 'new host';
  const fallback = trimmedHandle.startsWith('@') ? trimmedHandle : `@${trimmedHandle}`;
  return `${fallback}'s show`;
}

/**
 * List spaces ordered by creation time descending. Includes the host profile.
 */
export async function getSpaces(): Promise<SpaceWithHost[]> {
  const rows = await prisma.space.findMany({
    orderBy: { createdAt: 'desc' },
    include: spaceInclude,
  });
  return rows.map(withTags);
}

/**
 * Fetch a space by primary key with its host profile, or null if not found.
 */
export async function getSpaceById(id: string): Promise<SpaceWithHost | null> {
  const row = await prisma.space.findUnique({
    where: { id },
    include: spaceInclude,
  });
  return row ? withTags(row) : null;
}

/**
 * Fetch a space by its slug with its host profile, or null if not found.
 */
export async function getSpaceBySlug(slug: string): Promise<SpaceWithHost | null> {
  const row = await prisma.space.findUnique({
    where: { slug },
    include: spaceInclude,
  });
  return row ? withTags(row) : null;
}

/**
 * Update the scheduling state of a space (used by the live API to transition
 * between active/scheduled/live/ended). The host column is always kept in sync
 * with `status`/`isLive` for backwards compatibility.
 *
 * Also bumps `liveGeneration` on every call: `endLiveShow` (src/lib/live.ts)
 * reads the value this returns and hands it to `endShowSession` as the
 * generation its own late close must still match, so a concurrent "start"
 * that reuses the session (issue #557) wins the race instead of being
 * closed out from under it.
 */
export async function setSpaceLive(
  id: string,
  isLive: boolean
): Promise<SpaceWithHost> {
  const now = new Date();
  const status: SpaceStatus = isLive
    ? SPACE_STATUS.LIVE
    : SPACE_STATUS.ACTIVE;
  // A hostless placeholder (issue #265) keeps its 2-hour hard cap even
  // while live, counted fresh from the moment it goes on air, instead of
  // the normal "no deadline while live" rule below.
  const current = await prisma.space.findUnique({ where: { id }, select: { hostId: true } });
  const isSystemHosted = current !== null && isSystemHost(current.hostId);
  // Going live means the host is in the room, so it is occupied (no hard
  // deadline, emptySince null). Ending the live state re-arms the hard
  // fallback deadline and starts the empty countdown; the occupancy sweep
  // corrects emptySince if participants remain.
  const expiresAt = isLive
    ? (isSystemHosted ? new Date(now.getTime() + SYSTEM_HOST_SPACE_TTL_MS) : null)
    : new Date(now.getTime() + (isSystemHosted ? SYSTEM_HOST_SPACE_TTL_MS : ACTIVE_SPACE_TTL_MS));
  const emptySince = isLive ? null : now;
  const row = await prisma.space.update({
    where: { id },
    data: {
      isLive,
      status,
      expiresAt,
      emptySince,
      liveGeneration: { increment: 1 },
    },
    include: spaceInclude,
  });
  return withTags(row);
}

/**
 * Clear a rider's stale `isLive` flag (issue #776) with a single conditional
 * UPDATE, instead of a read followed by `setSpaceLive(false)`.
 *
 * A "rider" is a start that converged on a session it does not pay for; once
 * that session is gone it must clear `isLive` so the Space is not left "live"
 * with no open session. But the clear must not bump `liveGeneration` unless it
 * actually flips the row: `endLiveShow` (src/lib/live.ts) closes its session
 * only while the generation is still the one it set, so an unconditional
 * `setSpaceLive(false)` landing after a host's End has already flipped
 * `isLive` false would bump the generation and make that End's own close back
 * off -- leaving a paid session open off air (invisible to every sweep, which
 * is gated on `isLive: true`) for a later start to reuse without a weekly slot
 * claim.
 *
 * The UPDATE therefore touches the row (and bumps `liveGeneration`) only when
 * `isLive` is still true AND no open session exists -- exactly the rider's
 * case. If a host's End has already flipped `isLive` false, or an open session
 * still exists, it matches zero rows and bumps nothing, leaving the End's own
 * close undisturbed. Returns whether a row was actually cleared.
 */
export async function clearLiveIfNoOpenSession(id: string): Promise<boolean> {
  const now = new Date();
  const current = await prisma.space.findUnique({
    where: { id },
    select: { hostId: true },
  });
  const isSystemHosted = current !== null && isSystemHost(current.hostId);
  const expiresAt = new Date(
    now.getTime() + (isSystemHosted ? SYSTEM_HOST_SPACE_TTL_MS : ACTIVE_SPACE_TTL_MS)
  );
  const result = await prisma.space.updateMany({
    where: {
      id,
      isLive: true,
      // No open (un-ended) session: the rider's session is gone.
      sessions: { none: { endedAt: null } },
    },
    data: {
      isLive: false,
      status: SPACE_STATUS.ACTIVE,
      expiresAt,
      emptySince: now,
      liveGeneration: { increment: 1 },
    },
  });
  return result.count > 0;
}

/**
 * Mark a space expired outright: off the home page and out of its host's own
 * list immediately, rather than waiting for the occupancy sweep's TTL. Used
 * by the LiveKit webhook (issue #462) once the last host has left and the
 * stage has stayed empty through the confirmation window — whether the show
 * was ending live, or was already off air after airing before.
 */
export async function expireSpace(id: string): Promise<SpaceWithHost> {
  const row = await prisma.space.update({
    where: { id },
    data: { isLive: false, status: SPACE_STATUS.EXPIRED },
    include: spaceInclude,
  });
  return withTags(row);
}

/** D1's own transient "internal error", as opposed to a real query failure. */
function isTransientD1Error(err: unknown): boolean {
  return (
    err instanceof Error &&
    err.name === 'DriverAdapterError' &&
    /D1_ERROR: internal error/.test(err.message)
  );
}

/**
 * Sweep stale spaces. Two passes:
 *
 *  1. Hard-TTL fallback: expire `active` spaces that are past their
 *     `expiresAt` and haven't been touched recently (belt-and-suspenders so
 *     abandoned rooms still clean up even if LiveKit is unreachable).
 *  2. Occupancy-based: for `active`/`live` spaces, check the LiveKit room
 *     and expire any that have been empty for longer than EMPTY_SPACE_TTL_MS.
 *     If a room is occupied, its `emptySince` clock is reset. While we are
 *     querying LiveKit we also refresh the `listenerCount`/`speakerCount`
 *     occupancy metrics.
 *
 * Returns the total number of rows transitioned to 'expired'.
 */
export async function expireStaleSpaces(
  now: Date = new Date()
): Promise<number> {
  let expired = 0;

  // 0) Hard 2-hour cap for hostless placeholders (issue #265, the reserved
  //    system host). They're excluded from both passes below — the only
  //    thing that ends one that nobody claims (or that nobody goes live
  //    in) is this check against `expiresAt`, independent of occupancy and
  //    of `updatedAt` staleness, so it bites even while the room is being
  //    actively read by the sweep below.
  const systemHostStale = await prisma.space.findMany({
    where: {
      hostId: SYSTEM_HOST_DID,
      status: { in: [SPACE_STATUS.ACTIVE, SPACE_STATUS.LIVE] },
      expiresAt: { lt: now },
    },
    select: { id: true, status: true },
  });
  for (const row of systemHostStale) {
    // Guarded the same way claimHost's own update is: a claim can land
    // between the findMany above and this row's turn, and an unconditional
    // update-by-id would stomp the new host's now-legitimate show back to
    // EXPIRED. No match means it's no longer ours to expire.
    const result = await prisma.space.updateMany({
      where: { id: row.id, hostId: SYSTEM_HOST_DID },
      data: { isLive: false, status: SPACE_STATUS.EXPIRED },
    });
    if (result.count === 0) continue;
    if (row.status === SPACE_STATUS.LIVE) {
      await endShowSession({ spaceId: row.id });
    }
    expired += 1;
  }

  // 1) Hard-TTL fallback for unscheduled active spaces.
  const graceCutoff = new Date(now.getTime() - EXPIRATION_GRACE_MS);
  const fallbackQuery = {
    where: {
      status: SPACE_STATUS.ACTIVE,
      scheduledAt: null,
      expiresAt: { lt: now },
      updatedAt: { lt: graceCutoff },
      hostId: { not: SYSTEM_HOST_DID },
    },
    data: {
      isLive: false,
      status: SPACE_STATUS.EXPIRED,
    },
  };
  // issue #327: D1 occasionally answers a write with a transient internal
  // error (seen once, prod, on the first cron tick after a deploy — every
  // query opening that tick stalled together for 10+s). Uncaught, that
  // throw aborted the whole sweep and skipped the occupancy pass below
  // until the next tick. The query is a conditional UPDATE, safe to repeat,
  // so one retry rides out the blip instead.
  let fallback;
  try {
    fallback = await prisma.space.updateMany(fallbackQuery);
  } catch (err) {
    if (!isTransientD1Error(err)) throw err;
    fallback = await prisma.space.updateMany(fallbackQuery);
  }
  expired += fallback.count;

  // 2) Occupancy-based sweep for active/live spaces. Each space costs one
  //    LiveKit round trip, so they run concurrently; this is why the sweep
  //    lives on the cron trigger and not in the request path.
  const candidates = await prisma.space.findMany({
    where: {
      status: { in: [SPACE_STATUS.ACTIVE, SPACE_STATUS.LIVE] },
      hostId: { not: SYSTEM_HOST_DID },
    },
    select: { id: true, emptySince: true, updatedAt: true },
  });
  const unreadableCutoff = now.getTime() - UNREADABLE_SPACE_TTL_MS;
  const results = await Promise.all(
    candidates.map(async (space): Promise<boolean> => {
      const roomName = roomNameForSpace(space.id);
      const summary = await getRoomParticipantSummary(roomName);
      if (summary === null) {
        // LiveKit unreachable: fail safe, unless it has been failing for so
        // long that the row is clearly abandoned (UNREADABLE_SPACE_TTL_MS).
        const lastWrite = space.updatedAt?.getTime();
        if (lastWrite === undefined || lastWrite >= unreadableCutoff) return false;
        await endShowSession({ spaceId: space.id });
        await prisma.space.update({
          where: { id: space.id },
          data: { isLive: false, status: SPACE_STATUS.EXPIRED },
        });
        return true;
      }
      const occupied = summary.speakers + summary.listeners > 0;
      // Always refresh the occupancy metrics when we have a reading.
      await prisma.space.update({
        where: { id: space.id },
        data: {
          speakerCount: summary.speakers,
          listenerCount: summary.listeners,
          emptySince: occupied ? null : space.emptySince,
        },
      });
      if (occupied) return false;
      // Room is empty.
      if (space.emptySince === null) {
        // First sweep observing it empty: start the countdown.
        await prisma.space.update({
          where: { id: space.id },
          data: { emptySince: now },
        });
        return false;
      }
      if (now.getTime() - space.emptySince.getTime() >= EMPTY_SPACE_TTL_MS) {
        await endShowSession({ spaceId: space.id });
        await prisma.space.update({
          where: { id: space.id },
          data: { isLive: false, status: SPACE_STATUS.EXPIRED },
        });
        return true;
      }
      return false;
    })
  );
  expired += results.filter(Boolean).length;

  return expired;
}

/**
 * Best-effort: run the expiration sweep. Swallows errors so callers (e.g. a
 * request handler) can safely invoke it without aborting the main flow.
 */
export async function tryExpireStaleSpaces(): Promise<number> {
  try {
    return await expireStaleSpaces();
  } catch {
    return 0;
  }
}

/**
 * Popularity score used to rank rooms by how much is happening in them.
 * A "popular" room is one with a live audience, speakers on stage, and/or
 * lots of reactions.
 */
export function popularityScore(space: {
  listenerCount: number;
  speakerCount: number;
  reactionCount: number;
}): number {
  return space.listenerCount + space.speakerCount + space.reactionCount;
}

/**
 * Decide whether a space should be visible to a given viewer.
 *
 * Visibility rules:
 *   - A restricted (non-"public") audience (issue #331): only its host.
 *   - `status === 'scheduled'` and `scheduledAt` is in the future or within
 *     the last hour: visible.
 *   - `status === 'active'` and `expiresAt > now`: visible.
 *   - `status === 'live'`: visible.
 *   - Otherwise the space is only visible to its host.
 */
export function isSpaceVisible(
  space: SpaceModel,
  viewerDid: string | null,
  now: Date = new Date()
): boolean {
  if (viewerDid && space.hostId === viewerDid) return true;
  if (space.audience !== SPACE_AUDIENCE.PUBLIC) return false;
  const scheduledAtMs = space.scheduledAt ? space.scheduledAt.getTime() : null;
  const expiresAtMs = space.expiresAt ? space.expiresAt.getTime() : null;
  const nowMs = now.getTime();
  switch (space.status) {
    case SPACE_STATUS.LIVE:
      return true;
    case SPACE_STATUS.SCHEDULED:
      if (scheduledAtMs === null) return false;
      // Show scheduled spaces from their scheduled start time through 1h
      // after (a small grace so users who arrive a bit late still find it).
      return (
        scheduledAtMs <= nowMs &&
        nowMs - scheduledAtMs <= SCHEDULED_VISIBILITY_WINDOW_MS
      );
    case SPACE_STATUS.ACTIVE:
      return expiresAtMs !== null && expiresAtMs > nowMs;
    default:
      return false;
  }
}

/**
 * Wrap a visibility where-clause in the viewer's language filter (issue
 * #1004): lists only surface shows in the viewer's own language. Returns the
 * clause unchanged when no locale is given (e.g. internal/admin callers).
 */
function withLanguageFilter(
  where: Record<string, unknown>,
  locale?: Locale
): Record<string, unknown> {
  return locale ? { AND: [{ language: locale }, where] } : where;
}

/**
 * The public-visibility clause ({@link visibleSpacesWhere}) with the viewer's
 * language filter folded in. Used for the "other people's shows" half of a
 * list: a viewer's *own* shows are never language-filtered (see
 * {@link getSpacesForUser}), so this only ever applies to shows they don't
 * host.
 */
function visibleSpacesWhereForLocale(now: Date, locale?: Locale): Record<string, unknown> {
  const base = visibleSpacesWhere(now);
  if (!locale) return base;
  return { AND: [{ language: locale }, ...(base.AND as unknown[])] };
}

/**
 * List spaces visible to a given user. Combines:
 *   - All spaces the user hosts (regardless of status/expiration).
 *   - Non-hosted spaces that are visible per `isSpaceVisible`.
 *
 * We do this with a single Prisma query using OR clauses so a host can still
 * see their own expired/ended rooms without a second round-trip. When
 * `locale` is given, other people's shows are filtered to that language, but
 * the user's *own* shows are always shown (issue #1004): a host must be able
 * to see and manage their own shows even when their UI language differs from
 * a show's language.
 */
export async function getSpacesForUser(
  userDid: string | null,
  now: Date = new Date(),
  locale?: Locale
): Promise<SpaceWithHost[]> {
  // Anonymous path: skip the OR and just filter on visibility-friendly rows.
  if (!userDid) {
    const rows = await prisma.space.findMany({
      where: visibleSpacesWhereForLocale(now, locale),
      orderBy: { createdAt: 'desc' },
      include: spaceInclude,
    });
    return rows.map(withTags);
  }
  const rows = await prisma.space.findMany({
    where: {
      OR: [
        // The user's own shows are never language-filtered (see above).
        { hostId: userDid, status: { not: SPACE_STATUS.EXPIRED } },
        visibleSpacesWhereForLocale(now, locale),
      ],
    },
    orderBy: { createdAt: 'desc' },
    include: spaceInclude,
  });
  return rows.map(withTags);
}

/**
 * Every space a given host has, for their public host page (issue #680).
 * The host sees all of their own spaces, including a restricted (#331) or
 * expired one with no replay; anyone else sees only what `visibleSpacesWhere`
 * would surface on the home page or in search. When `locale` is given,
 * non-host viewers see only shows in that language (issue #1004); the host
 * viewing their own page is never language-filtered.
 */
export async function getSpacesForHost(
  hostId: string,
  viewerDid: string | null,
  now: Date = new Date(),
  locale?: Locale
): Promise<SpaceWithHost[]> {
  // The host viewing their own page sees all of their shows regardless of
  // language; any other viewer sees only the shows in their own language.
  const where =
    viewerDid === hostId
      ? { hostId }
      : withLanguageFilter({ hostId, ...visibleSpacesWhere(now) }, locale);
  const rows = await prisma.space.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    include: spaceInclude,
  });
  return rows.map(withTags);
}

/**
 * Free-text search over the spaces visible to `userDid`: matches a title,
 * description, host handle/display name, manual tag or auto-classified topic
 * label that contains `query` (case-insensitive), matched in JS rather than a
 * SQL `LIKE` so a `%` or `_` in the query is an ordinary character, not a
 * wildcard. Built on `getSpacesForUser`, and applies the same blocked-host
 * rule the home page's "Popular shows" does (`buildHomeSections` in
 * `@/lib/home`): an off-air show from a host in `blockedDids` is excluded, a
 * live one isn't — so a blocked host can't be found through search where the
 * home page itself would already hide them, without hiding them while they're
 * actually on air.
 */
export async function searchSpaces(
  query: string,
  userDid: string | null,
  options: { now?: Date; blockedDids?: Set<string>; locale?: Locale } = {}
): Promise<SpaceWithHost[]> {
  const { now = new Date(), blockedDids, locale } = options;
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  const rows = await getSpacesForUser(userDid, now, locale);
  const topicLabels = await getTopicLabelsBySpace(rows);
  return rows.filter(
    (space) =>
      spaceMatchesSearch(space, needle, topicLabels.get(space.id)) &&
      (space.isLive || !blockedDids?.has(space.hostId))
  );
}

function spaceMatchesSearch(
  space: SpaceWithHost,
  needle: string,
  topicLabels: readonly string[] = []
): boolean {
  const haystacks = [
    space.title,
    space.description ?? '',
    space.host.handle,
    space.host.displayName ?? '',
    ...space.tags,
    ...topicLabels,
  ];
  return haystacks.some((s) => s.toLocaleLowerCase().includes(needle));
}

/**
 * Build the Prisma `where` clause used to select spaces that should be
 * visible to a non-host viewer.
 */
export function visibleSpacesWhere(now: Date): Record<string, unknown> {
  const scheduledWindowStart = new Date(
    now.getTime() - SCHEDULED_VISIBILITY_WINDOW_MS
  );
  return {
    AND: [
      // A restricted show (issue #331) is never surfaced to anyone but its
      // host, who sees it through the `hostId` branch of the OR this
      // builds into (getSpacesForUser) instead.
      { audience: SPACE_AUDIENCE.PUBLIC },
      {
        OR: [
          { status: SPACE_STATUS.LIVE },
          {
            status: SPACE_STATUS.SCHEDULED,
            scheduledAt: {
              gte: scheduledWindowStart,
              lte: now,
            },
          },
          {
            status: SPACE_STATUS.ACTIVE,
            expiresAt: { gt: now },
          },
          // Finished shows stay listed while a replay is available.
          {
            status: { in: [SPACE_STATUS.ENDED, SPACE_STATUS.EXPIRED] },
            recordings: { some: { status: 'available' } },
          },
        ],
      },
      // Never leak rows that haven't been written yet.
      { createdAt: { lte: now } },
    ],
  };
}

/**
 * Resolve a space identifier (id or slug) and return the row along with a
 * flag indicating whether the supplied DID is the host.
 */
export async function resolveSpaceForUser(
  identifier: string,
  userDid: string
): Promise<{ space: SpaceWithHost; isHost: boolean } | null> {
  let space = await getSpaceById(identifier);
  if (!space) {
    space = await getSpaceBySlug(identifier);
  }
  if (!space) return null;
  return { space, isHost: space.hostId === userDid };
}

/**
 * Resolve a space identifier (id or slug) with no user context. Routes that
 * don't need a host/viewer comparison use this instead of hand-rolling the
 * `getSpaceById(id) ?? getSpaceBySlug(id)` fallback.
 */
export async function resolveSpace(identifier: string): Promise<SpaceWithHost | null> {
  const space = await getSpaceById(identifier);
  if (space) return space;
  return getSpaceBySlug(identifier);
}

export class ClaimHostError extends Error {
  code: 'not_found' | 'already_claimed' | 'not_claimable';
  constructor(code: 'not_found' | 'already_claimed' | 'not_claimable', message: string) {
    super(message);
    this.name = 'ClaimHostError';
    this.code = code;
  }
}

/** Only a hostless placeholder that's actually on (or ready to go on) is claimable:
 *  not one still `scheduled` for later, nor one already `expired`/`ended`. */
const CLAIMABLE_SPACE_STATUSES: string[] = [SPACE_STATUS.ACTIVE, SPACE_STATUS.LIVE];

/**
 * Reassign a hostless placeholder (issue #265) to the first signed-in user
 * who claims it. Only an `active` or `live` one is claimable — not one
 * still `scheduled` for later (the admin's intended start shouldn't be
 * pre-empted) nor one already `expired`/`ended`. D1 has no transactions, so
 * the race guard is the conditional UPDATE itself (`WHERE hostId =
 * SYSTEM_HOST_DID AND status IN (...)`): when two callers race, only the
 * one whose statement the database applies first comes back with a
 * non-zero count — from outside indistinguishable from a random pick
 * between them (the owner's call, issue #265) — and the loser gets
 * `ClaimHostError('already_claimed')`.
 *
 * Resets the empty-room countdown to the normal (non-system) window: once
 * reassigned the space is a regular show and no longer exempt from it.
 */
export async function claimHost(
  identifier: string,
  newHostDid: string,
  now: Date = new Date()
): Promise<SpaceWithHost> {
  const space = await resolveSpace(identifier);
  if (!space) {
    throw new ClaimHostError('not_found', `Space not found: ${identifier}`);
  }
  if (!isSystemHost(space.hostId)) {
    throw new ClaimHostError('already_claimed', 'This show already has a host.');
  }
  if (!CLAIMABLE_SPACE_STATUSES.includes(space.status)) {
    throw new ClaimHostError('not_claimable', 'This show cannot be claimed right now.');
  }
  const result = await prisma.space.updateMany({
    where: { id: space.id, hostId: SYSTEM_HOST_DID, status: { in: CLAIMABLE_SPACE_STATUSES } },
    data: {
      hostId: newHostDid,
      emptySince: now,
      expiresAt: new Date(now.getTime() + EMPTY_SPACE_TTL_MS),
    },
  });
  if (result.count === 0) {
    throw new ClaimHostError('already_claimed', 'Someone else just became the host.');
  }
  const updated = await getSpaceById(space.id);
  if (!updated) {
    throw new ClaimHostError('not_found', `Space not found: ${identifier}`);
  }
  return updated;
}

// ---------- Public view helpers ----------

/**
 * `planBadge` is a required argument rather than one defaulting to null
 * (issue #585): resolving it needs a subscription lookup this pure mapper
 * can't do, and a default would let a new call site silently ship an
 * avatar with no ring. Callers pass what `attachPlanBadges`
 * (src/lib/space-extras.ts) resolved, or null where there is genuinely
 * nobody to resolve.
 *
 * `origin` is used only for the system host's avatar: the podcast feed and
 * the Android/iOS clients render `avatarUrl` standalone, not against the
 * web app's own origin, so a site-relative path would break there. Pass
 * what `toPublicSpace`'s caller already resolved; omitted calls (the
 * `claimHost` broadcast) always see a real, non-system host by then.
 */
export function toPublicHost(
  host: SpaceWithHost['host'],
  planBadge: PlanBadge | null,
  origin?: string | null
): PublicHost {
  const isSystem = isSystemHost(host.did);
  return {
    did: host.did,
    handle: host.handle,
    displayName: host.displayName ?? null,
    // The system host has no avatar of its own; the R logo stands in for it
    // on every surface (show page, cards, lists).
    avatarUrl: isSystem ? `${canonicalizeOrigin(origin)}${SYSTEM_HOST_AVATAR_URL}` : host.avatarUrl ?? null,
    planBadge,
    isSupporter: Boolean(host.firstTipAt),
    isSystem,
  };
}

/**
 * Hosts that we treat as "loopback" / internal — when present on the
 * request origin they should not leak into user-facing shareable URLs.
 */
const LOOPBACK_HOSTS = new Set([
  '0.0.0.0',
  '127.0.0.1',
  'localhost',
  '[::1]',
  '::1',
]);

/**
 * Canonical public origin used to build shareable URLs. Falls back through:
 *   1. `NEXT_PUBLIC_APP_URL`
 *   2. `PUBLIC_URL`
 *   3. `https://rabble.invalid`
 *
 * The fallback list is intentionally defined here (and re-exported via
 * `defaultPublicOrigin`) so the spaces service is the single source of
 * truth for shareable URLs across all API routes.
 */
export function defaultPublicOrigin(): string {
  return (
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.PUBLIC_URL ||
    'https://rabble.invalid'
  );
}

/**
 * Return a public-facing origin suitable for shareable URLs.
 *
 * If `origin` is missing, malformed, or its host is a loopback address
 * (e.g. `http://0.0.0.0:3000` when the app runs inside Docker behind
 * exe.dev), we substitute the configured canonical origin. Non-loopback
 * origins are returned unchanged so callers that explicitly opt into a
 * custom host (e.g. a staging environment) keep working.
 */
export function canonicalizeOrigin(origin?: string | null): string {
  const fallback = defaultPublicOrigin();
  if (!origin) return fallback;
  try {
    const url = new URL(origin);
    const host = url.hostname.toLowerCase();
    if (LOOPBACK_HOSTS.has(host)) return fallback;
    // Preserve any non-default port the caller passed (e.g. local
    // development on http://localhost:3000 explicitly chosen by the
    // operator — we still treat localhost as loopback and substitute).
    return `${url.protocol}//${url.host}`;
  } catch {
    return fallback;
  }
}

/** Public origin for URLs built from an incoming request (see `canonicalizeOrigin`). */
export function originFromRequest(request: Request): string {
  return canonicalizeOrigin(request.url);
}

/** Viewer- and recording-specific additions attached by `decoratePublicSpaces`. */
export interface PublicSpaceExtras {
  replay?: PublicReplay | null;
  reminded?: boolean;
  hostSubscribed?: boolean;
  showFollowed?: boolean;
  onStageHosts?: PublicHost[];
  /** Host-only (issue #331): the named allowlist for an "invited" show. */
  inviteDids?: ShowInviteEntry[];
}

/** The resolved, feed-ready values for a show's podcast customization (issue #857). */
export interface PodcastCustomization {
  /** Resolved feed <title>: the host's override, else "<show> — <host> on Rabble Radio". */
  title: string;
  /** Resolved feed <description>: override, else the show's, else a derived blurb. */
  description: string;
  /** Absolute URL of the cover art — the uploaded art, else the generated cover. */
  artUrl: string;
  /** The show's podcast landing page; null when the feed is off. */
  pageUrl: string | null;
}

/**
 * Resolve a show's podcast customization to its concrete, feed-ready values
 * (issue #857). The single place the fallbacks live, so `toPublicSpace` and
 * the feed route can't drift apart. `podcastArtUrl` is never null: a show with
 * no uploaded art falls back to its generated cover.
 */
export function resolvePodcastCustomization(
  space: SpaceWithHost,
  origin?: string | null
): PodcastCustomization {
  const base = canonicalizeOrigin(origin);
  const handle = space.host.handle;
  const hostName = space.host.displayName?.trim() || `@${handle}`;
  const showId = encodeURIComponent(space.id);
  const pageUrl = space.podcastFeedEnabled
    ? `${base}/podcast/${encodeURIComponent(handle)}/show/${showId}`
    : null;
  const artUrl = space.podcastArtKey
    ? `${base}/${space.podcastArtKey}`
    : `${base}/podcast/${encodeURIComponent(handle)}/show/${showId}/artwork`;
  return {
    title: space.podcastTitle?.trim() || `${space.title} — ${hostName} on Rabble Radio`,
    description:
      space.podcastDescription?.trim() ||
      space.description?.trim() ||
      `${space.title}, hosted by ${hostName} on Rabble Radio.`,
    artUrl,
    pageUrl,
  };
}

/**
 * Whether PDS uploads are enabled site-wide. Once the upload pipeline (issue
 * #924) ships, this is what makes every eligible (unrestricted) show copy its
 * recordings to the owner's PDS.
 */
export const PDS_UPLOADS_ENABLED = true;

/**
 * Whether a show's recordings will be copied to the owner's PDS (issue #939).
 *
 * A copy is made only when all three hold: uploads are switched on
 * site-wide, the show has an owner, and its audience is not restricted. A
 * restricted show never saves — a PDS blob is public to anyone with the
 * owner's DID and the blob's CID, so a gated show's audio must not be copied
 * past its audience gate.
 *
 * `uploadsEnabled` defaults to {@link PDS_UPLOADS_ENABLED}; pass it explicitly
 * to exercise the on/off paths in tests.
 */
export function showSavesToPds(
  space: { hostId?: string | null; audience: string },
  uploadsEnabled: boolean = PDS_UPLOADS_ENABLED
): boolean {
  if (!uploadsEnabled) return false;
  if (!space.hostId) return false;
  return !isRestrictedAudience(space.audience);
}

export function toPublicSpace(
  space: SpaceWithHost,
  origin?: string | null,
  extras: PublicSpaceExtras = {}
): PublicSpace {
  const base = canonicalizeOrigin(origin);
  const shareableUrl = `${base}/show/${space.id}`;
  const podcastFeedEnabled = Boolean(space.podcastFeedEnabled);
  const podcastFeedUrl = podcastFeedEnabled
    ? `${base}/podcast/${encodeURIComponent(space.host.handle)}/show/${space.id}/feed.xml`
    : null;
  const podcast = resolvePodcastCustomization(space, origin);
  return {
    id: space.id,
    slug: space.slug,
    title: space.title,
    description: space.description,
    isLive: space.isLive,
    status: space.status,
    scheduledAt: space.scheduledAt ? space.scheduledAt.toISOString() : null,
    expiresAt: space.expiresAt ? space.expiresAt.toISOString() : null,
    listenerCount: space.listenerCount,
    speakerCount: space.speakerCount,
    reactionCount: space.reactionCount,
    shareCount: space.shareCount,
    tunedInCount: space.listenerCount,
    likeCount: space.likeCount,
    sessionCount: space.sessionCount,
    totalListeners: space.totalListeners,
    hostedSeconds: space.hostedSeconds,
    lastLiveAt: space.lastLiveAt ? space.lastLiveAt.toISOString() : null,
    tags: space.tags ?? [],
    createdAt: space.createdAt.toISOString(),
    updatedAt: space.updatedAt.toISOString(),
    // Unringed here, and filled in by `attachPlanBadges`
    // (src/lib/space-extras.ts): resolving a badge needs a subscription
    // lookup this pure mapper can't do. Every user-facing payload goes
    // through that, directly or through `decoratePublicSpaces`.
    host: toPublicHost(space.host, null, origin),
    onStageHosts: extras.onStageHosts ?? [toPublicHost(space.host, null, origin)],
    shareableUrl,
    replay: extras.replay ?? null,
    reminded: extras.reminded ?? false,
    hostSubscribed: extras.hostSubscribed ?? false,
    isNamedShow: !isDefaultShowTitle(space.title, space.host.handle, space.host.displayName),
    showFollowed: extras.showFollowed ?? false,
    musicMood: space.musicMood ?? null,
    musicOnStage: space.musicOnStage ?? true,
    podcastFeedEnabled,
    podcastFeedUrl,
    saveToPds: showSavesToPds(space),
    podcastTitle: podcast.title,
    podcastDescription: podcast.description,
    podcastArtUrl: podcast.artUrl,
    podcastHasCustomArt: space.podcastArtKey != null,
    podcastPageUrl: podcast.pageUrl,
    tipsEnabled: tipsEnabled(),
    audience: space.audience,
    ...(extras.inviteDids !== undefined ? { inviteDids: extras.inviteDids } : {}),
  };
}
