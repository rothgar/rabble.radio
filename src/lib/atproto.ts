// src/lib/atproto.ts
//
// Authenticated ATProto helper for the MVP. Publishes and deletes the host's
// `app.bsky.actor.status` self record (the "go live" banner) through
// `@atproto/api`'s `Agent`, built from the OAuth session's (or app password
// session's) `fetchHandler`.

import { createHash } from 'node:crypto';
import { Agent } from '@atproto/api';
import { getTranslations } from 'next-intl/server';
import { DEFAULT_LOCALE, type Locale } from '@/lib/locale';

export interface BlueskySessionLike {
  did?: string;
  handle?: string;
}

export interface PublishLiveStatusInput {
  session: BlueskySessionLike;
  spaceUrl: string;
  title: string;
  /** Optional thumbnail URL embedded under the external embed. */
  thumb?: string;
  /**
   * The host's own locale (issue #500): only the embed's `description` is
   * built from it — `title` is the show's own title, user-written text the
   * glossary (docs/i18n/ja-glossary.md) says is never translated.
   */
  locale?: Locale;
  /** Optional correlation ID for tracing. */
  correlationId?: string;
}

export interface DeleteLiveStatusInput {
  session: BlueskySessionLike;
  /** Optional correlation ID for tracing. */
  correlationId?: string;
}

export interface LiveStatusResult {
  ok: boolean;
  record?: unknown;
  uri?: string;
  error?: string;
}

const COLLECTION = 'app.bsky.actor.status';
const RKEY = 'self';

export const PDS_SERVICE_URL = 'https://bsky.social';

/**
 * Build the record payload for the `app.bsky.actor.status` self record.
 * Exported for tests.
 */
export async function buildLiveStatusRecord(input: PublishLiveStatusInput) {
  const t = await getTranslations({ locale: input.locale ?? DEFAULT_LOCALE, namespace: 'LiveStatus' });
  const external: {
    uri: string;
    title: string;
    description: string;
    thumb?: string;
  } = {
    uri: input.spaceUrl,
    title: input.title,
    description: t('description'),
  };
  if (input.thumb) {
    external.thumb = input.thumb;
  }
  return {
    $type: COLLECTION,
    status: 'live' as const,
    embed: {
      $type: 'app.bsky.embed.external',
      external,
    },
    createdAt: new Date().toISOString(),
  };
}

/**
 * Minimal subset of the OAuthSession shape that we rely on. The full type
 * comes from `@atproto/oauth-client`, but we keep the dependency surface
 * small here so tests can mock it without pulling in the runtime.
 */
interface OAuthSessionLike {
  /**
   * Performs a DPoP-bound request to the PDS. The `pathname` is resolved
   * against the token's `aud`, so we pass an `/xrpc/...` pathname rather
   * than an absolute URL.
   */
  fetchHandler: (pathname: string, init?: RequestInit) => Promise<Response>;
  /**
   * Reports the stored token's validity without contacting the PDS. Used by
   * the resync cron to tell a still-active user from a dormant one (issue
   * #984) so it can skip the latter without making an authenticated call.
   * Optional so minimal test mocks can omit it.
   */
  getTokenInfo?: (
    refresh?: boolean | 'auto'
  ) => Promise<{ expired?: boolean; expiresAt?: Date; [key: string]: unknown }>;
}

async function resolveOAuthSession(
  did: string,
  refresh?: boolean
): Promise<OAuthSessionLike> {
  const { getOAuthClient } = await import('@/lib/auth');
  const { logger } = await import('@/lib/logger');
  const client = await getOAuthClient();
  logger.info('atproto.resolve_oauth_session.start', { did });
  let session: OAuthSessionLike | undefined;
  try {
    session = await (
      client as unknown as {
        restore: (sub: string, refresh?: boolean) => Promise<OAuthSessionLike>;
      }
    ).restore(did, refresh);
  } catch (err) {
    logger.error('atproto.resolve_oauth_session.failed', { did, err });
    throw err;
  }
  if (!session || typeof session.fetchHandler !== 'function') {
    logger.error('atproto.resolve_oauth_session.failed', {
      did,
      err: new Error('restore returned no session with fetchHandler'),
    });
    throw new Error(`No OAuth session available for DID ${did}.`);
  }
  logger.info('atproto.resolve_oauth_session.success', { did });
  return session;
}

/**
 * Build an Agent around a session's `fetchHandler`. The session's handler
 * adds whatever Authorization the auth method needs (a DPoP-bound header for
 * OAuth, a bearer token for an app password) — the `Agent` never sees or
 * sets credentials itself.
 */
