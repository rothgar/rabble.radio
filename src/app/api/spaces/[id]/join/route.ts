// src/app/api/spaces/[id]/join/route.ts
//
// POST /api/spaces/[id]/join
//
// Mint a LiveKit access token scoped to the requested space. The caller is
// treated as the space host iff their session DID matches the space's
// hostId; every other signed-in user joins as audience. Visitors without a
// session join as anonymous listeners: a listen-only token under a synthetic
// `anon:` identity that counts toward the room's listener total but is never
// rendered as an active participant and cannot be invited to stage. The
// `ANON_ID_COOKIE` cookie (set below) holds a random secret, not the
// identity: the identity is a one-way hash of it, so an identity read out of
// a room's participant list cannot be copied into a cookie and claimed
// (issue #874). Only a well-formed secret (32 hex chars) is honoured; any
// other value is ignored and a fresh one is issued. That check is on the
// secret's *format*, not its provenance — the server cannot tell a minted
// secret from a well-formed one it did not issue, and does not need to: a
// well-formed secret maps to its own derived identity, so a copied victim
// identity (not a well-formed secret) is never honoured. A returning
// well-formed cookie reuses the same ShowParticipation row instead of
// minting a new one on every join (issue #184).
//
// Cutover: cookies minted before this change hold the old `anon:<uuid>`
// identity, which is not a well-formed secret, so on their next join each
// such listener is quietly re-minted a fresh identity — and, with it, a
// fresh listening budget. That one-time reset is intended, not a bug.
//
// While the show is off air (space.isLive === false) audience tokens carry
// `canSubscribe: false`, so only the host and the co-hosts on stage can hear
// each other. The live route flips the permission for everyone in the room
// when the host goes on air.
//
// A listener (not the host or a speaker on stage) joining a show already at
// its listener cap (issue #476, src/lib/show-limits.ts) gets 403
// `{ error: 'show_full' }` instead of a token; someone already in the room
// is always readmitted regardless of the count, and the check fails open
// if LiveKit can't be read. An anonymous guest whose 5-minute listening
// budget (issue #865, src/lib/anon-listen-limit.ts) is used up is refused
// the same way, with `{ error: 'anonymous_limit' }`.
//
// Returns:
//   { token, wsUrl, role, roomName, identity, handle, displayName, avatarUrl, anonymous, onAir, endsAt, maxShowMinutes, listenSecondsLeft, listenLimitResetsAt, anonymousSecondsLeft }

import { NextResponse, type NextRequest } from 'next/server';
import {
  createRoom,
  generateToken,
  getLiveKitClient,
  getRoomListenerCheck,
  LiveKitConfigError,
  roomNameForSpace,
  type SpaceRole,
} from '@/lib/livekit';
import { resolveSpace } from '@/lib/spaces';
import { getCurrentUser } from '@/lib/session';
import { jsonError } from '@/lib/api';
import { isBlocked, isSpeaker } from '@/lib/stage';
import { canJoinRestrictedSpace, isRestrictedAudience } from '@/lib/audience';
import { prisma } from '@/lib/db';
import { createLogger, correlationIdFromRequest } from '@/lib/logger';
import { identityForSecret, isAnonSecret, newAnonSecret } from '@/lib/anonymous';
import { anonListenBudgetFor } from '@/lib/anon-listen-limit';
import { getIceServers, type IceServer } from '@/lib/turn';
import { getOpenSession, recordJoin } from '@/lib/metrics';
import { isShowHost, mayHostAiring } from '@/lib/cohosts';
import { showLimitsFor } from '@/lib/show-limits';
import { listenLimitStatusFor, ttlSecondsFor } from '@/lib/listen-limit';
import { recordPlanLimitEvent } from '@/lib/plan-limit-events';
import { badgeForPlan, resolvePlan, subscriptionPlanFor } from '@/lib/plans';
import type { EffectivePlan, PlanBadge } from '@/lib/plans';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const ANON_ID_COOKIE = 'rabble_anon_id';
const ANON_ID_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

