// src/lib/hosts.ts
//
// Service functions for the "Top Hosts" page and each host's own public
// page (issue #680). Ranks space hosts by how engaged their rooms are (live
// audience + speakers + reactions) and surfaces any upcoming scheduled
// spaces so people can grab calendar reminders.

import { prisma } from '@/lib/db';
import { SPACE_STATUS, spaceInclude, withTags, type SpaceWithHost } from '@/lib/spaces';
import { isSystemHost } from '@/lib/system-host';
import { SPACE_AUDIENCE } from '@/lib/audience';
import { planBadgesFor, type PlanBadge } from '@/lib/plans';
import { logger } from '@/lib/logger';
import {
  HandleNotFoundError,
  HandleLookupError,
  handleFromDidDocument,
  resolveDidDocument,
  resolveHandleToDid,
} from '@/lib/atproto-runtime';

export interface TopHost {
  /** Host profile (public fields only). */
  host: {
    did: string;
    handle: string;
    displayName: string | null;
    avatarUrl: string | null;
    /** True once this host has received at least one verified Stripe tip. */
    isSupporter: boolean;
    /** The avatar-ring mark for a paid plan (issue #585), or null. */
    planBadge: PlanBadge | null;
  };
  /** Sum of listener + speaker + reaction counts across the host's visible spaces. */
  popularity: number;
  /** Scheduled spaces with a `scheduledAt` in the future, soonest first. */
  upcoming: SpaceWithHost[];
}

export interface GetTopHostsOptions {
  /** Never rank this host — used to hide the viewer from their own list. */
  excludeDid?: string | null;
  /** Never rank these hosts — the viewer's Bluesky blocks. */
  blockedDids?: Set<string>;
}

/**
 * Rank the top space hosts. Hosts with upcoming scheduled spaces are boosted
 * to the top (so people can set reminders), then hosts are ranked by the total
 * popularity of their non-expired spaces. Returns at most `limit` hosts.
 */
export async function getTopHosts(
  limit = 10,
  now: Date = new Date(),
  opts: GetTopHostsOptions = {}
): Promise<TopHost[]> {
  const rows = await prisma.space.findMany({
    where: { status: { not: SPACE_STATUS.EXPIRED } },
    include: spaceInclude,
  });
  const spaces = rows.map(withTags);

  const byHost = new Map<string, TopHost>();
  for (const s of spaces) {
    // The reserved system host (issue #265) isn't a real host to rank.
    if (isSystemHost(s.hostId)) continue;
    if (s.hostId === opts.excludeDid || opts.blockedDids?.has(s.hostId)) continue;
    // A restricted show (issue #331) never feeds the public leaderboard.
    if (s.audience !== SPACE_AUDIENCE.PUBLIC) continue;
    let entry = byHost.get(s.hostId);
    if (!entry) {
      entry = {
        host: {
          did: s.host.did,
          handle: s.host.handle,
          displayName: s.host.displayName,
          avatarUrl: s.host.avatarUrl,
          isSupporter: Boolean(s.host.firstTipAt),
          planBadge: null,
        },
        popularity: 0,
        upcoming: [],
      };
      byHost.set(s.hostId, entry);
    }
    entry.popularity += s.listenerCount + s.speakerCount + s.reactionCount;
    if (
      s.status === SPACE_STATUS.SCHEDULED &&
      s.scheduledAt &&
      s.scheduledAt.getTime() > now.getTime()
    ) {
      entry.upcoming.push(s);
    }
  }

  const hosts = Array.from(byHost.values());
  for (const h of hosts) {
    h.upcoming.sort(
      (a, b) =>
        (a.scheduledAt?.getTime() ?? 0) - (b.scheduledAt?.getTime() ?? 0)
    );
  }
  hosts.sort((a, b) => {
    const aUp = a.upcoming.length > 0 ? 1 : 0;
    const bUp = b.upcoming.length > 0 ? 1 : 0;
    if (aUp !== bUp) return bUp - aUp;
    return b.popularity - a.popularity;
  });

  // Only the page's worth: two queries for at most `limit` hosts, after the
  // ranking has already thrown the rest away (issue #585).
  const ranked = hosts.slice(0, limit);
  const badges = await planBadgesFor(ranked.map((h) => h.host.did)).catch(
    () => new Map<string, PlanBadge>()
  );
  for (const h of ranked) h.host.planBadge = badges.get(h.host.did) ?? null;
  return ranked;
}