function agentFor(session: { fetchHandler: OAuthSessionLike['fetchHandler'] }): Agent {
  return new Agent(session.fetchHandler.bind(session));
}

/** The subset of an OAuth token set the resync read needs to authenticate. */
interface TokenSetLike {
  access_token: string;
  token_type: string;
  aud: string;
}

/**
 * A fetch handler for the resync read that never refreshes the user's token.
 *
 * The session's own `fetchHandler` auto-refreshes a token that is near
 * expiry and force-refreshes it after a 401 `invalid_token` — both of which
 * would keep a dormant user's grant alive (issue #997). This handler instead
 * reads the stored token set without refreshing it and signs the request with
 * the session's DPoP wrapper, which performs no refresh of its own. A 401 is
 * therefore returned as-is rather than triggering a refresh.
 *
 * Returns `null` when the session does not expose the internals the handler
 * needs (`dpopFetch` / `getTokenSet`); the caller then fails the read closed
 * rather than falling back to the session's own (refreshing) `fetchHandler`.
 */
function noRefreshFetchHandler(
  session: OAuthSessionLike
): OAuthSessionLike['fetchHandler'] | null {
  const s = session as OAuthSessionLike & {
    dpopFetch?: (input: URL | string, init?: RequestInit) => Promise<Response>;
    getTokenSet?: (refresh?: boolean) => Promise<TokenSetLike>;
  };
  if (typeof s.dpopFetch !== 'function' || typeof s.getTokenSet !== 'function') {
    return null;
  }
  // Bind to the session so the calls keep their `this` (the methods read the
  // session's own state); destructuring them would drop that binding.
  const dpopFetch = s.dpopFetch.bind(s);
  const getTokenSet = s.getTokenSet.bind(s);
  return async (pathname: string, init?: RequestInit): Promise<Response> => {
    // `false` = "never refresh": read the stored token set as-is.
    const tokenSet = await getTokenSet(false);
    const url = new URL(pathname, tokenSet.aud);
    const headers = new Headers(init?.headers);
    headers.set('Authorization', `${tokenSet.token_type} ${tokenSet.access_token}`);
    return dpopFetch(url, { ...init, headers });
  };
}

/**
 * Build the Agent the resync read uses: a no-refresh fetch handler when the
 * read must not refresh the token, otherwise the session's own handler.
 * Returns `null` when a no-refresh handler cannot be built (the session lacks
 * the internals it needs), so the caller fails the read closed instead of
 * falling back to a handler that might refresh the token.
 */
function agentForResync(session: OAuthSessionLike, refresh: boolean): Agent | null {
  if (refresh) return agentFor(session);
  const handler = noRefreshFetchHandler(session);
  return handler ? new Agent(handler) : null;
}

/**
 * Build an {@link Agent} bound to the OAuth session stored for `did`. Used by
 * flows that act on a user's repo on their behalf (e.g. the PDS recording
 * copy, issue #924) rather than in the caller's own request.
 */
export async function agentForDid(did: string): Promise<Agent> {
  return agentFor(await resolveOAuthSession(did));
}

/**
 * Publish the `app.bsky.actor.status` self record so the host shows as live
 * with an external embed pointing at the space URL.
 */
export async function publishLiveStatus(
  input: PublishLiveStatusInput
): Promise<LiveStatusResult> {
  const { logger } = await import('@/lib/logger');
  const log = logger.child({ correlationId: input.correlationId, did: input.session.did });
  if (!input.session.did) {
    log.warn('atproto.publish.missing_did');
    return { ok: false, error: 'Session is missing user DID.' };
  }
  if (!input.spaceUrl) {
    log.warn('atproto.publish.missing_space_url');
    return { ok: false, error: 'spaceUrl is required.' };
  }
  try {
    const session = await resolveOAuthSession(input.session.did);
    const agent = agentFor(session);
    const { data } = await agent.com.atproto.repo.putRecord({
      repo: input.session.did,
      collection: COLLECTION,
      rkey: RKEY,
      record: await buildLiveStatusRecord(input),
    });
    log.info('atproto.publish.success', { uri: data.uri });
    return { ok: true, record: data, uri: data.uri };
  } catch (err) {
    log.error('atproto.publish.failed', { err });
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Failed to publish live status record.',
    };
  }
}

/**
 * Delete the `app.bsky.actor.status` self record.
 */
