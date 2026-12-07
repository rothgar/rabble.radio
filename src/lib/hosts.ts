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
import {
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
async function currentHandleFor(did: string): Promise<string | null> {
  try {
    const doc = await resolveDidDocument(did);
    const handle = handleFromDidDocument(doc);
    if (handle === 'handle.invalid') return null;
    const forwardDid = await resolveHandleToDid(handle);
    return forwardDid === did ? handle : null;
  } catch {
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
 * page of its own.
 */
export async function resolveHostByIdentifier(identifier: string): Promise<ResolvedHost | null> {
  const trimmed = identifier.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('did:')) {
    if (isSystemHost(trimmed)) return null;
    const user = await prisma.user.findUnique({ where: { did: trimmed } });
    if (!user) return null;
    const currentHandle = await currentHandleFor(trimmed);
    await refreshCachedHandle(trimmed, user.handle, currentHandle);
    return { user: toResolvedUser(user, currentHandle ?? user.handle), redirectHandle: null };
  }

  let liveDid: string | null = null;
  try {
    liveDid = await resolveHandleToDid(trimmed);
  } catch {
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
    const currentHandle = await currentHandleFor(liveDid);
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
  const currentHandle = await currentHandleFor(cached.did);
  if (!currentHandle) return null;
  await refreshCachedHandle(cached.did, cached.handle, currentHandle);
  const redirectHandle = currentHandle.toLowerCase() === trimmed.toLowerCase() ? null : currentHandle;
  return { user: toResolvedUser(cached, currentHandle), redirectHandle };
}