export interface ResolvedHostUser {
  did: string;
  handle: string;
  displayName: string | null;
  avatarUrl: string | null;
  firstTipAt: Date | null;
}

export interface ResolvedHost {
  user: ResolvedHostUser;
  /**
   * Set when `identifier` was a handle that isn't this DID's current one:
   * the caller should permanently redirect to `/hosts/<redirectHandle>`.
   */
  redirectHandle: string | null;
}

type HostRow = {
  did: string;
  handle: string;
  displayName: string | null;
  avatarUrl: string | null;
  firstTipAt: Date | null;
};

function toResolvedUser(row: HostRow, handle: string): ResolvedHostUser {
  return {
    did: row.did,
    handle,
    displayName: row.displayName,
    avatarUrl: row.avatarUrl,
    firstTipAt: row.firstTipAt,
  };
}

/**
 * The DID's current handle, read from its own DID document and confirmed
 * bidirectionally — never the cached `User.handle`, which can be stale or
 * (once released) belong to someone else, and never the document's
 * `alsoKnownAs` alone, which is only the DID controller's own claim: any
 * account can set it to someone else's handle. A claim counts only once it
 * also resolves forward to this same DID (the same check
 * `identityResolver.resolve` makes at sign-in, in
 * src/lib/atproto-runtime.ts). Null on any resolution failure or mismatch:
 * an inability to check is never treated as confirmation (same rule
 * `resolveDidMigrationTarget` follows in src/lib/atproto-runtime.ts).
 */
async function currentHandleFor(did: string, quality: ResolutionQuality): Promise<string | null> {
  try {
    // One timeout for the whole chain, not one per fetch: a hung `did:web`
    // host's own server must not be able to hold a page render open just
    // because the second call got a fresh clock (issue #711).
    const signal = AbortSignal.timeout(IDENTITY_RESOLUTION_TIMEOUT_MS);
    return await withTimeout(
      (async () => {
        const doc = await resolveDidDocument(did, { signal });
        const handle = handleFromDidDocument(doc);
        if (handle === 'handle.invalid') return null;
        const forwardDid = await resolveHandleToDid(handle, { signal });
        return forwardDid === did ? handle : null;
      })(),
      IDENTITY_RESOLUTION_TIMEOUT_MS,
      'hosts.current_handle_timeout'
    );
  } catch {
    // A thrown network error or the timeout above lands here, but so can a
    // *completed* `HandleLookupError` (issue #741) — the forward check above
    // resolves the DID document's own claimed handle, which can itself be an
    // unresolvable custom domain. Either way this function's job is to
    // confirm the claim, not to resolve the original identifier, so any
    // failure here — settled 400 included — is treated the same as a failed
    // check: `null`, uncached. `RESOLUTION_NEGATIVE_TTL_MS` only ever applies
    // to the identifier's own top-level resolution
    // (`resolveHostByIdentifierUncached`'s own catch, below); see
    // `ResolutionQuality` for why that distinction matters to the cache.
    quality.ttlMs = null;
    return null;
  }
}

async function refreshCachedHandle(
  did: string,
  cachedHandle: string,
  currentHandle: string | null
): Promise<void> {
  if (!currentHandle || currentHandle === cachedHandle) return;
  await prisma.user.update({ where: { did }, data: { handle: currentHandle } }).catch(() => undefined);
}