export async function deleteLiveStatus(
  input: DeleteLiveStatusInput
): Promise<LiveStatusResult> {
  const { logger } = await import('@/lib/logger');
  const log = logger.child({ correlationId: input.correlationId, did: input.session.did });
  if (!input.session.did) {
    log.warn('atproto.delete.missing_did');
    return { ok: false, error: 'Session is missing user DID.' };
  }
  try {
    const session = await resolveOAuthSession(input.session.did);
    const agent = agentFor(session);
    await agent.com.atproto.repo.deleteRecord({
      repo: input.session.did,
      collection: COLLECTION,
      rkey: RKEY,
    });
    log.info('atproto.delete.success');
    return { ok: true };
  } catch (err) {
    log.error('atproto.delete.failed', { err });
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Failed to delete live status record.',
    };
  }
}

const BLOCK_COLLECTION = 'app.bsky.graph.block';

/**
 * Stable record key for a block of `targetDid`: every character outside the
 * rkey charset (alphanumerics, `-`, `_`) is mapped to `_`, so both
 * `did:plc:` and `did:web:` DIDs (whose dots would be an illegal rkey
 * character) yield a legal rkey, and re-blocking the same account updates
 * the same record instead of piling up duplicates. DIDs whose sanitized
 * form would exceed the 50-character rkey cap (deep `did:web:` domains)
 * fall back to a hash of the DID, which is stable across re-blocks.
 */
function blockRkeyFor(targetDid: string): string {
  const sanitized = targetDid.replace(/[^A-Za-z0-9_-]/g, '_');
  if (sanitized.length <= 50) return sanitized;
  return createHash('sha256').update(targetDid).digest('hex').slice(0, 48);
}

export interface PublishBlockInput {
  /** The host's DID — the block record is written to *their* repo. */
  did: string;
  /** The DID of the account to block. */
  targetDid: string;
  /** Optional correlation ID for tracing. */
  correlationId?: string;
}

/**
 * Write an `app.bsky.graph.block` record for `targetDid` to the host's own
 * repo (issue #748), through the same `com.atproto.repo.putRecord` path as
 * the other record writers here — the host's `atproto transition:generic`
 * OAuth scope already covers record writes to their own repo, so no new
 * OAuth scope is needed. The rkey is derived from the target DID, so
 * blocking the same account again updates the same record instead of
 * creating a second one.
 */
export async function publishBlockRecord(
  input: PublishBlockInput
): Promise<LiveStatusResult> {
  const { logger } = await import('@/lib/logger');
  const log = logger.child({ correlationId: input.correlationId, did: input.did });
  if (!input.did) {
    log.warn('atproto.block.missing_did');
    return { ok: false, error: 'Session is missing user DID.' };
  }
  if (!input.targetDid) {
    log.warn('atproto.block.missing_target');
    return { ok: false, error: 'targetDid is required.' };
  }
  try {
    const session = await resolveOAuthSession(input.did);
    const agent = agentFor(session);
    const { data } = await agent.com.atproto.repo.putRecord({
      repo: input.did,
      collection: BLOCK_COLLECTION,
      rkey: blockRkeyFor(input.targetDid),
      record: {
        $type: BLOCK_COLLECTION,
        subject: { $link: `at://${input.targetDid}#atp` },
        createdAt: new Date().toISOString(),
      },
    });
    log.info('atproto.block.success', { uri: data.uri, target: input.targetDid });
    return { ok: true, record: data, uri: data.uri };
  } catch (err) {
    log.error('atproto.block.failed', { err });
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Failed to write block record.',
    };
  }
}

const APP_PROFILE_COLLECTION = 'community.lexicon.app.profile';

/** Known `platforms` values for `community.lexicon.app.profile`. */
export const APP_PROFILE_PLATFORM = {
  web: 'community.lexicon.app.defs#platformWeb',
  ios: 'community.lexicon.app.defs#platformIOS',
  android: 'community.lexicon.app.defs#platformAndroid',
} as const;

export interface AppProfileLink {
  /** The destination URL. The first link in the array is the primary one. */
  uri: string;
  label?: string;
}

export interface AppProfileInput {
  name: string;
  description?: string;
  /** 1-12 entries, primary destination first. */
  links: AppProfileLink[];
  /** `APP_PROFILE_PLATFORM` values this app ships on. */
  platforms?: string[];
  tags?: string[];
  createdAt?: string;
}

/**
 * Session for a script running outside the browser, authenticated with an
 * app password via `com.atproto.server.createSession` rather than the
 * web app's OAuth flow. Its `fetchHandler` matches `OAuthSessionLike` so it
 * can go through the same `agentFor` path as the OAuth-backed helpers above.
 */
export interface AppPasswordSession {
  did: string;
  handle?: string;
  accessJwt: string;
  service: string;
}

