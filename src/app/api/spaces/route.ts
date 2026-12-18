// src/app/api/spaces/route.ts
//
// GET  /api/spaces  -> list spaces visible to the current viewer (hosted +
//                       active/scheduled/live). No auth required; the viewer
//                       is inferred from the session cookie when present.
// POST /api/spaces  -> create a new space; requires an authenticated session.
//
// The POST handler supports three flows:
//   - Immediate  (no startNow, no scheduledAt): creates an `active` space.
//   - Scheduled  (scheduledAt: <ISO string>): creates a `scheduled` space.
//   - Start now  (startNow: true): opens an `active` space, mints a host
//                 LiveKit token and returns it so the host lands straight in
//                 the room. The show stays OFF AIR: nothing is published to
//                 Bluesky and no recording starts until the host presses
//                 "On air" (POST /api/spaces/[id]/live). The title is
//                 optional in this flow. Without one the host's existing
//                 default-titled show is reopened for a new session (one
//                 landing page per show, many sessions) and only created
//                 when they have none; `spaceId` reopens a specific show
//                 they host. A title always creates a new show.

import { NextResponse, type NextRequest } from 'next/server';
import {
  createSpace,
  defaultPublicOrigin,
  defaultShowTitle,
  findDefaultHostedSpace,
  getSpacesForUser,
  originFromRequest,
  reopenSpace,
  resolveSpaceForUser,
  setCalendarEvent,
  SPACE_STATUS,
  toPublicSpace,
  updateSpace,
} from '@/lib/spaces';
import {
  CALENDAR_EVENT_STATUS,
  publishCalendarEvent,
  updateCalendarEventStatus,
} from '@/lib/atproto';
import {
  audienceHasMode,
  isValidAudience,
  isValidDidString,
  isRestrictedAudience,
  MAX_SHOW_INVITES,
  normalizeAudience,
  setShowInvites,
  SPACE_AUDIENCE,
} from '@/lib/audience';
import { createHostToken } from '@/lib/livekit';
import { enqueuePushEvent } from '@/lib/push-queue';
import { getCurrentUser } from '@/lib/session';
import { isAdmin } from '@/lib/admin';
import {
  checkHostEligibility,
  hostIneligibleMessage,
  MIN_FOLLOWERS,
  MIN_FOLLOWS,
} from '@/lib/host-eligibility';
import { ensureSystemHostUser, SYSTEM_HOST_DID } from '@/lib/system-host';
import { jsonError, readJson, requireUser } from '@/lib/api';
import { decoratePublicSpaces, withPlanBadges } from '@/lib/space-extras';
import { normalizeTags } from '@/lib/tags';
import { deleteShowRecord, publishShowRecord } from '@/lib/show-records';
import { prisma } from '@/lib/db';
import { canUsePaidFeatures, PAID_FEATURE_MESSAGES, PLAN_REQUIRED } from '@/lib/paid-features';
import { inviteCoHost, MAX_SHOW_COHOSTS } from '@/lib/cohosts';
import { logger } from '@/lib/logger';
import { check, ValidationError, validationErrorResponse } from '@/lib/validation';
import { creatorLocale, LOCALE_COOKIE, viewerLocale } from '@/lib/locale';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Maximum lead time (ms) accepted for `scheduledAt`. */
const SCHEDULE_MAX_DAYS = 30;
const SCHEDULE_MAX_MS = SCHEDULE_MAX_DAYS * 24 * 60 * 60 * 1000;
/** `scheduledAt` must align to this UTC minute boundary. */
const SCHEDULE_BOUNDARY_MINUTES = 15;
/** Non-admin callers can create at most this many shows per rolling hour
 *  (owner's call, issue #265), to keep the "anyone can become the host of a
 *  hostless show" feature from doubling as a spam-creation vector. */
const CREATE_RATE_LIMIT_MAX = 2;
const CREATE_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;