// Every lookup below costs at least one atproto handle resolution plus one
// DID-document fetch, each an outbound request to bsky.social or the host's
// own server. An anonymous `GET /hosts/<x>` or `GET /podcast/<x>/feed.xml`
// does this on every view, and the host page itself calls the resolver
// twice per view (`generateMetadata` and the page body) — so a crawler, a
// loop over `/hosts/<random>`, or just normal repeat traffic turns into
// that same multiple of outbound calls (issue #711). `resolveHostByIdentifier`
// below caches the resolution (including a miss) per identifier for a short
// window, keyed on the in-flight promise so two calls that land before the
// first settles share it rather than racing their own resolutions; that
// same window is what keeps `refreshCachedHandle`'s write off the read path
// for repeat views, since a cache hit never reaches it.
const IDENTITY_RESOLUTION_TIMEOUT_MS = 5_000;
// The whole cached chain, D1 queries included, gets a longer ceiling than a
// single atproto call: it's what bounds a *cache-hit* awaiter (see
// `withAwaiterTimeout` below), not just the fetches, so it has to comfortably
// outlast the worst legitimate (non-hung) uncached chain rather than race it.
// The handle branch of `resolveHostByIdentifierUncached` runs the top-level
// `resolveHandleToDid` and then `currentHandleFor` *sequentially*, each its
// own `IDENTITY_RESOLUTION_TIMEOUT_MS`-bounded chain — so the worst real
// case is two of those back to back, plus D1 round-trips, not one.
const RESOLUTION_AWAIT_TIMEOUT_MS = 2 * IDENTITY_RESOLUTION_TIMEOUT_MS + 2_000;
const RESOLUTION_CACHE_TTL_MS = 5 * 60 * 1000;
// A "no such handle" that is *not* the resolver's authoritative
// `HandleNotFound` answer — e.g. a 400 `InvalidRequest` where the resolver's
// own upstream lookup of a custom-domain handle failed (issue #741) — is a
// "can't confirm right now", not a confirmed negative. Cache it, but only
// briefly, so a resolver that recovers is picked up quickly instead of being
// masked for the full window.
const RESOLUTION_NEGATIVE_TTL_MS = 30 * 1000;
// A crawler or a loop over /hosts/<random> is exactly the abuse this cache
// also has to survive: each distinct identifier is its own cache key, so
// without a cap the cache itself would grow without bound. Capped size over
// a cache window means an identifier can be evicted before it expires under
// sustained abuse, trading a few extra resolutions for a bounded cache.
const RESOLUTION_CACHE_MAX_ENTRIES = 2_000;
// The longest a *healthy* (non-hung) resolution can take: the handle branch
// runs two sequential IDENTITY_RESOLUTION_TIMEOUT_MS-bounded steps back to
// back, so a healthy chain settles well under RESOLUTION_AWAIT_TIMEOUT_MS. An
// in-flight entry older than this is hung, not merely slow, so a new caller
// starts its own resolution instead of joining it (issue #732).
const HEALTHY_RESOLUTION_CEILING_MS = 2 * IDENTITY_RESOLUTION_TIMEOUT_MS;

const TIMED_OUT = Symbol('host-identity-resolution-timeout');

/**
 * Race a call against a plain timer, not just an `AbortSignal` passed
 * alongside it: an unresponsive endpoint only settles the call early if
 * whatever's between here and the socket actually honours the signal, and a
 * page render can't be left to find out the hard way (issue #711).
 */