/**
 * The caller's anonymous identity, derived from the secret their
 * rabble_anon_id cookie holds, or a freshly minted secret and identity when
 * the cookie is missing or not a well-formed secret (32 hex chars)
 * (issue #874). The check is on the secret's format, not its provenance.
 */
async function anonymousIdentityFor(
  request: NextRequest
): Promise<{ identity: string; secret: string }> {
  const cookie = request.cookies.get(ANON_ID_COOKIE)?.value;
  if (cookie && isAnonSecret(cookie)) {
    return { secret: cookie, identity: await identityForSecret(cookie) };
  }
  const secret = newAnonSecret();
  return { secret, identity: await identityForSecret(secret) };
}

interface JoinResponseBody {
  token: string;
  wsUrl: string;
  role: SpaceRole;
  roomName: string;
  identity: string;
  handle: string;
  displayName: string | null;
  avatarUrl: string | null;
  /** True when the caller had no session and received a listen-only token. */
  anonymous: boolean;
  /**
   * The caller's **own** avatar-ring mark (issue #585), for the local tile.
   * Null for Pirate and for an anonymous listener. Deliberately not the
   * host's: the show payload already carries the host as a `PublicHost`,
   * which is where every other client reads their ring from.
   */
  planBadge: PlanBadge | null;
  /** True while the show is on air. Off air, audience tokens cannot subscribe. */
  onAir: boolean;
  /**
   * ISO string of when this show's duration cap (issue #476) will end it,
   * or null when off air or unlimited (a platform admin). The host's
   * client uses this to show a countdown and end the show itself when it
   * runs out; the five-minute cron sweep ends it anyway if that client
   * never checks in.
   */
  endsAt: string | null;
  /** The cap behind `endsAt`, for the "reached its N-minute limit" message. */
  maxShowMinutes: number | null;
  /**
   * Seconds left before the caller's weekly listen limit (issue #480), or
   * null when their plan is unlimited or they are not audience (host or
   * stage speaker, who are never checked). The room counts this down and
   * disconnects at zero.
   */
  listenSecondsLeft: number | null;
  /** When some of this window's usage ages out, for the limit message; null
   * along with `listenSecondsLeft`. */
  listenLimitResetsAt: string | null;
  /**
   * Seconds of the caller's anonymous listening budget (issue #865) left at
   * join time, so the client can count down to the sign-in prompt from the
   * right value. Null for signed-in callers, who have no such budget.
   */
  anonymousSecondsLeft: number | null;
  /**
   * The host's plan's cap on people on stage, host included (issue #485);
   * null = no cap (a platform admin). Only the host's own client uses this
   * to disable "Invite to stage" and accepting a raised hand once the
   * stage, plus its pending invites, already reach it — `inviteToStage` and
   * `acceptStageInvite` (src/lib/stage.ts) enforce the same cap
   * server-side regardless of what this client believes. Omitted for
   * everyone else: it reveals the host's plan tier (issue #529).
   */
  maxStageSize?: number | null;
  /**
   * The host's resolved plan, so the host's own client can show an upgrade
   * hint only when it's "free" — Plus and Pro share `maxStageSize`, so
   * reaching it isn't itself a sign that upgrading would raise it. Omitted
   * for everyone but the host: it would otherwise tell every listener the
   * host's plan tier, including whether they're a platform admin (issue
   * #529).
   */
  hostPlan?: EffectivePlan;
  /**
   * True when this caller is a co-host whose weekly show allowance is
   * exhausted, so they joined without host rights for this airing
   * (issue #682). Lets the client explain why they can't host.
   */
  coHostOutOfShows?: boolean;
  /**
   * STUN/TURN servers minted for this participant (Cloudflare TURN). Absent
   * when no relay is configured or the credential request failed; clients
   * then use the SFU's own ICE server list, which only works on the LAN.
   */
  iceServers?: IceServer[];
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const correlationId = correlationIdFromRequest(request);
  const log = createLogger({ correlationId });
  const sessionUser = await getCurrentUser();
  const anonymous = sessionUser === null;
  const anonIdentity = anonymous
    ? await anonymousIdentityFor(request)
    : { identity: '', secret: '' };
  const user = sessionUser ?? { did: anonIdentity.identity, handle: '' };

