// src/lib/cost-estimate.ts
//
// Estimates this month's infrastructure cost (LiveKit, Cloudflare) and
// subscription revenue from Rabble's own activity data, for the Costs card
// on the admin dashboard. Every figure is an estimate derived from our own
// usage (participant minutes, recording durations, active subscriptions),
// priced at the providers' published list rates — it is not their bill.
//
// The rates and per-participant assumptions live in the constants at the
// bottom of this file so they can be updated in one place.

import { prisma } from '@/lib/db';
import { PLAN_PRICE_CENTS } from '@/lib/plans';
import { SUBSCRIPTION_GRACE_MS } from '@/lib/subscriptions';

/**
 * LiveKit plans (livekit.com/pricing). `included*` are the allowances each
 * plan bundles; usage beyond them is billed per unit at the `overage*` rate.
 * "Transcode minutes" here are the audio-only recording minutes Rabble
 * generates, which LiveKit bills in the same unit.
 */
export const LIVEKIT_PLANS = {
  ship: {
    label: 'Ship',
    monthlyFeeUsd: 50,
    includedParticipantMinutes: 150_000,
    includedTranscodeMinutes: 600,
    includedBandwidthGb: 250,
    overagePerMinuteUsd: 0.0005,
    overagePerTranscodeMinuteUsd: 0.005,
    overagePerGbUsd: 0.12,
  },
  scale: {
    label: 'Scale',
    monthlyFeeUsd: 500,
    includedParticipantMinutes: 1_500_000,
    includedTranscodeMinutes: 8_000,
    includedBandwidthGb: 3_000,
    overagePerMinuteUsd: 0.0004,
    overagePerTranscodeMinuteUsd: 0.004,
    overagePerGbUsd: 0.1,
  },
} as const;

export type LiveKitPlanId = keyof typeof LIVEKIT_PLANS;

/** Cloudflare Workers Paid plan assumptions. */
export const CLOUDFLARE = {
  /** Workers Paid base fee. */
  baseMonthlyUsd: 5,
  includedRequests: 10_000_000,
  includedCpuMs: 30_000_000,
  overagePerMillionRequestsUsd: 0.3,
  overagePerMillionCpuMsUsd: 0.02,
  /** Worker requests a participant generates per hour in a room. */
  requestsPerParticipantHour: 300,
  /** CPU-ms each of those requests burns. */
  cpuMsPerRequest: 15,
  /** Whisper transcription, per transcribed audio-minute. */
  whisperPerTranscribedMinuteUsd: 0.0005,
} as const;

/** Downstream bandwidth a listener pulls per hour, in MB. */
export const BANDWIDTH_MB_PER_LISTENER_HOUR = 22.5;

export interface LiveKitQuote {
  shipUsd: number;
  scaleUsd: number;
  /** The plan that comes out cheaper for this usage. */
  cheapestPlan: LiveKitPlanId;
  cheapestUsd: number;
}

/**
 * Price one month of LiveKit usage on both plans and report the cheaper.
 * `recordingMinutes` are audio-only recording minutes, billed as
 * transcode minutes; `bandwidthGb` is downstream bandwidth in GB.
 */
export function quoteLiveKit(
  participantMinutes: number,
  recordingMinutes: number,
  bandwidthGb: number
): LiveKitQuote {
  const shipUsd = quoteLiveKitPlan(LIVEKIT_PLANS.ship, participantMinutes, recordingMinutes, bandwidthGb);
  const scaleUsd = quoteLiveKitPlan(LIVEKIT_PLANS.scale, participantMinutes, recordingMinutes, bandwidthGb);
  const cheapestPlan: LiveKitPlanId = scaleUsd < shipUsd ? 'scale' : 'ship';
  return {
    shipUsd,
    scaleUsd,
    cheapestPlan,
    cheapestUsd: cheapestPlan === 'scale' ? scaleUsd : shipUsd,
  };
}

function quoteLiveKitPlan(
  plan: (typeof LIVEKIT_PLANS)[LiveKitPlanId],
  participantMinutes: number,
  recordingMinutes: number,
  bandwidthGb: number
): number {
  const minuteOverage = Math.max(0, participantMinutes - plan.includedParticipantMinutes) * plan.overagePerMinuteUsd;
  const transcodeOverage =
    Math.max(0, recordingMinutes - plan.includedTranscodeMinutes) * plan.overagePerTranscodeMinuteUsd;
  const bandwidthOverage = Math.max(0, bandwidthGb - plan.includedBandwidthGb) * plan.overagePerGbUsd;
  return plan.monthlyFeeUsd + minuteOverage + transcodeOverage + bandwidthOverage;
}

