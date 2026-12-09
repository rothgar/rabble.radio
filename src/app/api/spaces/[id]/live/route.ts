// src/app/api/spaces/[id]/live/route.ts
//
// POST /api/spaces/[id]/live
//
// Toggle the host's "on air" state. Requires authentication and host role.
//   action: 'start' -> set Space.isLive=true, open the audience's subscribe
//                      permission so listeners hear the stage, publish the
//                      app.bsky.actor.status/self record with an external
//                      embed pointing at the space URL, open a ShowSession
//                      and start the recording.
//   action: 'end'   -> set Space.isLive=false, close the audience's
//                      subscribe permission again, delete the record, end
//                      the session and stop the recording. An optional
//                      `reason: 'duration_limit'` (sent by the host's own
//                      client when its countdown reaches zero, issue #476)
//                      is broadcast with `on_air_changed` so the host sees
//                      why the show ended; omitted for a normal manual end.
//
// Every participant in the room gets an `on_air_changed` data message so
// their UI follows without a reload. It carries the same `endsAt`/
// `maxShowMinutes` as the HTTP response (null off air or unlimited, issue
// #503) so a listener who stayed in the room across an off-air -> on-air
// cycle refreshes its countdown instead of keeping the previous segment's
// deadline.
//
// Response:
//   { ok: true, space: PublicSpace, record?: unknown, endsAt?: string | null, maxShowMinutes?: number | null }
//   { ok: false, error: string, message?: string }
//
// `endsAt`/`maxShowMinutes` (action: 'start') describe the duration cap
// (issue #476, src/lib/show-limits.ts); both null when this host is
// unlimited.
//
// A fresh show (action: 'start' with no session already open for this
// Space) also checks the weekly show allowance (issue #479,
// src/lib/weekly-show-limit.ts): over the limit, 403
// `{ ok: false, error: 'weekly_show_limit', message, limit, used, resetsAt }`.
// Re-going live in a session that's still open never counts as a new show,
// so it's never refused by this check.
//
// `action: 'start'` also backfills the weekly listen limit (issue #480) for
// anyone already in the room from the pre-show hold: their original join
// call hit recordJoin before a session existed to record against, so it
// no-opped silently. The same backfill covers the stage (issue #539): a
// co-host, invited speaker, or the host already in the room gets a
// ShowParticipation row with role 'speaker'/'host' instead of none at all.
//
// `action: 'start'` on a Space that is already live (issue #575) is a
// no-op returning today's state as success: an earlier `start` already
// published the status and opened the audience, so there is no second
// publish to make and nothing to roll back if this one were to fail. A
// re-publish's own transient failure must not end a show that's actually
// still fine.

import { NextResponse, type NextRequest } from 'next/server';
import {
  clearLiveIfNoOpenSession,
  defaultPublicOrigin,
  getSpaceById,
  originFromRequest,
  resolveSpaceForUser,
  setSpaceLive,
  toPublicSpace,
} from '@/lib/spaces';
import { jsonError, readJson, requireUser } from '@/lib/api';
import { publishLiveStatus } from '@/lib/atproto';
import {
  createRecording,
  findActiveRecordingForSpace,
  buildRecordingKey,
} from '@/lib/recording';
import {
  broadcastRoomData,
  getRoomListenerIdentities,
  getRoomSpeakerIdentities,
  muteParticipant,
  roomNameForSpace,
  setAudienceSubscriptions,
  startRecording,
} from '@/lib/livekit';
import { logger } from '@/lib/logger';
import {
  discardShowSession,
  endShowSession,
  getLiveSession,
  getOpenSession,
  markSessionClaimed,
  recordJoin,
  setSessionLiveStatusDid,
  startShowSession,
} from '@/lib/metrics';
import { isShowHost, listAcceptedCoHosts, mayHostAiring, withCoHosts } from '@/lib/cohosts';
import { pushHostFollowersOnAir, pushRemindersOnAir, pushShowFollowersOnAir } from '@/lib/push';
import { endLiveShow } from '@/lib/live';
import { audienceModes, isRestrictedAudience, SPACE_AUDIENCE } from '@/lib/audience';
import {
  checkHostEligibility,
  hostIneligibleMessage,
  MIN_FOLLOWERS,
  MIN_FOLLOWS,
} from '@/lib/host-eligibility';
import { showLimitsFor } from '@/lib/show-limits';
import { withPlanBadges } from '@/lib/space-extras';
import { canUsePaidFeatures, PAID_FEATURE_MESSAGES, PLAN_REQUIRED } from '@/lib/paid-features';
import {
  claimCoHostWeeklySlot,
  claimWeeklyShowSlot,
  releaseCoHostWeeklySlot,
  releaseWeeklyShowSlot,
  weeklyShowLimitMessage,
  weeklyShowUsage,
  type ClaimResult,
} from '@/lib/weekly-show-limit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface LiveBody {
  action?: unknown;
  thumb?: unknown;
  reason?: unknown;
}