  const { id } = await context.params;
  if (!id) {
    return jsonError(404, 'not_found');
  }

  // Resolve by primary key first, then fall back to slug so shareable URLs
  // work either way. Match the behaviour of GET /api/spaces/[id].
  const space = await resolveSpace(id);
  if (!space) {
    return jsonError(404, 'not_found');
  }

  // A listener the host blocked from this show stays out. The owner is
  // exempt: a block written against the owner (e.g. by a co-host, which the
  // stage API now refuses but which a legacy row could still hold) must not
  // lock the owner out of their own show (issue #682 audit). The answer is
  // 404, not 403, so a blocked listener cannot use it to confirm the show
  // exists (issue #778) — the same rule as GET /api/spaces/[id].
  if (!anonymous && user.did !== space.hostId && (await isBlocked(space.id, user.did))) {
    return jsonError(404, 'not_found');
  }

  // A co-host (issue #682) is a host for admission purposes: like the
  // owner, they clear the restricted-audience gate and take the host role.
  const isShowHostUser = !anonymous && (await isShowHost(space, user.did));

  // A restricted show (issue #331): the host and co-hosts always get in;
  // everyone else must clear the audience gate. Anonymous listeners never
  // do — there is no identity to check against followers/following/invited.
  // The refusal is a 404, not a 403, so a viewer who fails the gate cannot
  // use it to confirm the show exists (issue #778) — the same rule as GET
  // /api/spaces/[id].
  if (!isShowHostUser && isRestrictedAudience(space.audience)) {
    if (anonymous || !(await canJoinRestrictedSpace(space, user.did))) {
      return jsonError(404, 'not_found');
    }
  }

  // A co-host (issue #682) may host this airing only while they hold a valid
  // charge for it. `mayHostAiring` is the single server-side predicate (also
  // used by the stage API and the live route): it charges an accepted
  // co-host idempotently for this airing and reports whether they may host.
  // A co-host out of their weekly allowance is refused a host token here
  // (flagged below) rather than handed one for free.
  let coHostOutOfShows = false;
  let role: SpaceRole;
  if (isShowHostUser) {
    if ((await mayHostAiring(space, user.did)).allowed) {
      role = 'host';
    } else {
      // An accepted co-host whose claim for this airing failed (out of their
      // weekly allowance) joins without host rights this airing.
      coHostOutOfShows = true;
      role = (await isSpeaker(space.id, user.did)) ? 'speaker' : 'audience';
    }
  } else {
    // A speaker who reloads (or opens the room link again) must rejoin with
    // publish rights: the room derives stage membership from the token's
    // role, so an audience token here would leave them sitting in the
    // audience while the roster still counts them on stage (issue #238).
    role = !anonymous && (await isSpeaker(space.id, user.did)) ? 'speaker' : 'audience';
  }
  // A co-host (a show host who is not the owner) keeps the `host` role for the
  // client, but their token must not carry canPublish of its own (issue #764):
  // their mic comes from a live grant (the webhook's reconnect restore or the
  // stage API's unmute path), never from the token. Only the owner's token
  // keeps the host's own publish grant.
  const tokenRole: SpaceRole =
    role === 'host' && user.did !== space.hostId ? 'cohost' : role;
  const roomName = roomNameForSpace(space.id);
  const limits = await showLimitsFor(space.hostId);

  // Listener cap (issue #476): hosts and speakers never count against it.
  // Fail open if LiveKit can't be read — a show is never locked out by an
  // occupancy check that couldn't run — and always readmit someone already
  // in the room (a refresh or a reconnect) regardless of the count.
  if (role === 'audience' && limits.maxListeners !== null) {
    const check = await getRoomListenerCheck(roomName, user.did);
    if (check && !check.alreadyPresent && check.listenerCount >= limits.maxListeners) {
      // Listener cap hit (issue #727): the host's plan, not the refused
      // listener's, is what would raise this.
      await recordPlanLimitEvent({
        kind: 'listener_cap',
        subjectDid: space.hostId,
        plan: limits.plan,
        spaceId: space.id,
      });
      return jsonError(403, 'show_full', 'This show is full right now.');
    }
  }