export interface CloudflareQuote {
  requests: number;
  cpuMs: number;
  totalUsd: number;
}

/**
 * Price one month of Cloudflare Workers usage. `participantHours` is total
 * participant-hours (listen + stage, everyone); requests and CPU are
 * derived from it at the fixed per-hour assumptions.
 */
export function quoteCloudflare(participantHours: number, transcribedMinutes: number): CloudflareQuote {
  const requests = participantHours * CLOUDFLARE.requestsPerParticipantHour;
  const cpuMs = requests * CLOUDFLARE.cpuMsPerRequest;
  const requestOverageUsd =
    (Math.max(0, requests - CLOUDFLARE.includedRequests) / 1_000_000) * CLOUDFLARE.overagePerMillionRequestsUsd;
  const cpuOverageUsd =
    (Math.max(0, cpuMs - CLOUDFLARE.includedCpuMs) / 1_000_000) * CLOUDFLARE.overagePerMillionCpuMsUsd;
  const whisperUsd = transcribedMinutes * CLOUDFLARE.whisperPerTranscribedMinuteUsd;
  return {
    requests,
    cpuMs,
    totalUsd: CLOUDFLARE.baseMonthlyUsd + requestOverageUsd + cpuOverageUsd + whisperUsd,
  };
}

/**
 * Monthly revenue from active subscriptions at list price, across all
 * providers. Prices come from the same list-price table the Plans page
 * shows, so the estimate tracks what a new subscriber would pay.
 */
export function quoteRevenue(active: { plus: number; pro: number }): number {
  return active.plus * (PLAN_PRICE_CENTS.plus / 100) + active.pro * (PLAN_PRICE_CENTS.pro / 100);
}

export interface CostEstimate {
  monthStart: string;
  monthEnd: string;
  /** 0..1: how much of the month has elapsed as of `now`. */
  elapsedFraction: number;
  participantMinutes: number;
  listenerHours: number;
  recordingMinutes: number;
  transcribedMinutes: number;
  liveKit: {
    shipUsd: number;
    scaleUsd: number;
    cheapestPlan: LiveKitPlanId;
    cheapestUsd: number;
    projectedUsd: number;
  };
  cloudflare: {
    requests: number;
    cpuMs: number;
    totalUsd: number;
    projectedUsd: number;
  };
  revenueUsd: number;
  activeSubscriptions: { plus: number; pro: number };
}

/**
 * Estimate this month's costs and revenue from the database.
 *
 * Participant minutes come from ShowParticipation rows active at any point
 * in the month (joined before month end, still open or left within it),
 * counting each participant's accumulated listen + stage seconds plus the
 * still-running portion of an open participation. That overstates a
 * participation that began in an earlier month, which is acceptable for an
 * estimate and keeps the query to a single pass.
 *
 * Recording minutes are counted per row: a settled row (any status with an
 * `endedAt`) counts its actual span, except `failed` rows, whose egress
 * produced no usable audio; an unsettled row counts up to `now` only while
 * its space's session is still open, so a stuck `starting` row left behind
 * by a failed teardown does not accrue minutes forever.
 *
 * The month-end projection scales only the *variable* part of each
 * provider's cost (overages, usage); the fixed base fees are not divided
 * by the elapsed fraction, which would inflate the projection early in the
 * month. The reported LiveKit plan is the cheaper one *at the projected
 * month-end total*, not at month-to-date: early in the month every plan
 * looks cheap, and the cheaper-so-far plan need not be the cheaper one at
 * month end.
 */
