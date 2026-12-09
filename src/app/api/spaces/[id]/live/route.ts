// src/app/api/spaces/[id]/live/route.ts
//
// POST /api/spaces/[id]/live — toggle the host's on-air state. Requires
// auth and host role.
//
//   action 'start': set Space.isLive, open the audience's subscribe grant,
//     publish the app.bsky.actor.status/self record, open a ShowSession and
//     start the recording.
//   action 'end':   the reverse; an optional `reason: 'duration_limit'` is
//     broadcast with `on_air_changed` so the host sees why it ended.
//
// Every room participant gets an `on_air_changed` message carrying the same
// `endsAt`/`maxShowMinutes` as the response (null when off air or unlimited).
//
// Response: { ok, space, record?, endsAt?, maxShowMinutes? } or
//           { ok: false, error, message? }.
//
// A fresh show also checks the weekly show allowance
// (src/lib/weekly-show-limit.ts); over the limit it returns 403
// `weekly_show_limit` with body { ok, error, message, limit, used, resetsAt }.
// Re-going live in an open session is not a new show, so it is never refused
// here.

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
  // A co-host may take a show on and off air too; the same mayHostAiring
  // predicate the join and stage routes use decides it. A co-host out of
  // weekly allowance is refused here rather than handed a free airing.
  const canHost = await mayHostAiring(space, user.did);
  if (!canHost.allowed) {
    // Non-hosts get 404, not 403, so this route can't confirm the show
    // exists. A co-host refused for allowance is still a host: 403.
    if (!(await isShowHost(space, user.did))) {
      return jsonError(404, 'not_found', undefined, { ok: false });
    }
    return jsonError(403, 'forbidden', 'Only the host can toggle live state.', { ok: false });
  }
  // mayHostAiring may have charged an accepted co-host for an open session.
  // Track the slot so a later refusal can release it — but only when THIS
  // request created the charge (fresh); a re-join's pre-existing row must not
  // be refunded here, or a co-host could defeat their weekly cap.
  let coHostSlotId: string | undefined = canHost.fresh ? canHost.slotId : undefined;

  // True once the show demonstrably aired (banner published, or an
  // already-airing claimed session confirmed). A 500 before this must release
  // the slots; after it, the charge stands.
  let aired = false;
  // Set once the slots for this request are finally settled, so the 500 catch
  // below must not release or re-release on top of it.
  let slotSettled = false;
  // The owner's ShowAiring row claimed by THIS request, so a later refusal —
  // or a 500 before the show aired — can release it rather than leaving the
  // owner charged for a show that never aired. Declared here so the 500 catch
  // can release it too.
  let ownerSlotId: string | undefined;
  // The ShowSession this request's owner-slot charge pays for (set only when
  // this request created it or claimed an unclaimed orphan). The 500 catch
  // discards it and confirms it is gone before refunding the slot.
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
      // Already on air: re-going live in an open, *claimed* session is a free
      // no-op — answer with today's state rather than re-run the
      // eligibility/claim/publish machinery (which would give this call a
      // failure branch that could roll back a healthy show). `space.isLive`
      // is only a fast-path hint; `getLiveSession` (gated behind it) is the
      // authoritative check. An unclaimed session is an orphan a failed claim
      // left behind: it must fall through to the ordinary start below, which
      // claims (and pays for) it.
      if (space.isLive) {
        const liveSession = await getLiveSession(space.id);
        if (liveSession?.claimed) {
          // A claimed live session means the show is airing: a 500 from here
          // on must not refund the co-host's slot.
          aired = true;
          // Limits resolve from the owner, not the acting co-host.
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

      // Re-check eligibility so a scheduled show from an account that no
      // longer qualifies can't air. Fails open: the host already passed this
      // once to create the show, so a lookup failure doesn't block it.
      const eligibility = await checkHostEligibility(user, { failOpen: true });
      if (!eligibility.eligible) {
        // The show will not air, so refund a co-host mayHostAiring charged.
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

      // A restricted audience outlives the paid plan, and a show can go live
      // again through this route with no reopen/PATCH call, so the plan gate
      // must be checked here too. It reads the OWNER's plan, not the caller's:
      // a co-host may take a show on air, so the caller's own plan is
      // irrelevant to whether THIS show may air.
      if (
        isRestrictedAudience(space.audience) &&
        !(await canUsePaidFeatures({ did: space.hostId }))
      ) {
        // The show will not air, so refund a co-host mayHostAiring charged.
        if (coHostSlotId) await releaseCoHostWeeklySlot(coHostSlotId);
        return jsonError(403, PLAN_REQUIRED, PAID_FEATURE_MESSAGES.audience, { ok: false });
      }

      // Weekly show allowance: only a fresh show costs it — re-going live in
      // an open session isn't a new show (startShowSession is idempotent).
      // This early read is only a fast path that skips the claim in the common
      // case; it must never be what the claim decision relies on, because a
      // concurrent "end" can close the session before startShowSession writes.
      const alreadyOpenHint = await getOpenSession(space.id);
      let claimedUpfront = false;
      if (!alreadyOpenHint) {
        // The claim is one atomic conditional write, not a count-then-insert:
        // concurrent "start" requests for different shows must never both pass
        // a count taken before either wrote its row.
        const claim = await claimWeeklyShowSlot(space.hostId, space.id);
        if (!claim.claimed) {
          // The show will not air, so refund a co-host mayHostAiring charged.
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
      // plan.
      let { session: openSession, created } = await startShowSession({
        spaceId: space.id,
        hostDid: space.hostId,
        tags: space.tags,
        claimed: claimedUpfront,
      });
      if (created && openSession) paidSessionId = openSession.id;

      // If we claimed a slot up front but ended up reusing a session we did
      // not create (a concurrent "start" won the race), our upfront claim is
      // redundant: that session's own claim counts. Release ours so the owner
      // isn't charged twice. A failed startShowSession leaves openSession
      // undefined, so its (still valid) upfront claim is kept for the
      // recovery path below rather than released here.
      if (!created && openSession && claimedUpfront && ownerSlotId) {
        await releaseWeeklyShowSlot(ownerSlotId);
        claimedUpfront = false;
        ownerSlotId = undefined;
      }

      // Duration cap, read once and reused for `endsAt` below. Resolved from
      // the owner, not the acting co-host: a co-host airing someone else's
      // show must not inherit a longer cap than the owner's plan allows.
      const limits = await showLimitsFor(space.hostId);

      // A reused session already past its duration cap must never be handed
      // back as the current show: a host could otherwise keep an expired show
      // "live" indefinitely by timing "start" calls around the sweep's tick,
      // reusing it for free. Close it out the way the sweep would, then start
      // clean so the checks below see a session this call itself created.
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

      // A session this call created must have a claimed slot before it's
      // considered live. If it can't be paid for, it's deleted outright and
      // `isLive` is never touched — the flag is only written below, once the
      // start is committed to airing. Writing it here and rolling it back on a
      // refusal could leave `isLive` false over an open, audible session, which
      // stops the duration-cap and listen-limit sweeps (both gated on
      // `isLive`) from enforcing that show at all.
      if (created && !claimedUpfront) {
        const claimedAt = new Date();
        let claim: ClaimResult;
        try {
          claim = await claimWeeklyShowSlot(space.hostId, space.id, claimedAt);
        } catch (err) {
          // A failed write is not a claim: undo the session rather than leave
          // it open and uncounted, and let the 500 stand.
          if (openSession) await discardShowSession(openSession.id);
          throw err;
        }
        if (!claim.claimed) {
          if (openSession) await discardShowSession(openSession.id);
          // The show will not air, so refund a co-host mayHostAiring charged.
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
            // The claim landed but the mark that keeps this session off the
            // orphan sweep did not. A paid, airing show left unclaimed would be
            // swept as an orphan, so fail the start and undo both the session
            // and the slot. The slot is only released once the session is
            // confirmed gone: a failed discard may leave it still airing.
            const discarded = await discardShowSession(openSession.id);
            if (discarded) {
              await releaseWeeklyShowSlot(claim.id);
              if (coHostSlotId) await releaseCoHostWeeklySlot(coHostSlotId);
            }
            // A final slot decision has been made here; the 500 catch must not
            // release or re-release on top of it.
            slotSettled = true;
            throw err;
          }
          if (!won) {
            // The mark flipped no row: either a racing "start" claimed this
            // session first (still open, now claimed, airing) or a racing "end"
            // deleted it. Re-read to tell the two apart.
            const stillOpen = await getOpenSession(space.id);
            // Only ride along when the re-read returns OUR session, still open
            // AND now claimed (a racing start claimed it first). A different id
            // or an unclaimed read must not be ridden along on — that would go
            // live for free on a session we don't own.
            if (stillOpen && stillOpen.id === openSession.id && stillOpen.claimed) {
              // A racing "start" claimed this same session first. Don't discard
              // it (it's live, paid, in use); release our now-redundant slot and
              // ride along on the winner's charge.
              await releaseWeeklyShowSlot(ownerSlotId);
              ownerSlotId = undefined;
              claimedUpfront = false;
            } else {
              // The session is gone, or the only open one is a different session
              // we don't own. Don't ride along on a foreign session: fail the
              // start rather than set `isLive` over a session we don't own.
              // Keep the owner's slot (releasing it could race a re-claim and
              // leave a live show uncharged); release the co-host's, since the
              // show isn't airing for them either.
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

      // A co-host pressing On air must hold a valid charge for this airing:
      // claim their slot before the show goes live and refuse with
      // weekly_show_limit if their allowance is exhausted. This is an
      // idempotent re-join of the charge mayHostAiring may have taken; it's
      // tracked for release only when this request created it (fresh).
      if (user.did !== space.hostId) {
        const coHostClaim = await claimCoHostWeeklySlot(
          user.did,
          space.id,
          openSession?.startedAt ?? new Date()
        );
        if (!coHostClaim.charged) {
          // Out of allowance: the show must not air. Undo the owner's slot
          // claim and any session this request opened.
          if (created && openSession) {
            const discarded = await discardShowSession(openSession.id);
            if (discarded && ownerSlotId) await releaseWeeklyShowSlot(ownerSlotId);
          } else if (ownerSlotId) {
            await releaseWeeklyShowSlot(ownerSlotId);
          }
          // The show will not air, so refund the co-host's own slot too.
          if (coHostSlotId) await releaseCoHostWeeklySlot(coHostSlotId);
          const usage = await weeklyShowUsage(user.did);
          return jsonError(403, 'weekly_show_limit', weeklyShowLimitMessage(usage), {
            ok: false,
            limit: usage.limit,
            used: usage.used,
            resetsAt: usage.resetsAt,
          });
        }
        // Track the slot for release only when THIS request created the
        // charge; a re-joined row belongs to the request that created it.
        if (coHostClaim.fresh) coHostSlotId = coHostClaim.slotId;
      }

      // Converging on an unclaimed session we didn't create (an orphan a
      // failed claim rollback left behind): claim the owner's slot NOW, before
      // flipping `isLive`, so a refused claim never leaves the Space live over
      // an unpaid session.
      if (!created && openSession && !openSession.claimed && !claimedUpfront) {
        const claim = await claimWeeklyShowSlot(space.hostId, space.id);
        if (!claim.claimed) {
          // Out of allowance: the show must not air, so release the co-host's
          // slot too.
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

      // `created` is false here when startShowSession found an already-open
      // session — but that read happened before this request's own `isLive`
      // write, so a concurrent "end" may have closed it since. Re-confirm
      // before trusting it. (A session this request created itself already has
      // a settled claim above, so only this path is at risk.) `created` is
      // also false when startShowSession itself failed, so `confirmed` below is
      // this branch's own first look, not a re-read of something known open.
      // It must pass the same `claimed` check startShowSession does: an orphan
      // a failed claim rollback left behind is open but unclaimed, and reusing
      // it would be a free show.
      if (!created) {
        const confirmed = await getOpenSession(space.id);
        if (confirmed?.claimed) {
          // Someone else's session is the one genuinely open now (another
          // concurrent "start" for this host). Converge onto it rather than
          // keep operating on our possibly-stale reference. We didn't create
          // it, so any upfront slot we claimed is redundant: release it.
          openSession = confirmed;
          if (ownerSlotId) {
            await releaseWeeklyShowSlot(ownerSlotId);
            ownerSlotId = undefined;
            claimedUpfront = false;
          }
        } else {
          // Nothing is open at all: whatever we thought we were continuing is
          // gone. This is a fresh show from here.
          if (!claimedUpfront) {
            const claim = await claimWeeklyShowSlot(space.hostId, space.id);
            if (!claim.claimed) {
              // A refused start writes `isLive` in no direction at all: a
              // "nothing open now, so it's safe to clear" check would race a
              // concurrent start's session create, and clearing here could land
              // after a winner's `isLive=true`, taking its paid, audible show
              // off the duration-cap and listen-limit sweeps. endOverlongShows
              // (src/lib/live.ts) cleans up a Space left `isLive=true` with
              // nothing open; this request's job is only to refuse. Release the
              // co-host's slot too.
              if (coHostSlotId) await releaseCoHostWeeklySlot(coHostSlotId);
              const usage = await weeklyShowUsage(space.hostId);
              return jsonError(403, 'weekly_show_limit', weeklyShowLimitMessage(usage), {
                ok: false,
                limit: usage.limit,
                used: usage.used,
                resetsAt: usage.resetsAt,
              });
            }
            // Track this claim so the atproto-failure branch below can release
            // it; without this a slot claimed here would be orphaned if the
            // publish later failed.
            ownerSlotId = claim.id;
          }
          const fresh = await startShowSession({
            spaceId: space.id,
            hostDid: space.hostId,
            tags: space.tags,
            // Already claimed by this point: either claimedUpfront, or the
            // claim just above, which returns on failure.
            claimed: true,
          });
          openSession = fresh.session;
          created = fresh.created;
          if (created && openSession) paidSessionId = openSession.id;
          // We did not create the session we ended up on, so settle who pays:
          if (!created && openSession) {
            if (openSession.claimed) {
              // Someone else's session is genuinely open: our claim is
              // redundant, so release it rather than double-charge the owner.
              if (ownerSlotId) {
                await releaseWeeklyShowSlot(ownerSlotId);
                ownerSlotId = undefined;
                claimedUpfront = false;
              }
            } else if (ownerSlotId) {
              // An unclaimed orphan a failed claim rollback left open: we are
              // now paying for it, so mark it claimed to keep the orphan sweep
              // from ending an in-use show. The mark is single-winner: if a
              // racing start claimed it first, we release our slot and ride
              // along on their charge instead of double-charging.
              let won: boolean;
              try {
                won = await markSessionClaimed(openSession.id);
              } catch (err) {
                const discarded = await discardShowSession(openSession.id);
                if (discarded) {
                  if (ownerSlotId) await releaseWeeklyShowSlot(ownerSlotId);
                  if (coHostSlotId) await releaseCoHostWeeklySlot(coHostSlotId);
                }
                // A final slot decision has been made here; the 500 catch must
                // not release or re-release on top of it.
                slotSettled = true;
                throw err;
              }
              // We won the claim on this (previously unclaimed) orphan, so our
              // charge now backs it: track it so the 500 catch can discard it
              // and confirm it is gone before refunding.
              if (won) paidSessionId = openSession.id;
              if (!won) {
                // The mark flipped no row: a racing "start" claimed this orphan
                // first (still open, now claimed, airing) or a racing "end"
                // deleted it. Re-read to tell the two apart.
                const stillOpen = await getOpenSession(space.id);
                // Only ride along when the re-read returns OUR session, still
                // open AND now claimed. A different id or an unclaimed read must
                // not be ridden along on — that would go live for free on a
                // session we don't own.
                if (
                  stillOpen &&
                  stillOpen.id === openSession.id &&
                  stillOpen.claimed
                ) {
                  // A racing "start" claimed this orphan first. Release our
                  // redundant slot and ride along on their charge.
                  await releaseWeeklyShowSlot(ownerSlotId);
                  ownerSlotId = undefined;
                  claimedUpfront = false;
                } else {
                  // The session is gone, or the only open one is a different
                  // session we don't own. Undo the `isLive` write so we never
                  // leave it true with no open session and no ShowAiring row,
                  // and fail the start. Keep our slot: releasing it could race
                  // a re-claim and leave a live show uncharged.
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

      // Tell the client when this show will end so it can count down; the
      // cron sweep is the backstop if it doesn't.
      const startedAt = openSession?.startedAt ?? new Date();
      const endsAt =
        limits.maxShowMinutes !== null
          ? new Date(startedAt.getTime() + limits.maxShowMinutes * 60_000).toISOString()
          : null;
      // A restricted show never publishes the public banner: that record sits
      // in the host's public Bluesky repo and would defeat the restriction.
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
        // Roll back the flag if the ATProto publish failed so the UI doesn't
        // believe it is live when the banner is missing.
        await setSpaceLive(space.id, false).catch(() => undefined);
        await endShowSession({ spaceId: space.id });
        // The show never aired, so neither slot may be charged for it. Release
        // the owner's slot too, not just the co-host's: a co-host on their own
        // PDS (or one who revoked the grant) can fail this publish at will and
        // must not be able to drain the owner's weekly allowance.
        if (ownerSlotId) await releaseWeeklyShowSlot(ownerSlotId);
        if (coHostSlotId) {
          await releaseCoHostWeeklySlot(coHostSlotId);
        }
        logger.warn('live.start.atproto_failed', { spaceId: space.id, error: result.error });
        return jsonError(502, 'atproto_failed', 'Failed to publish live status.', { ok: false });
      }

      // The banner is published: the show has aired. A 500 from here on must
      // not release the slots — the show is on air and the charge stands.
      aired = true;

      // Record who actually published the banner: with co-hosts, the person
      // ending the show later may not be the one who put it on air, and it is
      // this person's record that `endLiveShow` must delete.
      if (!isRestricted && openSession) {
        await setSessionLiveStatusDid(openSession.id, user.did);
      }

      // Re-check the session is still open before letting the audience hear
      // it: publishLiveStatus is a write to the host's own PDS that can take
      // arbitrarily long, so a concurrent "end" may have landed while it was
      // in flight (clearing isLive, closing the session and the audience's
      // subscriptions). Reopening them here would leave the audience
      // subscribed to a show that is over, invisible to both sweeps
      // (endOverlongShows, the listen-limit backstop), which only look at
      // isLive=true, until the Space's 24-hour TTL. `getLiveSession` (not
      // getOpenSession) joins on `isLive`, which also narrows the window where
      // "end" has flipped it false but not yet closed its session.
      const freshSession = await getLiveSession(space.id);
      const stillOnAir = freshSession?.id === openSession?.id;
      if (!stillOnAir) {
        logger.warn('live.start.ended_during_publish', { spaceId: space.id });
        // A start that converged on a session it does not pay for (a "rider")
        // must not leave the Space live once that session is gone: with no
        // live session there is nothing backing `isLive`. Only a rider
        // (ownerSlotId undefined) clears it; the session owner's slot is still
        // charged, so its isLive write is left to the normal end/rollback
        // path. A *different* live session (a racing start) leaves
        // freshSession non-null, so only a fully empty read clears the flag.
        //
        // The clear is a single conditional UPDATE (isLive=1 AND no open
        // session), not a read-then-setSpaceLive(false): an unconditional
        // write would bump `liveGeneration` even after an End has already
        // flipped isLive false, and that stray bump makes the End's
        // generation-guarded close back off, leaving a paid session open off
        // air for a later start to reuse without a slot claim.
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
      // pre-show hold hold tokens without the subscribe grant; flipping it
      // here makes LiveKit subscribe them to the published tracks.
      const opened = await setAudienceSubscriptions(roomName, true);
      if (opened < 0) {
        logger.warn('live.start.audience_subscriptions_failed', { spaceId: space.id });
      }

      // setAudienceSubscriptions is a list-then-per-listener loop, not one
      // atomic flip: an "end" whose close lands while it is still walking the
      // room skips the listeners this start hasn't reached yet (they still
      // read canSubscribe:false, the end's own target), and this start then
      // subscribes them right afterwards, leaving them on outside both sweeps.
      // So re-check now that the loop has returned and undo the open if the
      // show is over in the meantime.
      const sessionAfterOpen = await getLiveSession(space.id);
      if (sessionAfterOpen?.id !== openSession?.id) {
        logger.warn('live.start.ended_during_audience_open', { spaceId: space.id });
        // Only undo the open when nothing is live at all. A *different*
        // session already live here means a fresh "start" raced in while this
        // loop was running; that request owns the audience now, so don't
        // clobber it.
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

      // Backfill the weekly listen limit for anyone already in the room from
      // the pre-show hold: recordJoin no-ops with no session open, so their
      // original join never started their listenSince. Counting from now is
      // correct — the hold keeps their subscribe grant off until this moment.
      const preShowListeners = await getRoomListenerIdentities(roomName);
      if (preShowListeners) {
        await Promise.all(
          preShowListeners.map((identity) => recordJoin({ spaceId: space.id, identity, role: 'listener' }))
        );
      }

      // Same backfill for the stage: a co-host, invited speaker, or the host
      // already in the room from the hold has the same no-op gap, so their
      // stage time would otherwise never reach the aggregation in
      // endShowSession. The role is the co-host-aware predicate: the owner
      // and any accepted co-host on stage are "host", everyone else a speaker.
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

      // Charge the co-hosts actually in the room for this airing. The acting
      // co-host was already claimed before setSpaceLive; the rest are charged
      // here. A co-host whose claim fails (out of allowance) is not charged —
      // their mic is revoked instead. Co-hosts not in the room are charged on
      // join by mayHostAiring, never here.
      //
      // Best-effort: a failure to enumerate or charge the co-hosts must never
      // fail the go-live itself.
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
      // A show restricted to "invited" alone skips the followers/show-
      // followers push: that audience was never promised entry. The
      // "followers"/"following" modes still get it. The gate is
      // isRestrictedAudience, not `modes.length === 0`: audienceModes() also
      // returns [] for an unrecognised audience value (a newer build's mode,
      // or a rollback reading an older row), which must fail closed, not read
      // as "public".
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
      // error in the JSON envelope when startRecording fails; the space is
      // already marked live. A Free host has no recording in their plan: skip
      // silently, with no recordingError.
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
    // back off to a concurrent "start" that reused the session (see
    // EndLiveShowOptions in src/lib/live.ts). The session is attributed to the
    // owner (host of record) so the duration-cap event and the status-delete
    // fallback resolve against the owner's plan, not whoever pressed "end".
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
    // A 500 thrown before the show demonstrably aired (`aired` false) must not
    // leave the host charged for a show that never aired: release the co-host's
    // slot, and the owner's too — but only once the session the owner paid for
    // is confirmed gone. A 500 thrown *after* the banner published (`aired`
    // true) must NOT release: the show is on air and the charge stands. Gated
    // on `start` because an "end" 500 is for a show already airing.
    //
    // `slotSettled` guards the one case where an inner handler already made a
    // FINAL decision about the slots (the markSessionClaimed-failure path): it
    // releases only if the session is confirmed gone and deliberately keeps the
    // slot when the discard failed. That decision must not be overridden here.
    if (action === 'start' && !aired && !slotSettled) {
      if (coHostSlotId) await releaseCoHostWeeklySlot(coHostSlotId);
      if (ownerSlotId && paidSessionId) {
        // This request created (or claimed) the session its charge is for:
        // discard it and refund only once the discard confirms it is gone. If
        // the discard fails the session may still be airing, so the charge
        // stands — releasing it would let the next start ride along for free.
        const discarded = await discardShowSession(paidSessionId);
        if (discarded) await releaseWeeklyShowSlot(ownerSlotId);
      }
      // With no paidSessionId this request is not responsible for any session,
      // so we can't confirm one is gone: the charge is deliberately kept.
    }
    return jsonError(500, 'live_failed', 'Live action failed.', { ok: false });
  }
}