  // The anonymous listening budget (issue #865): an anonymous identity may
  // listen for ANONYMOUS_LISTEN_BUDGET_SECONDS in total, across every show,
  // before it must sign in. The budget belongs to the identity (the
  // rabble_anon_id cookie), not the show, so moving shows never resets it;
  // clearing the cookie mints a fresh identity and with it a fresh budget.
  // Checked before the weekly limit below so an exhausted guest — including
  // a pre-#865 identity whose rolling usage already trips the weekly cap —
  // sees the sign-in prompt, not the upgrade prompt.
  let anonSecondsLeft: number | null = null;
  if (anonymous) {
    const budget = await anonListenBudgetFor(user.did);
    if (budget.overLimit) {
      return jsonError(
        403,
        'anonymous_limit',
        "You've used up your five minutes of anonymous listening. Sign in to keep listening."
      );
    }
    anonSecondsLeft = budget.secondsLeft;
  }

  // Weekly listen limit (issue #480): a Free listener — signed in or
  // anonymous — gets 4 hours in the audience per rolling 7 days. A listener
  // invited to stage is never checked or refused for this. Anyone else's
  // plan has no cap, so this resolves to null below and never refuses.
  let listenLimit = null as Awaited<ReturnType<typeof listenLimitStatusFor>> | null;
  if (role === 'audience') {
    listenLimit = await listenLimitStatusFor(user.did);
    if (listenLimit.overLimit) {
      // Refused attempt (issue #727): this listener's own plan is the one
      // that would raise their listen limit.
      await recordPlanLimitEvent({
        kind: 'listen',
        subjectDid: user.did,
        plan: listenLimit.plan,
        spaceId: space.id,
      });
      return jsonError(403, 'weekly_listen_limit', "You've used your listening time this week.", {
        resetsAt: listenLimit.resetsAt?.toISOString() ?? null,
      });
    }
  }

  try {
    // createRoom is idempotent and skipped if the room already exists.
    await createRoom(space.id);
  } catch (err) {
    // If LiveKit is unreachable we still want the call to fail cleanly rather
    // than hang. Surface a 503 so the UI can show a retry button.
    log.error('livekit.join.create_room_failed', { err, spaceId: space.id, did: user.did });
    return jsonError(503, 'livekit_unavailable', 'Could not reach the LiveKit server.', {
      correlationId,
    });
  }

  // Ensure the client is reachable; if not, this throws LiveKitConfigError.
  getLiveKitClient();

  // Resolve the latest displayName / avatarUrl from the User row so the
  // client can render a friendly header label without a follow-up
  // /api/users round-trip. Falls back to empty strings (not the raw DID)
  // if the row is missing for any reason.
  //
  // The same row also resolves the caller's own avatar ring (issue #585),
  // for the local tile the room draws from this response rather than from
  // /api/users. Join is a hot path this repo watches for P95/P99, so the
  // badge rides on this read plus one concurrent subscription lookup —
  // `resolvePlan` is exported for exactly this sharing — rather than the
  // three serial round-trips `planBadgeFor` would cost. Anonymous listeners
  // have no account and so never a ring; a failed subscription lookup costs
  // the ring, not the join.
  const [profile, subscriptionPlan] = anonymous
    ? [null, null]
    : await Promise.all([
        prisma.user.findUnique({
          where: { did: user.did },
          select: {
            displayName: true,
            avatarUrl: true,
            handle: true,
            giftPlan: true,
            giftPlanUntil: true,
          },
        }),
        subscriptionPlanFor(user.did).catch(() => null),
      ]);
  const planBadge = anonymous
    ? null
    : badgeForPlan(resolvePlan(user.did, profile, subscriptionPlan, new Date()).plan);
  // Diagnostic: log the resolved avatarUrl at debug level so we can
  // confirm whether the database has the value before the response
  // leaves the server. Temporary aid; remove once avatar rendering is
  // verified end-to-end.
  log.debug('livekit.join.profile_resolved', {
    did: user.did,
    avatarUrl: profile?.avatarUrl ?? null,
  });