/**
 * Build the record payload for a `community.lexicon.app.profile#self`
 * record. Exported for tests and for the one-off publish script.
 */
export function buildAppProfileRecord(
  input: AppProfileInput
): Record<string, unknown> {
  if (input.links.length < 1 || input.links.length > 12) {
    throw new Error(
      `links must have between 1 and 12 entries (got ${input.links.length}).`
    );
  }
  return {
    $type: APP_PROFILE_COLLECTION,
    name: input.name,
    description: input.description,
    links: input.links,
    platforms: input.platforms,
    tags: input.tags,
    createdAt: input.createdAt ?? new Date().toISOString(),
  };
}

/**
 * Authenticate with an app password, for a script run outside the browser
 * where there's no stored OAuth session to restore.
 */
export async function createAppPasswordSession(input: {
  identifier: string;
  password: string;
  service?: string;
}): Promise<AppPasswordSession> {
  const service = input.service ?? PDS_SERVICE_URL;
  const response = await fetch(
    `${service}/xrpc/com.atproto.server.createSession`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        identifier: input.identifier,
        password: input.password,
      }),
    }
  );
  if (!response.ok) {
    let detail = '';
    try {
      detail = await response.text();
    } catch {
      // ignore
    }
    throw new Error(
      `com.atproto.server.createSession failed with ${response.status}${detail ? `: ${detail}` : ''}`
    );
  }
  const data = (await response.json()) as {
    did?: string;
    handle?: string;
    accessJwt?: string;
  };
  if (!data.did || !data.accessJwt) {
    throw new Error(
      'com.atproto.server.createSession response is missing did or accessJwt.'
    );
  }
  return { did: data.did, handle: data.handle, accessJwt: data.accessJwt, service };
}

function fetchHandlerForAppPasswordSession(
  session: AppPasswordSession
): OAuthSessionLike['fetchHandler'] {
  return async (pathname, init) => {
    // `init.headers` can be a `Headers` instance (the Agent builds one), so
    // merge through the `Headers` API rather than a plain-object spread,
    // which silently drops a `Headers` instance's entries.
    const headers = new Headers(init?.headers);
    headers.set('authorization', `Bearer ${session.accessJwt}`);
    return fetch(`${session.service}${pathname}`, { ...init, headers });
  };
}

/**
 * Publish the `community.lexicon.app.profile#self` record for the given
 * app-password session. Used by `scripts/publish-app-profile.ts`, not by
 * any user-triggered flow.
 */
export async function publishAppProfile(input: {
  session: AppPasswordSession;
  profile: AppProfileInput;
}): Promise<LiveStatusResult> {
  try {
    const agent = new Agent(fetchHandlerForAppPasswordSession(input.session));
    const { data } = await agent.com.atproto.repo.putRecord({
      repo: input.session.did,
      collection: APP_PROFILE_COLLECTION,
      rkey: RKEY,
      record: buildAppProfileRecord(input.profile),
    });
    return { ok: true, record: data, uri: data.uri };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Failed to publish app profile record.',
    };
  }
}

const CALENDAR_EVENT_COLLECTION = 'community.lexicon.calendar.event';

/** `mode` values for `community.lexicon.calendar.event`. */
export const CALENDAR_EVENT_MODE = {
  inPerson: 'community.lexicon.calendar.event#inperson',
  virtual: 'community.lexicon.calendar.event#virtual',
  hybrid: 'community.lexicon.calendar.event#hybrid',
} as const;

/** `status` values for `community.lexicon.calendar.event`. */
export const CALENDAR_EVENT_STATUS = {
  scheduled: 'community.lexicon.calendar.event#scheduled',
  planned: 'community.lexicon.calendar.event#planned',
  cancelled: 'community.lexicon.calendar.event#cancelled',
  postponed: 'community.lexicon.calendar.event#postponed',
  rescheduled: 'community.lexicon.calendar.event#rescheduled',
} as const;

export interface CalendarEventRecordInput {
  title: string;
  description?: string | null;
  spaceUrl: string;
  /** ISO datetime string for the show's scheduled start. */
  startsAt: string;
  status?: string;
}

export interface PublishCalendarEventInput extends CalendarEventRecordInput {
  session: BlueskySessionLike;
  /** Record key; stable per space so a later update targets the same record. */
  rkey: string;
  correlationId?: string;
}

export interface UpdateCalendarEventStatusInput extends CalendarEventRecordInput {
  session: BlueskySessionLike;
  rkey: string;
  status: string;
  correlationId?: string;
}

export interface CalendarEventResult {
  ok: boolean;
  record?: unknown;
  uri?: string;
  cid?: string;
  error?: string;
}