export async function GET(request: NextRequest): Promise<NextResponse> {
  // The stale-show sweep (one LiveKit round trip per active show) runs from
  // the cron trigger every five minutes, not here: doing it per request made
  // the listing take seconds. Visibility rules already hide expired rows.
  const user = await getCurrentUser();
  // Lists are filtered to the viewer's language (issue #1004): an explicit
  // `?locale=` (the apps), else the cookie, then Accept-Language.
  const locale = viewerLocale(
    request.nextUrl.searchParams.get('locale'),
    request.cookies.get(LOCALE_COOKIE)?.value,
    request.headers.get('accept-language')
  );
  const spaces = await getSpacesForUser(user?.did ?? null, new Date(), locale);
  const origin = originFromRequest(request);
  const decorated = await decoratePublicSpaces(
    spaces.map((s) => toPublicSpace(s, origin)),
    user?.did ?? null
  );
  return NextResponse.json({ spaces: decorated }, { status: 200 });
}

interface CreateSpaceBody {
  title?: unknown;
  description?: unknown;
  scheduledAt?: unknown;
  startNow?: unknown;
  tags?: unknown;
  /** startNow only: reopen this show (id or slug) the caller hosts. */
  spaceId?: unknown;
  /** Admin only (issue #265): create a hostless placeholder show instead of
   *  one hosted by the caller. Cannot be combined with startNow. */
  hostless?: unknown;
  /** Who may join (issue #331, multi-select issue #675): "public" (default)
   *  or a comma-joined, OR'd set of "followers", "following" and "invited".
   *  A restricted show cannot be scheduled. */
  audience?: unknown;
  /** Only while "invited" is among the audience modes: the DIDs the host
   *  named. */
  inviteDids?: unknown;
  /** Co-hosts to invite when creating a new show (issue #682): an array of
   *  `{ did, handle? }`, capped at MAX_SHOW_COHOSTS and paid-gated. */
  coHostDids?: unknown;
  /** The creator's UI locale, sent by the apps (issue #1004). The web sends
   *  none and the locale is resolved from the cookie/Accept-Language. */
  locale?: unknown;
}

interface InviteDidInput {
  did: string;
  handle: string | null;
}

/** Validate and normalize the `inviteDids` body field: an array of
 *  `{ did, handle? }`, each a valid DID string. */
function parseInviteDids(value: unknown): InviteDidInput[] {
  check(Array.isArray(value), 'inviteDids must be an array.');
  const arr = value as unknown[];
  check(arr.length <= MAX_SHOW_INVITES, `inviteDids must be ${MAX_SHOW_INVITES} or fewer.`);
  return arr.map((raw) => {
    check(raw !== null && typeof raw === 'object', 'Each invite needs a DID.');
    const entry = raw as { did?: unknown; handle?: unknown };
    check(isValidDidString(entry.did), 'Each invite needs a valid DID.');
    const handle =
      typeof entry.handle === 'string' && entry.handle.trim().length > 0
        ? entry.handle.trim().slice(0, 256)
        : null;
    return { did: entry.did as string, handle };
  });
}

/** Validate and normalize the `coHostDids` body field (issue #682): an array
 *  of `{ did, handle? }`, each a valid DID string, capped at
 *  MAX_SHOW_COHOSTS. */
function parseCoHostDids(value: unknown): InviteDidInput[] {
  check(Array.isArray(value), 'coHostDids must be an array.');
  const arr = value as unknown[];
  check(
    arr.length <= MAX_SHOW_COHOSTS,
    `coHostDids must be ${MAX_SHOW_COHOSTS} or fewer.`
  );
  return arr.map((raw) => {
    check(raw !== null && typeof raw === 'object', 'Each co-host needs a DID.');
    const entry = raw as { did?: unknown; handle?: unknown };
    check(isValidDidString(entry.did), 'Each co-host needs a valid DID.');
    const handle =
      typeof entry.handle === 'string' && entry.handle.trim().length > 0
        ? entry.handle.trim().slice(0, 256)
        : null;
    return { did: entry.did as string, handle };
  });
}

/**
 * Decide whether the supplied `scheduledAt` sits on a 15-minute UTC boundary
 * (minutes divisible by 15, zero seconds and milliseconds).
 */