export async function estimateMonthlyCosts(now: Date = new Date()): Promise<CostEstimate> {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const elapsedMs = now.getTime() - monthStart.getTime();
  const elapsedFraction = Math.min(1, Math.max(0, elapsedMs / (monthEnd.getTime() - monthStart.getTime())));

  const [participations, recordings, subscriptions, openSessions] = await Promise.all([
    prisma.showParticipation.findMany({
      where: {
        AND: [
          { joinedAt: { lt: monthEnd } },
          { OR: [{ leftAt: null }, { leftAt: { gte: monthStart } }] },
        ],
      },
      select: { listenSeconds: true, stageSeconds: true, listenSince: true, stageSince: true },
    }),
    prisma.recording.findMany({
      where: { startedAt: { gte: monthStart, lt: monthEnd } },
      select: { startedAt: true, endedAt: true, transcripts: true, status: true, spaceId: true },
    }),
    // Revenue counts subscriptions that are actually paying: status
    // "active" only. Trialing and past-due rows grant a plan but have not
    // (yet/any more) paid for the current period.
    prisma.subscription.findMany({
      where: {
        status: 'active',
        currentPeriodEnd: { gte: new Date(now.getTime() - SUBSCRIPTION_GRACE_MS) },
      },
      select: { plan: true },
    }),
    prisma.showSession.findMany({
      where: { endedAt: null },
      select: { spaceId: true, startedAt: true },
    }),
  ]);

  let participantSeconds = 0;
  for (const p of participations) {
    participantSeconds += p.listenSeconds + p.stageSeconds;
    // An open participation's stored counters stop where the last
    // stage/room transition was flushed; accrue the running tail.
    if (p.listenSince) participantSeconds += Math.max(0, Math.floor((now.getTime() - p.listenSince.getTime()) / 1000));
    if (p.stageSince) participantSeconds += Math.max(0, Math.floor((now.getTime() - p.stageSince.getTime()) / 1000));
  }
  const participantMinutes = participantSeconds / 60;
  const listenerHours = participantMinutes / 60;
  const bandwidthGb = (listenerHours * BANDWIDTH_MB_PER_LISTENER_HOUR) / 1000;

  // A still-open session per space, so an unsettled recording is only
  // credited while its show is actually on air.
  const openSessionStartBySpace = new Map(openSessions.map((s) => [s.spaceId, s.startedAt.getTime()]));

  let recordingMinutes = 0;
  let transcribedMinutes = 0;
  for (const r of recordings) {
    let minutes = 0;
    if (r.endedAt) {
      // Settled row: count its actual span, unless the egress failed and
      // produced no audio.
      if (r.status !== 'failed') {
        minutes = Math.max(0, (r.endedAt.getTime() - r.startedAt.getTime()) / 60000);
      }
    } else if (r.status === 'starting') {
      // Unsettled: only a recording whose session is still on air is
      // genuinely running; anything else is a stuck row and is left out
      // rather than accrued to `now`.
      const sessionStart = openSessionStartBySpace.get(r.spaceId);
      if (sessionStart !== undefined && r.startedAt.getTime() >= sessionStart) {
        minutes = Math.max(0, (now.getTime() - r.startedAt.getTime()) / 60000);
      }
    }
    recordingMinutes += minutes;
    if (r.transcripts !== null) transcribedMinutes += minutes;
  }

  const active = { plus: 0, pro: 0 };
  for (const s of subscriptions) {
    if (s.plan === 'plus') active.plus += 1;
    else if (s.plan === 'pro') active.pro += 1;
  }

  const liveKit = quoteLiveKit(participantMinutes, recordingMinutes, bandwidthGb);
  const cloudflare = quoteCloudflare(listenerHours, transcribedMinutes);
  // Project only the variable part of each cost to month end; the fixed
  // base fees are what they are for the whole month.
  const projectVariable = (mtdUsd: number, fixedUsd: number) =>
    elapsedFraction > 0 ? fixedUsd + (mtdUsd - fixedUsd) / elapsedFraction : mtdUsd;
  // Pick the plan by its *projected* month-end cost, not its month-to-date
  // cost: early in the month every plan looks cheap, and the plan that will
  // be cheapest at month end can differ from the one that is cheapest so
  // far (e.g. Scale's flat fee beats Ship's overage as usage ramps up).
  const shipProjected = projectVariable(liveKit.shipUsd, LIVEKIT_PLANS.ship.monthlyFeeUsd);
  const scaleProjected = projectVariable(liveKit.scaleUsd, LIVEKIT_PLANS.scale.monthlyFeeUsd);
  const cheapestPlan: LiveKitPlanId = scaleProjected < shipProjected ? 'scale' : 'ship';

  return {
    monthStart: monthStart.toISOString(),
    monthEnd: monthEnd.toISOString(),
    elapsedFraction,
    participantMinutes,
    listenerHours,
    recordingMinutes,
    transcribedMinutes,
    liveKit: {
      shipUsd: liveKit.shipUsd,
      scaleUsd: liveKit.scaleUsd,
      cheapestPlan,
      cheapestUsd: cheapestPlan === 'scale' ? liveKit.scaleUsd : liveKit.shipUsd,
      projectedUsd: Math.min(shipProjected, scaleProjected),
    },
    cloudflare: {
      requests: cloudflare.requests,
      cpuMs: cloudflare.cpuMs,
      totalUsd: cloudflare.totalUsd,
      projectedUsd: projectVariable(cloudflare.totalUsd, CLOUDFLARE.baseMonthlyUsd),
    },
    revenueUsd: quoteRevenue(active),
    activeSubscriptions: active,
  };
}