async function withTimeout<T>(promise: Promise<T>, ms: number, event: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  try {
    const result = await Promise.race([promise, timeout]);
    if (result === TIMED_OUT) {
      logger.warn(event, { timeoutMs: ms });
      throw new Error(`${event} timed out after ${ms}ms`);
    }
    return result;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Returned by `resolveHostByIdentifier` (via `withAwaiterTimeout`) when a
 * resolution could not complete within its awaiter timeout. Deliberately
 * distinct from a genuine miss (`null`): a timeout means "we couldn't tell you
 * yet" (retry later — a 503 with `Retry-After` on the feed, an error state on
 * the page), not "no such host" (a 404). Conflating the two was what let a
 * single hung registration masquerade as a missing host (issue #732).
 */
export const RESOLUTION_TIMEOUT = Object.freeze({ __resolutionTimeout: true as const });
export type ResolutionTimeout = typeof RESOLUTION_TIMEOUT;

/**
 * Type guard for the timeout sentinel. A plain `resolved === RESOLUTION_TIMEOUT`
 * does not narrow the `ResolvedHost | ResolutionTimeout | null` union for the
 * compiler, so consumers use this to recover a concrete `ResolvedHost` after
 * ruling out the timeout case.
 */
export function isResolutionTimeout(
  result: ResolvedHost | ResolutionTimeout | null
): result is ResolutionTimeout {
  return result === RESOLUTION_TIMEOUT;
}

/**
 * Bounds one caller's wait on a (possibly shared, possibly cached) resolution
 * promise, independent of whatever happens to that promise itself. A cached
 * promise's D1 queries run on the *registering* request's own Prisma client
 * (`src/lib/db.ts` keys that client per request `ExecutionContext`, issue
 * #214); if that request's context is torn down before its queries settle,
 * the Workers runtime can leave the promise permanently unsettled ("hung",
 * issue #128) — and every other request that hit the cache and is awaiting
 * that same promise would otherwise hang with it. Racing per caller, every
 * time, is what keeps one dead context from taking every cache-hit awaiter
 * down with it (see the REVIEW.md note on this file).
 *
 * A hung promise is also a hung *cache entry*: left in place, every later
 * caller for the same identifier would wait out this same timeout again for
 * the rest of the TTL, turning one dropped connection into a standing 404
 * for that host's page and feed (caught by the security audit on #711).
 * Evicting it here — only if the cache still points at this exact promise,
 * never a newer registration that already replaced it — lets the next call
 * start a fresh resolution instead of joining the same dead one.
 *
 * On timeout it resolves to `RESOLUTION_TIMEOUT` (not `null`) so a caller can
 * tell "we couldn't resolve this yet" (temporary — retry) from a genuine
 * "no such host" miss (issue #732).
 */
function withAwaiterTimeout(
  key: string,
  promise: Promise<ResolvedHost | null>
): Promise<ResolvedHost | ResolutionTimeout | null> {
  return withTimeout(promise, RESOLUTION_AWAIT_TIMEOUT_MS, 'hosts.resolution_timeout').catch(() => {
    if (resolutionCache.get(key)?.promise === promise) resolutionCache.delete(key);
    return RESOLUTION_TIMEOUT;
  });
}

type CachedResolution = {
  promise: Promise<ResolvedHost | null>;
  expiresAt: number;
  /** When this resolution started, so a caller can tell a hung entry (in flight past a healthy chain's ceiling) from a merely slow one. */
  startedAt: number;
  /** True once the promise has settled (resolved or rejected); a settled entry is a confirmed answer, not an in-flight wait. */
  settled: boolean;
};
let resolutionCache = new Map<string, CachedResolution>();
// How long the settled result of a resolution may be cached, in ms. Starts at
// the full window and is only ever *lowered* as a step turns out to be less
// authoritative than assumed:
//   - `RESOLUTION_CACHE_TTL_MS`  — a confirmed answer (or the resolver's own
//                                  authoritative "no such handle");
//   - `RESOLUTION_NEGATIVE_TTL_MS` — a 400 that is *not* an authoritative
//     "no such handle" (issue #741): cache it, but only briefly;
//   - `null` — the check itself failed (a network error, timeout or 5xx), so
//     the answer rests on an inability to check rather than a completed
//     check, and must not be cached at all (also caught by the security
//     audit on #711). "An inability to check is never treated as
//     confirmation."
type ResolutionQuality = { ttlMs: number | null };

// Test-only: reset the module-level cache so unit tests don't leak a
// resolution across cases that reuse the same identifier. Not exported via
// the public API surface.
export function __resetHostResolutionCacheForTests(): void {
  resolutionCache = new Map();
}

/**
 * Resolve a `/hosts/[handle]` URL segment to a host, keyed by DID (issue
 * #680). `identifier` may be the DID itself (always authoritative, no
 * redirect) or a handle: resolved to a DID through atproto identity
 * resolution and then checked back against that DID's own document, never
 * trusted from the cached `User.handle` alone — the cache can be stale, or
 * (once a released handle is reclaimed) point at the wrong person.
 *
 * A handle resolving forward to a DID (`resolveHandleToDid`) only proves
 * that handle's own DNS/well-known record claims the DID — anyone who
 * controls a domain can point it at someone else's DID with no say from
 * that DID at all. So a handle is only ever shown, redirected to, or
 * written to `User.handle` once `currentHandleFor` independently confirms
 * the DID's own document agrees; otherwise the identifier is used purely as
 * a lookup key and the previously-confirmed cached handle is what's shown.
 *
 * Returns null when there is no `User` row for the resolved DID (nobody has
 * signed into Rabble as them) or for the reserved system host, which has no
 * page of its own. Returns `RESOLUTION_TIMEOUT` when the resolution could not
 * complete within its awaiter window (a temporary failure, not a miss), so a
 * caller can answer "try again" rather than "no such host" (issue #732).
 */
export function resolveHostByIdentifier(
  identifier: string
): Promise<ResolvedHost | ResolutionTimeout | null> {
  const trimmed = identifier.trim();
  if (!trimmed) return Promise.resolve(null);

  const now = Date.now();
  const cached = resolutionCache.get(trimmed);
  if (cached && cached.expiresAt > now) {
    // A settled entry is a confirmed answer: serve it no matter how old it is
    // (within the TTL). An unsettled one is only worth joining while it could
    // still be a healthy, in-flight resolution — once it has been in flight
    // longer than a healthy chain can take, it is hung, so start over rather
    // than wait out the full awaiter timeout on a dead promise (issue #732).
    if (cached.settled || now - cached.startedAt <= HEALTHY_RESOLUTION_CEILING_MS) {
      return withAwaiterTimeout(trimmed, cached.promise);
    }
    // Otherwise fall through and start a fresh resolution below.
  }

  if (resolutionCache.size >= RESOLUTION_CACHE_MAX_ENTRIES) {
    const oldestKey = resolutionCache.keys().next().value;
    if (oldestKey !== undefined) resolutionCache.delete(oldestKey);
  }
  const quality: ResolutionQuality = { ttlMs: RESOLUTION_CACHE_TTL_MS };
  const promise = resolveHostByIdentifierUncached(trimmed, quality);
  const entry: CachedResolution = {
    promise,
    expiresAt: now + RESOLUTION_CACHE_TTL_MS,
    startedAt: now,
    settled: false,
  };
  resolutionCache.set(trimmed, entry);
  promise.then(
    () => {
      entry.settled = true;
      // Reconcile the entry's expiry with how authoritative the settled
      // result actually turned out to be. Only touch the entry if the cache
      // still points at this exact promise, never a newer registration.
      if (resolutionCache.get(trimmed)?.promise !== promise) return;
      if (quality.ttlMs === null) {
        // The check itself failed (a network error, timeout or 5xx): the
        // answer rests on an inability to check, not a completed check, so
        // it must not be served to a later caller at all (security audit,
        // issue #711).
        resolutionCache.delete(trimmed);
      } else if (quality.ttlMs < RESOLUTION_CACHE_TTL_MS) {
        // A non-authoritative negative (issue #741): keep it, but only for
        // the shorter window the resolution earned, not the full one.
        resolutionCache.get(trimmed)!.expiresAt = Date.now() + quality.ttlMs;
      }
      // The full-TTL case needs no change: `expiresAt` was already set to
      // `now + RESOLUTION_CACHE_TTL_MS` when the entry was created.
    },
    () => {
      entry.settled = true;
      // A rejected lookup (e.g. the database itself unreachable) must not
      // poison the cache for the rest of the window either; let the next
      // call retry.
      if (resolutionCache.get(trimmed)?.promise === promise) resolutionCache.delete(trimmed);
    }
  );
  return withAwaiterTimeout(trimmed, promise);
}

async function resolveHostByIdentifierUncached(
  trimmed: string,
  quality: ResolutionQuality
): Promise<ResolvedHost | null> {
  if (trimmed.startsWith('did:')) {
    if (isSystemHost(trimmed)) return null;
    const user = await prisma.user.findUnique({ where: { did: trimmed } });
    if (!user) return null;
    const currentHandle = await currentHandleFor(trimmed, quality);
    await refreshCachedHandle(trimmed, user.handle, currentHandle);
    return { user: toResolvedUser(user, currentHandle ?? user.handle), redirectHandle: null };
  }

  let liveDid: string | null = null;
  try {
    liveDid = await withTimeout(
      resolveHandleToDid(trimmed, { signal: AbortSignal.timeout(IDENTITY_RESOLUTION_TIMEOUT_MS) }),
      IDENTITY_RESOLUTION_TIMEOUT_MS,
      'hosts.handle_resolution_timeout'
    );
  } catch (error) {
    // Three very different failures land here, and they earn different
    // windows (issue #731, #741):
    //  - `HandleNotFoundError` is the resolver's own authoritative "no such
    //    handle" (a 400 `HandleNotFound`): a completed negative answer, safe
    //    to cache for the full window, so `ttlMs` is left at the full TTL.
    //  - `HandleLookupError` is a 400 that is *not* an authoritative "no
    //    such handle" (e.g. the resolver's own DNS/.well-known lookup of a
    //    custom-domain handle failed): a "can't confirm right now", cached
    //    only briefly.
    //  - Anything else (a network error, a timeout, a 5xx) is an inability
    //    to check at all, so the result must not be cached at all.
    if (error instanceof HandleNotFoundError) {
      // authoritative negative: keep the full window
    } else if (error instanceof HandleLookupError) {
      quality.ttlMs = RESOLUTION_NEGATIVE_TTL_MS;
    } else {
      quality.ttlMs = null;
    }
    liveDid = null;
  }

  if (liveDid) {
    if (isSystemHost(liveDid)) return null;
    const user = await prisma.user.findUnique({ where: { did: liveDid } });
    if (!user) return null;
    // resolveHandleToDid only proves trimmed's own DNS/well-known record
    // points at this DID (forward-only) — anyone who controls a domain can
    // point its _atproto record at someone else's DID with no say from
    // that DID at all. Never treat trimmed itself as confirmed, or an
    // unrelated domain could get written into this host's own
    // User.handle and have every card and link on their shows redirect to
    // it. Only a handle currentHandleFor independently confirms against
    // the DID document is current; otherwise keep showing (and storing)
    // the previously-confirmed cached handle.
    const currentHandle = await currentHandleFor(liveDid, quality);
    if (!currentHandle) {
      const redirectHandle = user.handle.toLowerCase() === trimmed.toLowerCase() ? null : user.handle;
      return { user: toResolvedUser(user, user.handle), redirectHandle };
    }
    await refreshCachedHandle(liveDid, user.handle, currentHandle);
    const redirectHandle = currentHandle.toLowerCase() === trimmed.toLowerCase() ? null : currentHandle;
    return { user: toResolvedUser(user, currentHandle), redirectHandle };
  }

  // The handle doesn't currently resolve to anyone — maybe it's one this
  // host used to have. Fall back to the cache to find who, then confirm
  // through their own DID document before trusting it; never redirect on
  // the cache's say alone.
  const cached = await prisma.user.findFirst({ where: { handle: trimmed } });
  if (!cached || isSystemHost(cached.did)) return null;
  const currentHandle = await currentHandleFor(cached.did, quality);
  if (!currentHandle) return null;
  await refreshCachedHandle(cached.did, cached.handle, currentHandle);
  const redirectHandle = currentHandle.toLowerCase() === trimmed.toLowerCase() ? null : currentHandle;
  return { user: toResolvedUser(cached, currentHandle), redirectHandle };
}