  // Relay credentials are best-effort: a Cloudflare outage must not stop LAN
  // listeners, who can reach the SFU without one.
  let iceServers: IceServer[] | undefined;
  try {
    iceServers = (await getIceServers()) ?? undefined;
  } catch (err) {
    log.warn('turn.credentials_failed', { err, spaceId: space.id, did: user.did });
  }

  // When this show's duration is capped and it's already on air, tell the
  // joining client when it will end so the host's client can count down to
  // it (issue #476). The host and anyone else are both told: a listener who
  // reconnects should see the same deadline the host does.
  let endsAt: string | null = null;
  if (space.isLive && limits.maxShowMinutes !== null) {
    const openSession = await getOpenSession(space.id);
    if (openSession) {
      endsAt = new Date(openSession.startedAt.getTime() + limits.maxShowMinutes * 60_000).toISOString();
    }
  }

  // A capped listener's token must not outlive their remaining listening
  // time by more than the backstop's grace period, or a reconnect straight
  // to LiveKit after the countdown or the cron backstop removes them would
  // let them straight back in without going through this route's 403
  // (issue #535). Unlimited plans, hosts and speakers keep the default TTL.
  // The anonymous budget caps the TTL the same way (issue #865): a token
  // that outlived the budget would let a removed listener reconnect
  // straight to LiveKit.
  let ttlSeconds: number | undefined;
  if (listenLimit?.secondsLeft != null) {
    ttlSeconds = ttlSecondsFor(listenLimit.secondsLeft);
  }
  if (anonSecondsLeft != null) {
    ttlSeconds =
      ttlSeconds === undefined
        ? ttlSecondsFor(anonSecondsLeft)
        : Math.min(ttlSeconds, ttlSecondsFor(anonSecondsLeft));
  }

  try {
    const { token, wsUrl } = await generateToken({
      room: roomName,
      identity: user.did,
      role: tokenRole,
      name: anonymous ? 'Listener' : user.handle,
      // Host and speakers hear each other during the pre-show hold; only
      // the audience's subscribe grant waits for on-air.
      canSubscribe: role === 'audience' ? space.isLive : true,
      ttlSeconds,
    });
    await recordJoin({
      spaceId: space.id,
      identity: user.did,
      role: role === 'audience' ? 'listener' : role,
    });
    log.info('livekit.join.token_minted', {
      spaceId: space.id,
      did: user.did,
      role,
      anonymous,
      relay: iceServers !== undefined,
    });
    const response = NextResponse.json(
      {
        token,
        wsUrl,
        role,
        roomName,
        identity: user.did,
        handle: user.handle,
        displayName: profile?.displayName ?? null,
        anonymous,
        avatarUrl: profile?.avatarUrl ?? null,
        planBadge,
        onAir: space.isLive,
        endsAt,
        maxShowMinutes: limits.maxShowMinutes,
        listenSecondsLeft: listenLimit?.secondsLeft ?? null,
        listenLimitResetsAt: listenLimit?.resetsAt?.toISOString() ?? null,
        anonymousSecondsLeft: anonSecondsLeft,
        ...(role === 'host' ? { maxStageSize: limits.maxStageSize, hostPlan: limits.plan } : {}),
        ...(coHostOutOfShows ? { coHostOutOfShows: true } : {}),
        ...(iceServers ? { iceServers } : {}),
      } satisfies JoinResponseBody,
      { status: 200 }
    );
    if (anonymous) {
      // The cookie holds the secret, never the identity: the identity is a
      // one-way hash of it (issue #874).
      response.cookies.set(ANON_ID_COOKIE, anonIdentity.secret, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        maxAge: ANON_ID_MAX_AGE_SECONDS,
      });
    }
    return response;
  } catch (err) {
    if (err instanceof LiveKitConfigError) {
      log.error('livekit.join.config_error', { err, spaceId: space.id });
      return jsonError(500, 'livekit_misconfigured', 'LiveKit is not configured correctly.', {
        correlationId,
      });
    }
    log.error('livekit.join.token_failed', { err, spaceId: space.id });
    return jsonError(500, 'token_failed', 'Failed to mint LiveKit token.', { correlationId });
  }
}