/**
 * Build the record payload for a `community.lexicon.calendar.event` record.
 * Exported for tests.
 */
export function buildCalendarEventRecord(
  input: CalendarEventRecordInput
): Record<string, unknown> {
  return {
    $type: CALENDAR_EVENT_COLLECTION,
    name: input.title,
    description: input.description || input.title,
    startsAt: input.startsAt,
    mode: CALENDAR_EVENT_MODE.virtual,
    status: input.status ?? CALENDAR_EVENT_STATUS.scheduled,
    uris: [{ uri: input.spaceUrl }],
    createdAt: new Date().toISOString(),
  };
}

/**
 * Publish a `community.lexicon.calendar.event` record in the host's own repo
 * for a scheduled show, so other atproto apps can see it as a native event.
 */
export async function publishCalendarEvent(
  input: PublishCalendarEventInput
): Promise<CalendarEventResult> {
  const { logger } = await import('@/lib/logger');
  const log = logger.child({ correlationId: input.correlationId, did: input.session.did });
  if (!input.session.did) {
    log.warn('atproto.calendar_event.publish.missing_did');
    return { ok: false, error: 'Session is missing user DID.' };
  }
  if (!input.spaceUrl) {
    log.warn('atproto.calendar_event.publish.missing_space_url');
    return { ok: false, error: 'spaceUrl is required.' };
  }
  if (!input.startsAt) {
    log.warn('atproto.calendar_event.publish.missing_starts_at');
    return { ok: false, error: 'startsAt is required.' };
  }
  try {
    const session = await resolveOAuthSession(input.session.did);
    const agent = agentFor(session);
    const { data } = await agent.com.atproto.repo.putRecord({
      repo: input.session.did,
      collection: CALENDAR_EVENT_COLLECTION,
      rkey: input.rkey,
      record: buildCalendarEventRecord(input),
    });
    log.info('atproto.calendar_event.publish.success', { uri: data.uri });
    return { ok: true, record: data, uri: data.uri, cid: data.cid };
  } catch (err) {
    log.error('atproto.calendar_event.publish.failed', { err });
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Failed to publish calendar event record.',
    };
  }
}

/**
 * Re-publish a host's `community.lexicon.calendar.event` record with a new
 * `status` (e.g. `#cancelled` when the show is deleted). `putRecord` replaces
 * the whole record, so the caller passes the current title/description/
 * spaceUrl/startsAt back in alongside the new status.
 */
export async function updateCalendarEventStatus(
  input: UpdateCalendarEventStatusInput
): Promise<CalendarEventResult> {
  const { logger } = await import('@/lib/logger');
  const log = logger.child({ correlationId: input.correlationId, did: input.session.did });
  if (!input.session.did) {
    log.warn('atproto.calendar_event.update.missing_did');
    return { ok: false, error: 'Session is missing user DID.' };
  }
  try {
    const session = await resolveOAuthSession(input.session.did);
    const agent = agentFor(session);
    const { data } = await agent.com.atproto.repo.putRecord({
      repo: input.session.did,
      collection: CALENDAR_EVENT_COLLECTION,
      rkey: input.rkey,
      record: buildCalendarEventRecord(input),
    });
    log.info('atproto.calendar_event.update.success', { uri: data.uri });
    return { ok: true, record: data, uri: data.uri, cid: data.cid };
  } catch (err) {
    log.error('atproto.calendar_event.update.failed', { err });
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Failed to update calendar event record.',
    };
  }
}

interface GetBlocksPage {
  blocks?: Array<{ did?: string }>;
  cursor?: string;
}

const FEED_POST_COLLECTION = 'app.bsky.feed.post';

/** `app.bsky.feed.post`'s own server-side limits on `text`. */
const MAX_POST_GRAPHEMES = 300;
const MAX_POST_BYTES = 3000;
const TRUNCATION_ELLIPSIS = '…';

function graphemeSegments(text: string): string[] {
  return Array.from(new Intl.Segmenter().segment(text), (s) => s.segment);
}

function fitsPostLimits(text: string): boolean {
  return (
    graphemeSegments(text).length <= MAX_POST_GRAPHEMES &&
    new TextEncoder().encode(text).length <= MAX_POST_BYTES
  );
}

/**
 * Shorten `title` (never `prefix`/`suffix`, so the link in `suffix` always
 * survives) until `prefix + title + suffix` fits both of a post's limits,
 * appending an ellipsis when it had to cut. Without this, a title near the
 * app's own 200-character limit (src/app/api/spaces/route.ts) can push the
 * composed post over 300 graphemes, `createRecord` rejects it, and the
 * watcher burns its retry budget without ever posting. Assumes `prefix` and
 * `suffix` alone already fit — callers that can shrink `suffix` (dropping
 * tags, say) should do so first with `fitsPostLimits`.
 */