const END_REASONS = ['duration_limit'] as const;
type EndReason = (typeof END_REASONS)[number];

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const user = await requireUser({ ok: false });
  if (user instanceof NextResponse) return user;

  const { id } = await context.params;
  if (!id) {
    return jsonError(404, 'not_found', undefined, { ok: false });
  }

  const body = await readJson<LiveBody>(request, 'Body must be JSON.', { ok: false });
  if (body instanceof NextResponse) return body;

  const action = typeof body.action === 'string' ? body.action : '';
  if (action !== 'start' && action !== 'end') {
    return jsonError(400, 'validation_error', "action must be 'start' or 'end'.", { ok: false });
  }

  const resolved = await resolveSpaceForUser(id, user.did);
  if (!resolved) {
    return jsonError(404, 'not_found', undefined, { ok: false });
  }
  const { space } = resolved;
  // A co-host may take a show on and off air too (issue #682). The same
  // mayHostAiring predicate the join and stage routes use decides this
  // (issue #682 audit): the owner always may; an accepted co-host may only
  // while their weekly-allowance claim for this airing holds, so a co-host
  // out of allowance is refused here rather than handed a free airing.
  const canHost = await mayHostAiring(space, user.did);
  if (!canHost.allowed) {
    // A caller who is not a host of this show gets 404, not 403, so this
    // route cannot confirm the show exists (issue #778). A co-host refused
    // for being out of allowance is still a host and keeps the 403.
    if (!(await isShowHost(space, user.did))) {
      return jsonError(404, 'not_found', undefined, { ok: false });
    }
    return jsonError(403, 'forbidden', 'Only the host can toggle live state.', { ok: false });
  }
  // mayHostAiring may have already charged an accepted co-host for an open
  // session (issue #682). Capture that slot id now so any refusal below —
  // eligibility, the audience gate, the owner's claim, a publish failure —
  // can release it, rather than leaving the co-host billed for a show that
  // never aired (issue #775).
  //
  // Only track the slot for release when THIS request created the charge
  // (fresh). On an idempotent re-join the row pre-existed, charged by an
  // earlier request, and releasing it here would refund a charge that must
  // stand — letting a co-host defeat their weekly cap (issue #775 follow-up).
  let coHostSlotId: string | undefined = canHost.fresh ? canHost.slotId : undefined;

  // Whether the show demonstrably aired (issue #777): either the atproto
  // "going live" banner was published successfully (the fresh-start path), or
  // we confirmed an already-airing claimed live session (the "already on air"
  // fast path below). A 500 thrown before that point means the show
  // demonstrably never aired, so any slot this request claimed must be
  // released in the catch below; a 500 thrown after it (push, recording,
  // audience open) must NOT release, because the show did air and the charge
  // must stand.
  let aired = false;
  // True once the route has made a FINAL decision about the slots for this
  // request, so the 500 catch below must not second-guess it (issue #777).
  // The only place that happens is the markSessionClaimed-failure handling
  // (issue #603/#607): there the slot is released only if the session is
  // confirmed gone, and deliberately KEPT when the discard failed (the session
  // may still be airing). In both sub-cases the decision is final, so the
  // 500 catch must not release (or re-release) anything.
  let slotSettled = false;
  // The id of the owner's ShowAiring row claimed by THIS request, so a later
  // refusal — or a 500 before the show aired (issue #777) — can release it
  // rather than leaving the owner charged for a show that never aired
  // (issue #682 audit). Declared here (not inside the start branch) so the
  // 500 catch below can release it too.
  let ownerSlotId: string | undefined;
  // The id of the ShowSession this request's owner-slot charge is paying for,
  // set only when THIS request is responsible for that session (it created the
  // session, or it claimed an unclaimed orphan). The 500 catch below uses it to
  // discard the session and confirm it is gone before refunding the owner's
  // slot: a session left open and claimed would let the next start ride along
  // for free (issue #777 audit).
  let paidSessionId: string | undefined;

  // The response's `space` reflects the request's own origin (fine: it's
  // only shown back to this browser), but anything written to Bluesky or a
  // push payload must use the canonical public origin, never the request
  // Host.
  const origin = originFromRequest(request);
  const spaceUrl = `${defaultPublicOrigin()}/show/${space.id}`;
  const session = { did: user.did, handle: user.handle };
  const thumb =
    typeof body.thumb === 'string' &&
    body.thumb.length > 0 &&
    body.thumb.length <= 2048 &&
    body.thumb.startsWith('https://')
      ? body.thumb
      : undefined;

  const roomName = roomNameForSpace(space.id);

  try {
    if (action === 'start') {
      // Already on air (issue #575): re-going live in an open session is
      // allowed and free, but when this host's earlier `start` is what put
      // it there, this call has nothing of its own to publish or open.
      // Answer with today's state rather than run the eligibility/claim/
      // publish machinery again for nothing -- and, crucially, rather than
      // give this call's own publish a failure branch to roll back a show
      // that was never in trouble. `space.isLive` is only this request's own
      // fast-path hint (the snapshot `resolveSpaceForUser` already read);
      // `getLiveSession`, gated behind it so the common, already-off-air
      // "start" never pays for this extra read, is the authoritative check,
      // joined on `isLive` so an orphan -- `isLive` true with nothing open --
      // still falls through to the ordinary start below, the same recovery
      // every other orphan in this route gets, rather than answering
      // "already live" for a show that is not actually airing anything.
      //
      // The fast path only applies to a *claimed* live session (issue #772):
      // an unclaimed session under a live Space is the orphan a failed claim
      // rollback left behind, and riding on it for free would be exactly the
      // free show this route exists to prevent. Such a session falls through
      // to the ordinary start below, which claims (and pays for) it.
      if (space.isLive) {
        const liveSession = await getLiveSession(space.id);
        if (liveSession?.claimed) {
          // The show is demonstrably airing (a claimed live session exists), so
          // a 500 from here on (e.g. showLimitsFor) must NOT refund the
          // co-host's slot — the show is on air and the charge stands
          // (issue #777).
          aired = true;
          // Limits resolve from the owner, not the acting co-host (issue #682).
          const limits = await showLimitsFor(space.hostId);
          const endsAt =
            limits.maxShowMinutes !== null
              ? new Date(liveSession.startedAt.getTime() + limits.maxShowMinutes * 60_000).toISOString()
              : null;
          return NextResponse.json(
            {
              ok: true,
              space: await withCoHosts(toPublicSpace(space, origin), space.id),
              endsAt,
              maxShowMinutes: limits.maxShowMinutes,
            },
            { status: 200 }
          );
        }
      }

      // Host eligibility (issue #475), re-checked here so a scheduled show
      // from an account that no longer qualifies can't air. Fails open: the
      // host already passed this check once to create the show, so a
      // lookup failure with no cache to fall back on doesn't block it.
      const eligibility = await checkHostEligibility(user, { failOpen: true });
      if (!eligibility.eligible) {
        // The show will not air, so refund a co-host mayHostAiring charged
        // (issue #775) before refusing.
        if (coHostSlotId) await releaseCoHostWeeklySlot(coHostSlotId);
        return jsonError(
          403,
          'host_ineligible',
          hostIneligibleMessage(eligibility),
          {
            ok: false,
            followers: eligibility.followers,
            follows: eligibility.follows,
            minFollowers: MIN_FOLLOWERS,
            minFollows: MIN_FOLLOWS,
          }
        );
      }

      // Restricted audience outlives the paid plan (issue #515): a show
      // that's already restricted can go live again through this route
      // directly, with no reopen or PATCH call at all, so the plan gate
      // (checked on create/reopen/PATCH) has to be checked here too. The
      // gate reads the OWNER's plan, not the acting caller's (issue #760):
      // a co-host may take a show on air (issue #682), so the caller's own
      // plan — paid or free — is irrelevant to whether THIS show may air.
      if (
        isRestrictedAudience(space.audience) &&
        !(await canUsePaidFeatures({ did: space.hostId }))
      ) {
        // The show will not air, so refund a co-host mayHostAiring charged
        // (issue #775) before refusing.
        if (coHostSlotId) await releaseCoHostWeeklySlot(coHostSlotId);
        return jsonError(403, PLAN_REQUIRED, PAID_FEATURE_MESSAGES.audience, { ok: false });
      }

      // Weekly show allowance (issue #479): only a fresh show costs it —
      // re-going live in a session that's still open isn't a new show
      // (startShowSession below is idempotent and would simply return it).
      // This early read is only a fast path that skips the claim in the
      // common case; it must never be what the claim decision itself relies
      // on (issue #541) — a concurrent "end" can close the session between
      // this read and startShowSession's own write, in which case this
      // request is the one that actually opens a fresh session further
      // down, and that has to cost a slot regardless of what this read saw.
      const alreadyOpenHint = await getOpenSession(space.id);
      let claimedUpfront = false;
      // `ownerSlotId` (declared at function scope so the 500 catch can release
      // it too, issue #777) holds the id of the owner's ShowAiring row claimed
      // by THIS request, so a later refusal can release it rather than leaving
      // the owner charged for a show that never aired (issue #682 audit).
      if (!alreadyOpenHint) {
        // The claim itself (issue #531) is one atomic conditional write,
        // not a count read followed by an insert: concurrent "start"
        // requests for different shows of this host must never both pass a
        // count taken before either wrote its row.
        const claim = await claimWeeklyShowSlot(space.hostId, space.id);
        if (!claim.claimed) {
          // The show will not air, so refund a co-host mayHostAiring charged
          // (issue #775) before refusing.
          if (coHostSlotId) await releaseCoHostWeeklySlot(coHostSlotId);
          const usage = await weeklyShowUsage(space.hostId);
          return jsonError(403, 'weekly_show_limit', weeklyShowLimitMessage(usage), {
            ok: false,
            limit: usage.limit,
            used: usage.used,
            resetsAt: usage.resetsAt,
          });
        }
        claimedUpfront = true;
        ownerSlotId = claim.id;
      }

      // The session is attributed to the owner (host of record), not whoever
      // pressed On air, so stats and the duration cap resolve from the owner's
      // plan (issue #682).
      let { session: openSession, created } = await startShowSession({
        spaceId: space.id,
        hostDid: space.hostId,
        tags: space.tags,
        claimed: claimedUpfront,
      });
      if (created && openSession) paidSessionId = openSession.id;

      // If we claimed a slot up front but ended up reusing a session we did
      // not create (a concurrent "start" won the race and opened it first),
      // our upfront claim is redundant: that session's own claim is what
      // counts. Release ours and clear the flags so the owner is not charged
      // twice for one airing (issue #682 re-audit). A failed startShowSession
      // leaves openSession undefined, so its (still valid) upfront claim is
      // kept for the recovery path below rather than released here.
      if (!created && openSession && claimedUpfront && ownerSlotId) {
        await releaseWeeklyShowSlot(ownerSlotId);
        claimedUpfront = false;
        ownerSlotId = undefined;
      }

      // Duration cap (issue #476), read once and reused for `endsAt` below.
      // Resolved from the owner, not the acting co-host (issue #682): a
      // Producer co-host airing a Pirate owner's show must not inherit a
      // longer cap than the owner's own plan allows.
      const limits = await showLimitsFor(space.hostId);

      // A reused session already past its duration cap must never be handed
      // back as the current show (issue #557 security follow-up): a host
      // timing "start" calls around the cron sweep's tick could otherwise
      // keep an expired show "live" indefinitely, reusing it for free (no
      // fresh weekly claim, the same stale `startedAt`) while the sweep's
      // own close -- unconditional, same as before issue #557 (see
      // EndLiveShowOptions, src/lib/live.ts) -- races to catch up. Close it
      // out the same way the sweep would, then fall through to start clean;
      // the checks below then see a session this call itself created, same
      // as any other fresh show.
      if (!created && openSession && limits.maxShowMinutes !== null) {
        const capEndsAt = openSession.startedAt.getTime() + limits.maxShowMinutes * 60_000;
        if (Date.now() >= capEndsAt) {
          await endLiveShow(space.id, { did: space.hostId }, 'duration_limit');
          ({ session: openSession, created } = await startShowSession({
            spaceId: space.id,
            hostDid: space.hostId,
            tags: space.tags,
          }));
          if (created && openSession) paidSessionId = openSession.id;
        }
      }

      // The authoritative freshness check (issue #541): whatever the hint
      // above said, a session this call actually created must have a claimed
      // slot before anyone considers the show live. A session this request
      // opened and could not pay for is deleted outright, and this request
      // never touches `isLive` at all — the flag is written below, only once
      // the start is committed to airing. Writing it here and rolling it back
      // on a refusal was the shape the #541 audit caught: a second,
      // concurrent "start" whose own claim won marks the Space live for the
      // show it is airing, and this rollback landing after that write leaves
      // `isLive` false over an open, audible session — which stops the
      // duration-cap and listen-limit sweeps, both gated on `isLive`, from
      // enforcing that show at all.
      if (created && !claimedUpfront) {
        const claimedAt = new Date();
        let claim: ClaimResult;
        try {
          claim = await claimWeeklyShowSlot(space.hostId, space.id, claimedAt);
        } catch (err) {
          // A failed write is not a claim. Undo the session rather than leave
          // it open and uncounted for the next "start" to reuse as free air
          // time, and let the 500 stand, as a failing upfront claim does.
          if (openSession) await discardShowSession(openSession.id);
          throw err;
        }
        if (!claim.claimed) {
          if (openSession) await discardShowSession(openSession.id);
          // The show will not air, so refund a co-host mayHostAiring charged
          // (issue #775) before refusing.
          if (coHostSlotId) await releaseCoHostWeeklySlot(coHostSlotId);
          const usage = await weeklyShowUsage(space.hostId);
          return jsonError(403, 'weekly_show_limit', weeklyShowLimitMessage(usage), {
            ok: false,
            limit: usage.limit,
            used: usage.used,
            resetsAt: usage.resetsAt,
          });
        }
        ownerSlotId = claim.id;
        if (openSession) {
          let won: boolean;
          try {
            won = await markSessionClaimed(openSession.id);
          } catch (err) {
            // The claim landed but the mark that would keep this session off
            // `endOverlongShows`'s orphan sweep never did (issue #603): a
            // paid, airing show left `claimed: false` is ended as an orphan
            // within one sweep. Fail the start instead, undoing both the
            // session and the slot it was just charged for, rather than let
            // either stand behind a show that never actually aired. The slot
            // is only released once the session is confirmed gone (issue
            // #607): a discard that failed leaves the session open and
            // unclaimed, which must stay charged, or the next sweep ends it
            // as an orphan for free.
            const discarded = await discardShowSession(openSession.id);
            if (discarded) {
              await releaseWeeklyShowSlot(claim.id);
              // The show never aired (its session is gone), so the co-host
              // must not be charged for it either (issue #775) — the same
              // "release on every failed start" rule as the other refusal
              // paths. Guarded on `discarded` for the same reason the owner's
              // slot is: a discard that failed leaves a session that may still
              // be airing, which must stay charged.
              if (coHostSlotId) await releaseCoHostWeeklySlot(coHostSlotId);
            }
            // A final decision about the slots has been made here (released if
            // the session is confirmed gone, deliberately kept if the discard
            // failed and the session may still be airing). The 500 catch must
            // not release or re-release anything on top of it (issue #777).
            slotSettled = true;
            throw err;
          }
          if (!won) {
            // The mark flipped no row. That is ambiguous (issue #772 audit):
            // either a racing "start" claimed this session first (it is still
            // open, now claimed, and airing) or a racing "end" deleted it.
            // `markSessionClaimed` alone cannot tell the two apart, so re-read
            // the session to decide.
            const stillOpen = await getOpenSession(space.id);
            // Only ride along when the re-read returns OUR session, still open
            // AND now claimed: that is the "a racing start claimed ours first"
            // case. A different id (a racing start opened an unrelated session
            // after ours was deleted) or an unclaimed read must NOT be ridden
            // along on — that would go live for free on a session we don't own.
            if (stillOpen && stillOpen.id === openSession.id && stillOpen.claimed) {
              // The SAME session is still open and now claimed: a racing
              // "start" converged on it and claimed it first (issue #772). A
              // lost mark means the row is either claimed by that winner or
              // gone, never left open and unclaimed, so a claimed re-read of
              // this exact session means the winner is airing it. Do NOT
              // discard it — that would delete a live, paid, in-use session.
              // Release our own (now redundant) slot and ride along on the
              // winner's charge, exactly as a converging "start" does (see the
              // !created branch below).
              await releaseWeeklyShowSlot(ownerSlotId);
              ownerSlotId = undefined;
              claimedUpfront = false;
            } else {
              // Either the session is gone (a racing "end" closed it after we
              // created it) or the only open session is a *different* one (a
              // racing "start" opened an unrelated session after ours was
              // deleted). In both cases we must NOT ride along: riding on a
              // foreign session would go live for free with no ShowAiring row
              // of our own. Fail the start rather than set `isLive` true over
              // a session we don't own. Keep the owner's slot (do not release
              // it): releasing it here could race a re-claim and leave a live
              // show uncharged. The co-host's slot is a separate row and is
              // released — the show is not airing for them either (issue #775).
              if (coHostSlotId) await releaseCoHostWeeklySlot(coHostSlotId);
              return jsonError(
                409,
                'session_conflict',
                'This show was ended while it was starting; please try again.',
                { ok: false }
              );
            }
          }
        }
      }

      // A co-host pressing On air must hold a valid charge for this airing
      // (issue #682 audit): claim their slot before the show goes live and
      // refuse with weekly_show_limit if their weekly allowance is exhausted,
      // rather than letting an out-of-allowance co-host take the show on air
      // and only discovering it afterwards. The owner's own claim is the
      // claimWeeklyShowSlot above; this is the co-host's equivalent. This is
      // an idempotent re-join of the charge mayHostAiring may already have
      // taken (issue #775): it re-derives the same slot id, and is tracked
      // for release only when this request created the charge (fresh) — a
      // re-joined row belongs to the request that created it. The slot is
      // released again if the start fails below (atproto publish failure) or
      // the owner's own claim is refused.
      if (user.did !== space.hostId) {
        const coHostClaim = await claimCoHostWeeklySlot(
          user.did,
          space.id,
          openSession?.startedAt ?? new Date()
        );
        if (!coHostClaim.charged) {
          // The co-host is out of allowance, so the show must not air: undo
          // the owner's slot claim and any session this request opened, so a
          // refused co-host neither charges the owner nor orphans a session
          // (issue #682 audit) — mirroring the other refusal branches above.
          if (created && openSession) {
            const discarded = await discardShowSession(openSession.id);
            if (discarded && ownerSlotId) await releaseWeeklyShowSlot(ownerSlotId);
          } else if (ownerSlotId) {
            await releaseWeeklyShowSlot(ownerSlotId);
          }
          // The show will not air, so refund the co-host's own slot too
          // (issue #775): a co-host mayHostAiring charged earlier must not be
          // left charged for a show that never aired.
          if (coHostSlotId) await releaseCoHostWeeklySlot(coHostSlotId);
          const usage = await weeklyShowUsage(user.did);
          return jsonError(403, 'weekly_show_limit', weeklyShowLimitMessage(usage), {
            ok: false,
            limit: usage.limit,
            used: usage.used,
            resetsAt: usage.resetsAt,
          });
        }
        // Only track the slot for release when THIS request created the
        // charge (a fresh insert). On an idempotent re-join the row
        // pre-existed, charged by an earlier request, so it must not be
        // released here — that would refund a charge that must stand
        // (issue #775 follow-up).
        if (coHostClaim.fresh) coHostSlotId = coHostClaim.slotId;
      }

      // If we are converging on an unclaimed session we did not create (an
      // orphan a failed claim rollback left behind, issue #555), claim the
      // owner's weekly slot NOW — before flipping `isLive` — so a refused
      // claim never leaves the Space live over an unpaid session (issue
      // #772). The single-winner mark that decides who actually pays happens
      // below, after the Space is live; a refused claim returns 403 without
      // ever writing `isLive`.
      if (!created && openSession && !openSession.claimed && !claimedUpfront) {
        const claim = await claimWeeklyShowSlot(space.hostId, space.id);
        if (!claim.claimed) {
          // The owner is out of allowance, so the show must not air. Release
          // the co-host's slot too (issue #775): the show never aired, so the
          // co-host must not be charged for it — mirroring the publish-failure
          // rollback below.
          if (coHostSlotId) await releaseCoHostWeeklySlot(coHostSlotId);
          const usage = await weeklyShowUsage(space.hostId);
          return jsonError(403, 'weekly_show_limit', weeklyShowLimitMessage(usage), {
            ok: false,
            limit: usage.limit,
            used: usage.used,
            resetsAt: usage.resetsAt,
          });
        }
        ownerSlotId = claim.id;
        claimedUpfront = true;
      }

      const updated = await setSpaceLive(space.id, true);

      // A second #541 window (caught by a follow-up audit): `created` was
      // `false` above because `startShowSession`'s own read found a session
      // already open -- but that read happened before this request's own
      // `isLive` write, not after it. A concurrent "end" can close that
      // session in between (or, with another "start" in the mix, a
      // refused one can delete the fresh session it made) and this request
      // would otherwise sail on believing it is airing something that no
      // longer exists: `isLive` true, nothing open, no claim behind it. Only
      // this `created === false` path is at risk — a session this request
      // created itself already has its own settled claim above, and its
      // disappearing afterward is just a legitimate concurrent "end", not
      // this bug.
      //
      // `created` is also `false` when `startShowSession` itself failed
      // (a DB error on its own read or write, swallowed there) rather than
      // because a session was genuinely found, so `confirmed` here is this
      // branch's own first look, not a re-read of something already known
      // open. It has to pass the same `claimed` check `startShowSession`
      // does (issue #555): an orphan a failed claim rollback left behind is
      // open but unclaimed, and reusing it here would be the exact free
      // show this request's own hint/hint-of-a-hint above was built to
      // refuse.
      if (!created) {
        const confirmed = await getOpenSession(space.id);
        if (confirmed?.claimed) {
          // Someone else's session is the one genuinely open now (another
          // concurrent "start" for this same host, racing a tab or a
          // flaky client). Converge onto it rather than keep operating on
          // our own possibly-stale reference. We did not create this
          // session, so any upfront slot we claimed is redundant: release it
          // (issue #682 re-audit). Usually already released at the top of the
          // handler, but this covers the path where openSession was undefined
          // there and the claim was kept "for the recovery path".
          openSession = confirmed;
          if (ownerSlotId) {
            await releaseWeeklyShowSlot(ownerSlotId);
            ownerSlotId = undefined;
            claimedUpfront = false;
          }
        } else {
          // Nothing is open at all: whatever we thought we were
          // continuing is gone, and nothing has replaced it. This is a
          // fresh show from here, whatever the earlier hint skipped.
          if (!claimedUpfront) {
            const claim = await claimWeeklyShowSlot(space.hostId, space.id);
            if (!claim.claimed) {
              // A refused start writes `isLive` in no direction at all
              // (028ed31's rule, which a fresh audit found this branch had
              // quietly broken): a "nothing open right now, so it's safe
              // to clear" check is itself a check-then-write race against
              // a concurrent start's own session create, and clearing here
              // can still land after a winner's `isLive=true`, taking its
              // paid, audible show off the duration-cap and listen-limit
              // sweeps. `endOverlongShows` (src/lib/live.ts) is what cleans
              // up a Space left `isLive=true` with nothing open; this
              // request's job is only to refuse. The show never aired, so the
              // co-host must not be charged for it either (issue #775) —
              // release their slot the same way the publish-failure branch
              // does.
              if (coHostSlotId) await releaseCoHostWeeklySlot(coHostSlotId);
              const usage = await weeklyShowUsage(space.hostId);
              return jsonError(403, 'weekly_show_limit', weeklyShowLimitMessage(usage), {
                ok: false,
                limit: usage.limit,
                used: usage.used,
                resetsAt: usage.resetsAt,
              });
            }
            // Track this claim so the atproto-failure branch below can
            // release it (issue #682 audit). Without this, a slot claimed
            // here would be orphaned if the publish later failed: this is
            // the third and last of the claim sites that feed ownerSlotId,
            // so a failed publish now refunds every slot this request took.
            ownerSlotId = claim.id;
          }
          const fresh = await startShowSession({
            spaceId: space.id,
            hostDid: space.hostId,
            tags: space.tags,
            // Already claimed by this point: either claimedUpfront, or the
            // claim just above this branch, which returns on failure.
            claimed: true,
          });
          openSession = fresh.session;
          created = fresh.created;
          if (created && openSession) paidSessionId = openSession.id;
          // We did not create the session we ended up on, so settle who pays
          // for it (issue #682 re-audit):
          if (!created && openSession) {
            if (openSession.claimed) {
              // Someone else's session is the one genuinely open: our own
              // claim is redundant, so release it rather than double-charge
              // the owner for one airing.
              if (ownerSlotId) {
                await releaseWeeklyShowSlot(ownerSlotId);
                ownerSlotId = undefined;
                claimedUpfront = false;
              }
            } else if (ownerSlotId) {
              // An unclaimed orphan a failed claim rollback left open: we are
              // now the one paying for it, so mark it claimed to keep the
              // orphan sweep from ending an in-use show. The mark is
              // single-winner (issue #772): if a racing start claimed it
              // first, we release our slot and ride along on their charge
              // instead of double-charging the owner.
              let won: boolean;
              try {
                won = await markSessionClaimed(openSession.id);
              } catch (err) {
                const discarded = await discardShowSession(openSession.id);
                if (discarded) {
                  if (ownerSlotId) await releaseWeeklyShowSlot(ownerSlotId);
                  // The show never aired (its session is gone), so the co-host
                  // must not be charged for it either (issue #775) — the same
                  // "release on every failed start" rule as the other refusal
                  // paths. Guarded on `discarded` for the same reason the
                  // owner's slot is (see the created-branch catch above).
                  if (coHostSlotId) await releaseCoHostWeeklySlot(coHostSlotId);
                }
                // A final decision about the slots has been made here (see the
                // created-branch catch above): the 500 catch must not release
                // or re-release on top of it (issue #777).
                slotSettled = true;
                throw err;
              }
              // We won the claim on this (previously unclaimed) orphan, so our
              // charge now backs it: track it so the 500 catch can discard it
              // and confirm it is gone before refunding (issue #777 audit).
              if (won) paidSessionId = openSession.id;
              if (!won) {
                // The mark flipped no row. That is ambiguous (issue #772
                // audit): either a racing "start" claimed this orphan first
                // (still open, now claimed, airing) or a racing "end" deleted
                // it. `markSessionClaimed` cannot tell the two apart, so
                // re-read the session.
                const stillOpen = await getOpenSession(space.id);
                // Only ride along when the re-read returns OUR session, still
                // open AND now claimed (a racing start claimed it first). A
                // different id or an unclaimed read must not be ridden along
                // on — that would go live for free on a session we don't own.
                if (
                  stillOpen &&
                  stillOpen.id === openSession.id &&
                  stillOpen.claimed
                ) {
                  // The SAME session is still open and now claimed: a racing
                  // "start" claimed this orphan first (issue #772). Release our
                  // redundant slot and ride along on their charge.
                  await releaseWeeklyShowSlot(ownerSlotId);
                  ownerSlotId = undefined;
                  claimedUpfront = false;
                } else {
                  // The session is gone, or the only open session is a
                  // *different* one (a racing "start" opened an unrelated
                  // session after ours was deleted). Undo the `isLive` write so
                  // we never leave `isLive` true with no open session and no
                  // ShowAiring row (a free, repeatable show), and fail the
                  // start. Do NOT ride along on a foreign session. Keep the
                  // slot: releasing it here could race a re-claim and leave a
                  // live show uncharged.
                  await setSpaceLive(space.id, false);
                  if (coHostSlotId) await releaseCoHostWeeklySlot(coHostSlotId);
                  return jsonError(
                    409,
                    'session_conflict',
                    'This show was ended while it was starting; please try again.',
                    { ok: false }
                  );
                }
              }
            }
          }
          // Re-check isLive (issue #820): between our setSpaceLive(true) above
          // and now, a concurrent "end" (or a rider's clearLiveIfNoOpenSession)
          // may have flipped isLive false. We just opened a fresh session in the
          // fallback above, so it would now sit open under isLive=false —
          // invisible to every sweep (all gated on isLive: true) and accruing
          // hostedSeconds off air. Discard it and release the slot rather than
          // leave a paid session open off air. Our session is the one we just
          // created, so a null here (isLive false) means the flag was cleared
          // under us; a racing "start" would instead leave a non-null live
          // session and is left to its own start to own.
          if (created && openSession) {
            const stillLive = await getLiveSession(space.id);
            if (!stillLive) {
              const discarded = await discardShowSession(openSession.id);
              if (discarded) {
                if (ownerSlotId) await releaseWeeklyShowSlot(ownerSlotId);
                if (coHostSlotId) await releaseCoHostWeeklySlot(coHostSlotId);
              }
              return jsonError(
                409,
                'session_conflict',
                'This show was ended while it was starting; please try again.',
                { ok: false }
              );
            }
          }
        }
      }

      // Tell the client when this show will end so it can count down and
      // end the show itself; the five-minute cron sweep is the backstop if
      // it doesn't.
      const startedAt = openSession?.startedAt ?? new Date();
      const endsAt =
        limits.maxShowMinutes !== null
          ? new Date(startedAt.getTime() + limits.maxShowMinutes * 60_000).toISOString()
          : null;
      // A restricted show (issue #331) never publishes the public "going
      // live" banner: that record sits in the host's own Bluesky repo,
      // visible to anyone who reads their profile, which would defeat the
      // point of restricting who can join.
      const isRestricted = isRestrictedAudience(space.audience);
      const result = isRestricted
        ? { ok: true as const }
        : await publishLiveStatus({
            session,
            spaceUrl,
            title: space.title,
            thumb,
            locale: user.locale,
          });
      if (!result.ok) {
        // Roll back the flag if ATProto publish failed so the UI does not
        // believe it is live when the banner is missing.
        await setSpaceLive(space.id, false).catch(() => undefined);
        await endShowSession({ spaceId: space.id });
        // The show never aired, so neither slot may be charged for it
        // (issue #682 audit). Release the owner's slot too, not just the
        // co-host's: a co-host on their own PDS (or one who revoked the
        // grant) can fail this publish at will, and must not be able to drain
        // the owner's weekly allowance by repeatedly triggering it.
        if (ownerSlotId) await releaseWeeklyShowSlot(ownerSlotId);
        if (coHostSlotId) {
          await releaseCoHostWeeklySlot(coHostSlotId);
        }
        logger.warn('live.start.atproto_failed', { spaceId: space.id, error: result.error });
        return jsonError(502, 'atproto_failed', 'Failed to publish live status.', { ok: false });
      }

      // The banner is published: the show has demonstrably aired. Any 500
      // thrown from here on (push, recording, audience open) must NOT release
      // the slots — the show is on air and the charge must stand (issue #777).
      aired = true;

      // Record who actually published the banner (issue #682): with
      // co-hosts, the person ending the show later may not be the one who
      // put it on air, and it is this person's record that `endLiveShow`
      // must delete. A restricted show never published one, so it stays
      // null.
      if (!isRestricted && openSession) {
        await setSessionLiveStatusDid(openSession.id, user.did);
      }

      // Re-check the session is still open before letting the audience hear
      // it (issue #560): publishLiveStatus is a write to the host's own
      // PDS, which can take arbitrarily long and whose timing the host
      // controls. A concurrent "end" landing while it was in flight has
      // already cleared isLive, closed this session and closed the
      // audience's subscriptions (src/lib/live.ts); reopening them here
      // would leave the audience subscribed to a show that is over,
      // invisible to both sweeps (endOverlongShows, the listen-limit
      // backstop), which only look at isLive=true, until the Space's
      // 24-hour TTL. `getLiveSession`, not `getOpenSession` (issue #576): it
      // joins on `isLive` so this also narrows the window where "end" has
      // already flipped it false but has not yet reached its own session
      // close.
      const freshSession = await getLiveSession(space.id);
      const stillOnAir = freshSession?.id === openSession?.id;
      if (!stillOnAir) {
        logger.warn('live.start.ended_during_publish', { spaceId: space.id });
        // A start that converged on a session it does not pay for (a "rider",
        // issue #776) must not leave the Space live once that session is gone:
        // with no live session at all there is nothing backing `isLive`, so
        // clear it rather than leave the Space "live" with no open session and
        // no ShowAiring row behind it. Only a rider (ownerSlotId undefined —
        // it converged on a session it does not pay for) performs this clear;
        // the session owner's slot is still charged, so its isLive write is
        // left to the normal end/rollback path. A *different* live session (a
        // racing start) leaves `freshSession` non-null, so only a fully empty
        // read clears the flag.
        //
        // The clear is a single conditional UPDATE (isLive=1 AND no open
        // session), not a read-then-`setSpaceLive(false)`: an unconditional
        // `setSpaceLive(false)` would bump `liveGeneration` even when a host's
        // End has already flipped `isLive` false, and that stray bump makes the
        // End's own generation-guarded close back off -- leaving a paid session
        // open off air for a later start to reuse without a slot claim. The
        // conditional form only touches the row (and bumps the generation) when
        // it is genuinely this rider's to clear.
        if (freshSession === null && ownerSlotId === undefined) {
          await clearLiveIfNoOpenSession(space.id).catch(() => undefined);
        }
        const current = (await getSpaceById(space.id)) ?? updated;
        return NextResponse.json(
          {
            ok: true,
            space: await withCoHosts(await withPlanBadges(toPublicSpace(current, origin)), space.id),
            record: result.record,
            uri: result.uri,
            endsAt: null,
            maxShowMinutes: limits.maxShowMinutes,
          },
          { status: 200 }
        );
      }

      // Let the audience hear the stage. Listeners who joined during the
      // pre-show hold tokens without the subscribe grant; flipping it here
      // makes LiveKit subscribe them to the published tracks.
      const opened = await setAudienceSubscriptions(roomName, true);
      if (opened < 0) {
        logger.warn('live.start.audience_subscriptions_failed', { spaceId: space.id });
      }

      // setAudienceSubscriptions is itself a list-then-per-listener loop,
      // not one atomic flip (issue #576): an "end" whose own close lands
      // while this loop is still walking the room lists it mid-loop, so the
      // listeners this start hasn't reached yet still read
      // canSubscribe:false -- the end's own target -- and it skips them;
      // this start then subscribes them right afterwards, left on outside
      // both sweeps. The re-check above catches an "end" that beat the open
      // to the punch; this one catches an "end" that landed during it, by
      // checking again now that the open loop has returned and undoing the
      // open if the show is over.
      const sessionAfterOpen = await getLiveSession(space.id);
      if (sessionAfterOpen?.id !== openSession?.id) {
        logger.warn('live.start.ended_during_audience_open', { spaceId: space.id });
        // Only undo the open when nothing is live at all. A *different*
        // session already live here means a fresh "start" raced its own way
        // in while this one's loop was running; that request owns the
        // audience now; closing it out from under that show would be this
        // stale request clobbering a legitimate one.
        if (sessionAfterOpen === null) {
          const closed = await setAudienceSubscriptions(roomName, false);
          if (closed < 0) {
            logger.warn('live.start.ended_during_audience_open.close_failed', {
              spaceId: space.id,
            });
          }
        }
        const current = (await getSpaceById(space.id)) ?? updated;
        return NextResponse.json(
          {
            ok: true,
            space: await withCoHosts(toPublicSpace(current, origin), space.id),
            record: result.record,
            uri: result.uri,
            endsAt: null,
            maxShowMinutes: limits.maxShowMinutes,
          },
          { status: 200 }
        );
      }

      // Backfill the weekly listen limit (issue #480) for anyone already in
      // the room from the pre-show hold: recordJoin no-ops with no session
      // open, so their original join call never started their listenSince.
      // Counting from now (not their original join time) is correct — the
      // hold keeps their subscribe grant off, so they hear nothing until
      // this moment.
      const preShowListeners = await getRoomListenerIdentities(roomName);
      if (preShowListeners) {
        await Promise.all(
          preShowListeners.map((identity) => recordJoin({ spaceId: space.id, identity, role: 'listener' }))
        );
      }

      // Same backfill for the stage (issue #539): a co-host, invited
      // speaker, or the host themself already in the room from the
      // pre-show hold has the same no-op gap, so their stage time never
      // reaches hostedSeconds/listener aggregation in endShowSession. The
      // role is the co-host-aware predicate (issue #682): the owner and any
      // accepted co-host on stage are "host", everyone else a speaker.
      const preShowSpeakers = await getRoomSpeakerIdentities(roomName);
      if (preShowSpeakers) {
        await Promise.all(
          preShowSpeakers.map(async (identity) =>
            recordJoin({
              spaceId: space.id,
              identity,
              role: (await isShowHost(space, identity)) ? 'host' : 'speaker',
            })
          )
        );
      }

      // Charge the co-hosts actually in the room for this airing (issue
      // #682 audit). The acting co-host was already claimed before
      // setSpaceLive above; the rest of the co-hosts on stage are charged
      // here. A co-host whose claim fails (out of their weekly allowance) is
      // not charged — their mic is revoked instead, so an out-of-allowance
      // co-host can neither air nor keep publishing. Co-hosts who are not in
      // the room are charged on join by mayHostAiring, never here: nobody
      // asleep at home is charged for a show they did not host.
      //
      // Best-effort: a failure to enumerate or charge the co-hosts must never
      // fail the go-live itself (a show must not be kept off the air by a
      // secondary accounting write).
      try {
        if (preShowSpeakers) {
          const coHostDids = new Set(
            (await listAcceptedCoHosts(space.id)).map((coHost) => coHost.did)
          );
          await Promise.all(
            preShowSpeakers
              .filter((identity) => coHostDids.has(identity))
              .map(async (identity) => {
                const claim = await claimCoHostWeeklySlot(identity, space.id, startedAt);
                if (!claim.charged) {
                  // Out of allowance: revoke the mic rather than charge them.
                  await muteParticipant(roomName, identity, true);
                }
              })
          );
        }
      } catch (err) {
        logger.warn('live.cohost_claim_failed', { err, spaceId: space.id });
      }

      await broadcastRoomData(roomName, {
        type: 'on_air_changed',
        spaceId: space.id,
        onAir: true,
        endsAt,
        maxShowMinutes: limits.maxShowMinutes,
      });

      // Web Push to everyone who asked to be notified. Best-effort and
      // awaited: the Worker may not keep running after the response. The
      // notification's URL must be the canonical public origin, never the
      // request Host.
      await pushRemindersOnAir(
        {
          id: space.id,
          title: space.title,
          hostId: space.hostId,
          audience: space.audience,
          host: { handle: user.handle, displayName: null },
        },
        defaultPublicOrigin()
      );
      // A show restricted to "invited" alone (issue #331, multi-select
      // issue #675) skips the followers/show-followers push: that audience
      // was never promised entry. The "followers"/"following" modes still
      // get it — plausibly still want to know (owner's call, issue #331 —
      // left open, non-blocking) — including when OR'd with "invited".
      // The gate is isRestrictedAudience, not `modes.length === 0`:
      // audienceModes() also returns [] for an audience value this build
      // does not recognise (a newer build's mode, or a rollback reading an
      // older row — issue #740), and that must fail closed, not read as
      // "public" (issue #743).
      const modes = audienceModes(space.audience);
      if (
        !isRestrictedAudience(space.audience) ||
        modes.includes(SPACE_AUDIENCE.FOLLOWERS) ||
        modes.includes(SPACE_AUDIENCE.FOLLOWING)
      ) {
        await pushHostFollowersOnAir(
          {
            id: space.id,
            title: space.title,
            audience: space.audience,
            host: { did: user.did, handle: user.handle, displayName: null },
          },
          defaultPublicOrigin()
        );
        await pushShowFollowersOnAir(
          {
            id: space.id,
            title: space.title,
            hostId: space.hostId,
            audience: space.audience,
            host: { handle: user.handle, displayName: null },
          },
          defaultPublicOrigin()
        );
      }

      // Recording is best-effort: if the Egress service is unreachable or
      // misconfigured we still want the host to be live. We only return an
      // error in the JSON envelope when startRecording fails; the space
      // itself is already marked live. A Free host (issue #481) has no
      // recording at all in their plan: skip silently, with no
      // recordingError — there's nothing to hint at failing.
      let recordingError: string | undefined;
      if (limits.canRecord) {
        try {
          const existing = await findActiveRecordingForSpace(space.id);
          if (!existing) {
            const startedAt = new Date();
            const s3Key = buildRecordingKey(roomName, startedAt);
            const started = await startRecording(roomName, { filepath: s3Key });
            if (started) {
              await createRecording({
                spaceId: space.id,
                hostDid: user.did,
                egressId: started.egressId,
                s3Key,
                contentType: 'audio/mp4',
                now: startedAt,
              });
            } else {
              recordingError = 'recording_unavailable';
              logger.warn('recording.start.unavailable', {
                spaceId: space.id,
              });
            }
          }
        } catch (err) {
          recordingError = 'recording_failed';
          logger.error('recording.start.failed', { err, spaceId: space.id });
        }
      }

      return NextResponse.json(
        {
          ok: true,
          space: await withCoHosts(await withPlanBadges(toPublicSpace(updated, origin)), space.id),
          record: result.record,
          uri: result.uri,
          endsAt,
          maxShowMinutes: limits.maxShowMinutes,
          ...(recordingError ? { recordingError } : {}),
        },
        { status: 200 }
      );
    }

    // action === 'end'
    const endReason: EndReason | undefined = END_REASONS.includes(body.reason as EndReason)
      ? (body.reason as EndReason)
      : undefined;
    // The host's own direct end: the only caller of endLiveShow allowed to
    // back off to a concurrent "start" that reused the session (issue #557
    // security follow-up; see EndLiveShowOptions in src/lib/live.ts). The
    // session is attributed to the owner (host of record) so the duration-cap
    // event and the status-delete fallback both resolve against the owner's
    // plan, not whoever happened to press "end" (issue #682).
    const { space: updated, atproto } = await endLiveShow(
      space.id,
      { did: space.hostId, handle: user.handle },
      endReason,
      { hostInitiated: true }
    );

    return NextResponse.json(
      {
        ok: true,
        space: await withCoHosts(await withPlanBadges(toPublicSpace(updated, origin)), space.id),
        atproto: atproto.ok,
        atprotoError: atproto.ok ? undefined : atproto.error,
      },
      { status: 200 }
    );
  } catch (err) {
    logger.error('live.action_failed', { err, spaceId: space.id, action });
    // A 500 thrown before the show demonstrably aired (i.e. before
    // `publishLiveStatus` succeeded, so `aired` is still false) must not leave
    // the host charged for a show that never aired (issue #777). Release the
    // co-host's slot, and the owner's slot too — but only once the session the
    // owner paid for is confirmed gone (see below): the same 500 paths (a DB
    // error in setSpaceLive, getOpenSession, …) leak both. A 500 thrown
    // *after* the banner published (`aired` true — push, recording, audience
    // open) must NOT release: the show is on air and the charge stands. Gated
    // on `start` because an "end" 500 is for a show that is already airing,
    // whose charge must stand.
    //
    // `slotSettled` guards the one case where an inner handler has already
    // made a FINAL decision about the slots: the markSessionClaimed-failure
    // path (issue #603/#607) releases the slot only if the session is
    // confirmed gone, and deliberately keeps it when the discard failed (the
    // session may still be airing). That decision must not be overridden here.
    if (action === 'start' && !aired && !slotSettled) {
      if (coHostSlotId) await releaseCoHostWeeklySlot(coHostSlotId);
      if (ownerSlotId && paidSessionId) {
        // This request created (or claimed) the session its charge is for:
        // discard it and refund only once the discard confirms it is gone.
        // If the discard fails the session may still be airing, so the charge
        // must stand — releasing it would let the next start ride along on a
        // session that is still open and claimed, for free (issue #777 audit).
        const discarded = await discardShowSession(paidSessionId);
        if (discarded) await releaseWeeklyShowSlot(ownerSlotId);
        // If the discard did not confirm the session is gone, keep the charge:
        // the session may still be airing and must not become a free ride.
      }
      // When this request did not create/claim a session it is responsible for
      // (no paidSessionId), we cannot confirm any session is gone, so the charge
      // is deliberately KEPT rather than released (issue #777 audit).
    }
    return jsonError(500, 'live_failed', 'Live action failed.', { ok: false });
  }
}