function isOnScheduleBoundary(d: Date): boolean {
  return (
    d.getUTCMinutes() % SCHEDULE_BOUNDARY_MINUTES === 0 &&
    d.getUTCSeconds() === 0 &&
    d.getUTCMilliseconds() === 0
  );
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;

  const body = await readJson<CreateSpaceBody>(request);
  if (body instanceof NextResponse) return body;

  let startNow = false;
  let hostless = false;
  let rawTitle = '';
  let title = '';
  let description: string | null = null;
  let tags: string[] = [];
  let scheduledAt: Date | null = null;
  let audience: string = SPACE_AUDIENCE.PUBLIC;
  let inviteDids: InviteDidInput[] = [];
  let coHostDids: InviteDidInput[] = [];

  try {
    // ---- startNow validation (first, because it relaxes the title rule) ---
    if (body.startNow !== undefined) {
      check(typeof body.startNow === 'boolean', 'startNow must be a boolean.');
      startNow = body.startNow;
    }

    if (body.hostless !== undefined) {
      check(typeof body.hostless === 'boolean', 'hostless must be a boolean.');
      hostless = body.hostless;
    }
    check(!(hostless && startNow), 'Cannot combine hostless with startNow.');

    rawTitle = typeof body.title === 'string' ? body.title.trim() : '';
    const wantsSchedule =
      !hostless && typeof body.scheduledAt === 'string' && body.scheduledAt.trim() !== '';
    title =
      rawTitle ||
      (startNow || wantsSchedule ? defaultShowTitle(user.handle, user.displayName) : '');
    check(title, 'Title is required.');
    check(title.length <= 200, 'Title must be 200 characters or fewer.');

    description =
      typeof body.description === 'string' && body.description.trim().length > 0
        ? body.description.trim()
        : null;
    check(!description || description.length <= 2000, 'Description must be 2000 characters or fewer.');

    // Tags must be a subset of the allowed YouTube categories, up to 3.
    tags = normalizeTags(body.tags);
    check(
      !(Array.isArray(body.tags) && body.tags.length > 0 && tags.length === 0),
      'Tags must be valid YouTube categories.'
    );

    // `scheduledAt` is "provided" only when it is a non-empty string. Anything
    // else (undefined, null, empty/whitespace string) is treated as "not
    // provided" so the start-now + empty-string combination is allowed.
    const hasScheduledAtString =
      typeof body.scheduledAt === 'string' && body.scheduledAt.trim().length > 0;
    check(!(startNow && hasScheduledAtString), 'Cannot combine startNow with scheduledAt.');

    // ---- scheduledAt validation --------------------------------------------
    if (body.scheduledAt !== undefined && body.scheduledAt !== null) {
      check(typeof body.scheduledAt === 'string', 'scheduledAt must be an ISO date string.');
      const trimmed = body.scheduledAt.trim();
      // Empty string collapses to "no scheduledAt" (keeps the existing
      // behaviour where undefined/null means "create immediately").
      if (trimmed.length > 0) {
        const parsed = new Date(trimmed);
        check(!Number.isNaN(parsed.getTime()), 'scheduledAt is not a valid ISO date string.');
        const now = new Date();
        check(parsed.getTime() > now.getTime(), 'scheduledAt must be in the future.');
        check(
          parsed.getTime() <= now.getTime() + SCHEDULE_MAX_MS,
          `scheduledAt must be within ${SCHEDULE_MAX_DAYS} days.`
        );
        check(isOnScheduleBoundary(parsed), 'scheduledAt must be on a 15-minute UTC boundary.');
        scheduledAt = parsed;
      }
    }

    // ---- audience validation (issue #331, multi-select issue #675) --------
    if (body.audience !== undefined) {
      check(
        isValidAudience(body.audience),
        'audience must be "public" or a comma-joined set of "followers", "following", "invited".'
      );
      audience = normalizeAudience(body.audience);
    }
    check(!(hostless && isRestrictedAudience(audience)), 'A hostless show cannot be restricted.');
    check(
      !(isRestrictedAudience(audience) && scheduledAt !== null),
      'A restricted show cannot be scheduled.'
    );
    if (body.inviteDids !== undefined) {
      inviteDids = parseInviteDids(body.inviteDids);
    }
    if (body.coHostDids !== undefined) {
      coHostDids = parseCoHostDids(body.coHostDids);
    }
  } catch (err) {
    if (err instanceof ValidationError) return validationErrorResponse(err);
    throw err;
  }

  // The show's language is the creator's UI language (issue #1004): the
  // apps' explicit `locale`, else the locale this request resolves to
  // (cookie, then Accept-Language, as the pages do), else the creator's
  // stored locale. A client-sent `language` field is ignored on purpose.
  const language = creatorLocale(
    typeof body.locale === 'string' ? body.locale : undefined,
    request.cookies.get(LOCALE_COOKIE)?.value,
    request.headers.get('accept-language'),
    user.locale
  );

  // ---- Hostless placeholder (issue #265): admin only, its own path -------
  // No reopen/startNow, and no Bluesky publish: both assume a real host's
  // own session, which the reserved system host never has.
  if (hostless) {
    if (!isAdmin(user)) {
      return jsonError(403, 'forbidden', 'Only an admin can create a hostless show.');
    }
    try {
      await ensureSystemHostUser();
      const space = await createSpace({
        title,
        description,
        tags,
        hostId: SYSTEM_HOST_DID,
        scheduledAt,
        language,
      });
      return NextResponse.json(
        { space: await withPlanBadges(toPublicSpace(space, originFromRequest(request))) },
        { status: 201 }
      );
    } catch (err) {
      logger.error('spaces.create_hostless_failed', { err, did: user.did });
      return jsonError(500, 'create_failed', 'Failed to create space.');
    }
  }

  // ---- Paid features: scheduling and a restricted audience need a paid
  // plan, any tier (src/lib/paid-features.ts). Checked before anything is
  // created or reopened, so a refused request changes nothing.
  const wantsSchedule = !startNow && scheduledAt !== null;
  const wantsRestricted = isRestrictedAudience(audience);
  if ((wantsSchedule || wantsRestricted) && !(await canUsePaidFeatures(user))) {
    return jsonError(
      403,
      PLAN_REQUIRED,
      wantsSchedule ? PAID_FEATURE_MESSAGES.schedule : PAID_FEATURE_MESSAGES.audience
    );
  }
  // Inviting co-hosts is a paid feature too (issue #682): DJ or higher.
  if (coHostDids.length > 0 && !(await canUsePaidFeatures(user))) {
    return jsonError(403, PLAN_REQUIRED, PAID_FEATURE_MESSAGES.cohost);
  }

  // ---- Host eligibility (issue #475): at least MIN_FOLLOWERS followers and
  // MIN_FOLLOWS follows on Bluesky, admins exempt. Fails closed: a lookup
  // failure with no cache to fall back on refuses the create, since a show
  // going live unchecked is the thing this guards against.
  const eligibility = await checkHostEligibility(user, { failOpen: false });
  if (!eligibility.eligible) {
    return jsonError(
      403,
      'host_ineligible',
      hostIneligibleMessage(eligibility),
      {
        followers: eligibility.followers,
        follows: eligibility.follows,
        minFollowers: MIN_FOLLOWERS,
        minFollows: MIN_FOLLOWS,
        ...(eligibility.unknown ? { unknown: true } : {}),
      }
    );
  }

  // ---- Reuse an existing show for a new session ---------------------------
  let space;
  let reopened = false;
  if (startNow) {
    const spaceId = typeof body.spaceId === 'string' ? body.spaceId.trim() : '';
    let existing = null;
    // Only the untitled-default lookup refreshes the title on reopen: a show
    // picked by spaceId was chosen deliberately and keeps whatever title it
    // has (issue #44).
    let refreshDefaultTitle = false;
    if (spaceId) {
      const resolved = await resolveSpaceForUser(spaceId, user.did);
      if (!resolved || !resolved.isHost) {
        return jsonError(404, 'not_found');
      }
      existing = resolved.space;
    } else if (!rawTitle) {
      existing = await findDefaultHostedSpace(user.did);
      refreshDefaultTitle = true;
    }
    if (existing) {
      // A reopen that doesn't name an audience keeps the show's stored one
      // (below); when that's restricted, the plan gate above never saw it
      // (`wantsRestricted` only looked at the request body), so a host whose
      // plan lapsed since could keep reopening a restricted show forever
      // (issue #515). Checked before anything is reopened, same as the gate
      // above.
      if (
        body.audience === undefined &&
        isRestrictedAudience(existing.audience) &&
        !(await canUsePaidFeatures(user))
      ) {
        return jsonError(403, PLAN_REQUIRED, PAID_FEATURE_MESSAGES.audience);
      }
      try {
        const refreshedTitle =
          refreshDefaultTitle && existing.title !== title ? title : undefined;
        space = refreshedTitle
          ? await reopenSpace(existing.id, undefined, refreshedTitle)
          : await reopenSpace(existing.id);
        reopened = true;
        // A reopened show keeps its own audience and topics unless the
        // request names them: otherwise "Start now" from the create form
        // with no title (which reuses the host's default show) would drop
        // the topics picked and go out to whoever that show was last open
        // to.
        const reopenPatch: { audience?: string; tags?: string[] } = {};
        if (body.audience !== undefined && space.audience !== audience) reopenPatch.audience = audience;
        if (tags.length > 0) reopenPatch.tags = tags;
        if (Object.keys(reopenPatch).length > 0) {
          space = await updateSpace(space.id, reopenPatch);
        }
        if (body.audience !== undefined && audienceHasMode(audience, SPACE_AUDIENCE.INVITED)) {
          await setShowInvites(space.id, inviteDids);
        }
      } catch (err) {
        logger.error('spaces.reopen_failed', { err, spaceId: existing.id });
        return jsonError(500, 'create_failed', 'Failed to reopen show.');
      }

      // Reopening a still-`scheduled` show (startNow + spaceId, issue #44)
      // starts it now instead of at its scheduledAt, so any calendar event
      // already published for it would otherwise be left on the host's PDS
      // forever advertising the old time. Cancel it the same way DELETE
      // does; best-effort, same tolerance as the publish itself.
      if (existing.status === SPACE_STATUS.SCHEDULED && existing.calendarEventUri) {
        const result = await updateCalendarEventStatus({
          session: { did: user.did, handle: user.handle },
          rkey: existing.id,
          title: existing.title,
          description: existing.description,
          // Public on Bluesky, so always the canonical origin, never
          // whatever Host header this request carried.
          spaceUrl: `${defaultPublicOrigin()}/show/${existing.id}`,
          startsAt: (existing.scheduledAt ?? existing.createdAt).toISOString(),
          status: CALENDAR_EVENT_STATUS.cancelled,
        });
        if (!result.ok) {
          logger.warn('spaces.reopen.calendar_event_failed', {
            spaceId: existing.id,
            error: result.error,
          });
        }
        space = await setCalendarEvent(existing.id, null);
      }
    }
  }

  // ---- Create the row ---------------------------------------------------
  if (!space) {
    if (!isAdmin(user)) {
      const recentCount = await prisma.space.count({
        where: {
          hostId: user.did,
          createdAt: { gte: new Date(Date.now() - CREATE_RATE_LIMIT_WINDOW_MS) },
        },
      });
      if (recentCount >= CREATE_RATE_LIMIT_MAX) {
        return jsonError(
          429,
          'rate_limited',
          `You can create up to ${CREATE_RATE_LIMIT_MAX} shows per hour.`
        );
      }
    }
    try {
      space = await createSpace({
        title,
        description,
        tags,
        hostId: user.did,
        // startNow always creates a row with no scheduledAt; the scheduledAt
        // path keeps whatever the caller validated.
        scheduledAt: startNow ? null : scheduledAt,
        // Untitled startNow fills `title` in from the handle/display name
        // above; mark the row so it's findable even after that changes.
        isDefaultTitled: startNow && !rawTitle,
        audience,
        language,
      });
      if (audienceHasMode(audience, SPACE_AUDIENCE.INVITED) && inviteDids.length > 0) {
        await setShowInvites(space.id, inviteDids);
      }
      // Invite the named co-hosts (issue #682). Best-effort: a single bad
      // invite (e.g. a self-invite) must not sink the whole show, so each is
      // attempted independently and a failure is logged, not fatal.
      for (const coHost of coHostDids) {
        try {
          await inviteCoHost({
            spaceId: space.id,
            did: coHost.did,
            handle: coHost.handle,
            invitedBy: user.did,
          });
        } catch (err) {
          logger.warn('spaces.create.cohost_invite_failed', {
            err,
            spaceId: space.id,
            did: coHost.did,
          });
        }
      }
    } catch (err) {
      logger.error('spaces.create_failed', { err, did: user.did });
      return jsonError(500, 'create_failed', 'Failed to create space.');
    }
  }

  const origin = originFromRequest(request);

  // ---- Publish the show's `radio.rabble.show` record (issue #978) --------
  // Only a public show gets a record: a restricted show's record would sit in
  // the host's public PDS repo, leaking its title/description/icon/URL to
  // anyone who can read it — the same reason the live banner and calendar
  // event are skipped for a restricted show (issue #331).
  // Best-effort: a PDS hiccup never blocks the create/reopen that already
  // succeeded in D1. Written through the host's own OAuth session, so it is a
  // no-op (logged, not thrown) when the host has no usable session.
  if (!isRestrictedAudience(space.audience)) {
    await publishShowRecord({
      hostDid: space.host.did,
      spaceId: space.id,
      name: space.title,
      description: space.description,
      url: `${defaultPublicOrigin()}/show/${space.id}`,
      createdAt: space.createdAt.toISOString(),
      artKey: space.podcastArtKey ?? null,
    });
  } else if (reopened) {
    // A reopen can flip a previously-public show to a restricted audience
    // (reopenPatch.audience). That must not leave the old public record behind
    // — delete it, mirroring the PATCH handler. A fresh create has no prior
    // record, so only a reopen needs the delete.
    await deleteShowRecord(space.host.did, space.id);
  }

  // ---- Publish the calendar event for a scheduled space ------------------
  // Best-effort: scheduling already succeeds in D1 above, so a failed
  // publish here should not block it (unlike going live, where the banner
  // publish is load-bearing).
  if (!startNow && scheduledAt) {
    const result = await publishCalendarEvent({
      session: { did: user.did, handle: user.handle },
      // Public on Bluesky, so always the canonical origin, never whatever
      // Host header this request carried.
      spaceUrl: `${defaultPublicOrigin()}/show/${space.id}`,
      title: space.title,
      description: space.description,
      startsAt: scheduledAt.toISOString(),
      rkey: space.id,
    });
    if (result.ok && result.uri) {
      space = await setCalendarEvent(space.id, {
        uri: result.uri,
        cid: result.cid ?? null,
      });
    } else if (!result.ok) {
      logger.warn('spaces.create.calendar_event_failed', {
        spaceId: space.id,
        error: result.error,
      });
    }
    // Tell the host's followers right away so they can save it to their
    // calendar (issue #240). Enqueued, not awaited: the fan-out runs in the
    // queue consumer (issue #972) so a large follower base can't hold this
    // request open.
    enqueuePushEvent('scheduled', space.id, {
      did: space.host.did,
      handle: space.host.handle,
      displayName: space.host.displayName,
    });
  }

  // ---- Start-now flow ---------------------------------------------------
  if (startNow) {
    // Resolve the latest avatarUrl for the host so the SpaceRoom header can
    // render it immediately on the redirected page. displayName comes from
    // getCurrentUser() already; avatarUrl isn't part of that session shape.
    const hostProfile = await prisma.user.findUnique({
      where: { did: user.did },
      select: { avatarUrl: true },
    });
    // The space stays `active` (off air). If token minting fails the row is
    // left as a plain active space the host can still open from Stations.
    let hostToken;
    try {
      hostToken = await createHostToken(space.id, {
        did: user.did,
        handle: user.handle,
      });
    } catch (err) {
      logger.error('spaces.start_now.token_failed', {
        err,
        spaceId: space.id,
      });
      return jsonError(500, 'token_failed', 'Failed to create host token.');
    }

    logger.info(reopened ? 'spaces.start_now.reopened' : 'spaces.start_now.created', {
      spaceId: space.id,
      did: user.did,
    });
    return NextResponse.json(
      {
        space: await withPlanBadges(toPublicSpace(space, origin)),
        startNow: true,
        reopened,
        token: hostToken.token,
        wsUrl: hostToken.wsUrl,
        role: 'host',
        roomName: hostToken.roomName,
        identity: hostToken.identity,
        handle: user.handle,
        displayName: user.displayName,
        avatarUrl: hostProfile?.avatarUrl ?? null,
        onAir: false,
      },
      { status: 201 }
    );
  }

  // ---- Default / scheduled flow -----------------------------------------
  return NextResponse.json(
    { space: await withPlanBadges(toPublicSpace(space, origin)) },
    { status: 201 }
  );
}