function truncateTitleForPost(title: string, prefix: string, suffix: string): string {
  const fits = (candidate: string): boolean => fitsPostLimits(`${prefix}${candidate}${suffix}`);
  if (fits(title)) return title;
  let segments = graphemeSegments(title);
  while (segments.length > 0 && !fits(segments.join('') + TRUNCATION_ELLIPSIS)) {
    segments = segments.slice(0, -1);
  }
  return segments.join('') + TRUNCATION_ELLIPSIS;
}

export interface PopularShowAnnouncementInput {
  title: string;
  hostHandle: string;
  tags: string[];
  spaceUrl: string;
  createdAt?: string;
}

/**
 * Build the text and link facet for the popular-show watcher's announcement
 * post (issue #175). The handle and tags are plain text — only the link is
 * a facet, since a tappable `@mention` needs its DID resolved first and
 * that's not worth a network round trip for an unattended cron post.
 */
export function buildPopularShowAnnouncementRecord(
  input: PopularShowAnnouncementInput
): Record<string, unknown> {
  const prefix = '🎙️ "';
  const buildSuffix = (tagsLine: string) =>
    `" just went live with @${input.hostHandle}${tagsLine}\n\n${input.spaceUrl}`;
  let tagsLine = input.tags.length > 0 ? ` — ${input.tags.join(', ')}` : '';
  let suffix = buildSuffix(tagsLine);
  // Tags are the most droppable part of the post: if even an empty title
  // doesn't fit alongside them (an unusually long custom-domain handle, say
  // — Bluesky handles aren't length-bounded by this app), drop them before
  // truncating the title, which would otherwise have no room left at all.
  if (tagsLine && !fitsPostLimits(`${prefix}${suffix}`)) {
    tagsLine = '';
    suffix = buildSuffix(tagsLine);
  }
  const title = truncateTitleForPost(input.title, prefix, suffix);
  const text = `${prefix}${title}${suffix}`;
  const encoder = new TextEncoder();
  const byteStart = encoder.encode(
    text.slice(0, text.lastIndexOf(input.spaceUrl))
  ).length;
  const byteEnd = byteStart + encoder.encode(input.spaceUrl).length;
  return {
    $type: FEED_POST_COLLECTION,
    text,
    facets: [
      {
        index: { byteStart, byteEnd },
        features: [{ $type: 'app.bsky.richtext.facet#link', uri: input.spaceUrl }],
      },
    ],
    createdAt: input.createdAt ?? new Date().toISOString(),
  };
}

export interface PublishPopularShowAnnouncementInput extends PopularShowAnnouncementInput {
  session: AppPasswordSession;
  correlationId?: string;
}

/**
 * Post the popular-show watcher's announcement as a new `app.bsky.feed.post`
 * from the rabble.radio account — an app-password session like
 * `publishAppProfile`, not a host's OAuth one, since this is the service's
 * own account announcing someone else's show.
 */
export async function publishPopularShowAnnouncement(
  input: PublishPopularShowAnnouncementInput
): Promise<LiveStatusResult> {
  const { logger } = await import('@/lib/logger');
  const log = logger.child({ correlationId: input.correlationId, did: input.session.did });
  const record = buildPopularShowAnnouncementRecord(input);
  // truncateTitleForPost assumes prefix+suffix alone already fit; an
  // unusually long handle can still leave the built text over the post
  // limits even after dropping the title and the tags. Catch that here,
  // explicitly, rather than sending `createRecord` text it will reject.
  if (!fitsPostLimits(record.text as string)) {
    log.error('atproto.popular_show_announcement.text_too_long', {
      length: (record.text as string).length,
    });
    return { ok: false, error: 'Announcement text exceeds the Bluesky post limit.' };
  }
  try {
    const agent = new Agent(fetchHandlerForAppPasswordSession(input.session));
    const { data } = await agent.com.atproto.repo.createRecord({
      repo: input.session.did,
      collection: FEED_POST_COLLECTION,
      record,
    });
    log.info('atproto.popular_show_announcement.success', { uri: data.uri });
    return { ok: true, record: data, uri: data.uri };
  } catch (err) {
    log.error('atproto.popular_show_announcement.failed', { err });
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Failed to publish popular show announcement.',
    };
  }
}

/** A mention, reply or quote notification, narrowed to what the mentions watcher stores. */
export interface MentionNotification {
  uri: string;
  authorDid: string;
  authorHandle: string;
  reason: string;
  /** The post's own text, when the notification record carried it. */
  text: string | null;
  indexedAt: string;
}

/**
 * Fetch the one most-recent page of mention/reply/quote notifications for
 * the mentions watcher (issue #670), from the given app-password session.
 * No cursor is kept between ticks: the caller dedups by `uri` instead
 * (`BlueskyMention.uri`), so a missed tick never loses a mention and a
 * repeated one never double-inserts.
 */
export async function listMentionNotifications(
  session: AppPasswordSession
): Promise<MentionNotification[]> {
  const agent = new Agent(fetchHandlerForAppPasswordSession(session));
  const { data } = await agent.app.bsky.notification.listNotifications({
    reasons: ['mention', 'reply', 'quote'],
  });
  return data.notifications.map((n) => ({
    uri: n.uri,
    authorDid: n.author.did,
    authorHandle: n.author.handle,
    reason: n.reason,
    text: typeof n.record.text === 'string' ? n.record.text : null,
    indexedAt: n.indexedAt,
  }));
}

/**
 * Search the one most-recent page of public posts linking to `domain` (the
 * site-link watcher, issue #671), from the given app-password session. The
 * filtering is the lexicon's own typed `domain` param, not text parsing: the
 * `q` the lexicon requires is sent as `*`, the same "match everything" value
 * the search backend's own query parser falls back to once a query has no
 * free-text left in it (e.g. after pulling a `domain:`/`from:` facet out of
 * `q` and finding nothing else), so the domain param alone decides the
 * result set. `sort: 'latest'` is the lexicon's own documented default, but
 * named explicitly since a watcher that takes one uncursored page per tick
 * depends on it: `'top'` (engagement-ranked) would silently miss a fresh,
 * low-engagement link post once older high-engagement ones fill the page.
 * Like `listMentionNotifications`, no cursor is kept between ticks: the
 * caller dedups by `uri` instead.
 */
export async function listLinkPosts(
  session: AppPasswordSession,
  domain: string
): Promise<MentionNotification[]> {
  const agent = new Agent(fetchHandlerForAppPasswordSession(session));
  const { data } = await agent.app.bsky.feed.searchPosts({ q: '*', domain, sort: 'latest' });
  return data.posts.map((p) => ({
    uri: p.uri,
    authorDid: p.author.did,
    authorHandle: p.author.handle,
    reason: 'link',
    text: typeof p.record.text === 'string' ? p.record.text : null,
    indexedAt: p.indexedAt,
  }));
}

const BLOCKS_PAGE_SIZE = 100;
const ACTIVITY_SUBSCRIPTIONS_PAGE = 100;
/**
 * Per-user time budget for the bell read (issue #980). The list is read
 * through the user's own PDS, which they may run themselves, so a hostile
 * or hung PDS must not be able to hold the resync tick: the whole read
 * races this deadline and gives up (null) when it expires.
 */
export const ACTIVITY_SUBSCRIPTIONS_BUDGET_MS = 10_000;
/**
 * How far past "now" a resync token's `expires_at` must be before the resync
 * read is allowed to proceed (issue #997). The library auto-refreshes a token
 * once it is within ~10–40s of expiry, so a margin larger than that window
 * guarantees the read can never trigger a refresh of the user's grant.
 */
export const RESYNC_REFRESH_MARGIN_MS = 60_000;

/**
 * The DIDs the user has turned the Bluesky notification bell on for
 * (activity subscriptions, issue #977), read through the user's OAuth
 * session. Unlike fetchBlockedDids this never throws: it returns null when
 * the list can't be read (expired or missing session, AppView error, a
 * failed page mid-way, a list longer than `max`, more pages than the cap
 * below, or the read outliving its time budget) so callers can leave
 * whatever notify flags they have in place instead of guessing.
 *
 * `refresh` controls whether the read may refresh a stale token (issue
 * #984). It defaults to the library's auto behaviour (refresh only if the
 * token is about to expire). The resync cron passes `false`: it must never
 * refresh a token on a user's behalf, and it skips users whose token is
 * already stale rather than making an authenticated call on their behalf.
 */
export async function fetchActivitySubscriptions(
  did: string,
  max = 2000,
  budgetMs: number = ACTIVITY_SUBSCRIPTIONS_BUDGET_MS,
  refresh: boolean = true
): Promise<Set<string> | null> {
  // The read goes through the user's own PDS, which they may run
  // themselves, so it races a deadline that resolves to "unreadable"
  // instead of waiting on a PDS that never answers (issue #980).
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), budgetMs);
  });
  try {
    return await Promise.race([readActivitySubscriptions(did, max, refresh), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Read a user's bell list for the daily follow resync (issue #984). Unlike
 * the generic read above, this never refreshes the user's token: it restores
 * the session without a refresh, proceeds only when the token is known to be
 * valid with margin (see `readActivitySubscriptions`), and reads the bell list
 * through a fetch handler that never refreshes — not on a near-expiry token
 * and not on a 401 (issue #997). It returns null (leaving the notify flags
 * untouched) whenever it can't read the list without refreshing, so a
 * signed-out or dormant user's grant is not kept alive by the cron.
 */
export function fetchActivitySubscriptionsForResync(
  did: string
): Promise<Set<string> | null> {
  return fetchActivitySubscriptions(did, 2000, ACTIVITY_SUBSCRIPTIONS_BUDGET_MS, false);
}

async function readActivitySubscriptions(
  did: string,
  max: number,
  refresh = true
): Promise<Set<string> | null> {
  let session: OAuthSessionLike;
  try {
    // `false` means "never refresh": the resync cron must not keep a
    // dormant user's grant alive by renewing their token (issue #984).
    session = await resolveOAuthSession(did, refresh ? undefined : false);
  } catch {
    return null;
  }
  // When we're not allowed to refresh, only proceed if the token is known to
  // be valid with margin: `expired` must be strictly `false` (an unknown
  // expiry — `undefined` — is not "known valid"), and the token must outlive
  // the library's auto-refresh window so the read can never trigger a refresh
  // (issue #997). Otherwise a dormant or near-expiry token would keep a
  // dormant user's grant alive (issue #984). A session that cannot report its
  // token's validity at all can't prove the token is still valid, so the read
  // fails closed rather than sending a possibly-stale token to the PDS.
  if (!refresh) {
    if (typeof session.getTokenInfo !== 'function') return null;
    const info = await session.getTokenInfo(false);
    if (info?.expired !== false) return null;
    const expiresAt = info.expiresAt?.getTime?.();
    if (expiresAt == null || expiresAt - Date.now() < RESYNC_REFRESH_MARGIN_MS) {
      return null;
    }
  }
  const agent = agentForResync(session, refresh);
  // A null agent means a no-refresh handler could not be built (the session
  // lacks the internals it needs); fail the read closed rather than fall back
  // to a handler that might refresh the token (issue #1000).
  if (!agent) return null;
  const out: string[] = [];
  let cursor: string | undefined;
  // A page cap as well as the DID cap: a PDS answering one subscription
  // per page with a cursor would otherwise drive one request per DID up
  // to `max` (issue #980).
  const maxPages = Math.ceil(max / ACTIVITY_SUBSCRIPTIONS_PAGE);
  let pages = 0;
  try {
    for (;;) {
      if (pages >= maxPages) return null;
      const { data } = await agent.app.bsky.notification.listActivitySubscriptions({
        limit: ACTIVITY_SUBSCRIPTIONS_PAGE,
        cursor,
      });
      pages += 1;
      const page = data.subscriptions;
      for (const sub of page) {
        if (typeof sub.did === 'string') out.push(sub.did);
      }
      // A list longer than `max` can't be represented by the caller's Set,
      // and a truncated one would wrongly mute every host past the cut, so
      // treat it as unreadable rather than acting on a partial list.
      if (out.length > max) return null;
      if (!data.cursor || page.length === 0) break;
      cursor = data.cursor;
    }
  } catch {
    // A partial list would be worse than none: applying it would turn the
    // flag off for every host past the failure point.
    return null;
  }
  return new Set(out);
}

/**
 * Page through the signed-in user's own block list. Unlike follows,
 * `app.bsky.graph.getBlocks` is scoped to the authenticated caller (there's
 * no `actor` param), so this needs the OAuth session rather than a plain
 * fetch. Throws when the session can't be restored or Bluesky errors.
 */
export async function fetchBlockedDids(did: string, max = 2000): Promise<string[]> {
  const session = await resolveOAuthSession(did);
  const agent = agentFor(session);
  const out: string[] = [];
  let cursor: string | undefined;
  while (out.length < max) {
    const { data: page } = await agent.app.bsky.graph.getBlocks({
      limit: BLOCKS_PAGE_SIZE,
      cursor,
    });
    const got: string[] = [];
    for (const b of page.blocks ?? []) {
      if (typeof b.did === 'string') got.push(b.did);
    }
    out.push(...got);
    if (!page.cursor || got.length === 0) break;
    cursor = page.cursor;
  }
  return out.slice(0, max);
}
