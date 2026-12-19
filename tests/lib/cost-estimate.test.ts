// tests/lib/cost-estimate.test.ts

import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockParticipationFindMany,
  mockRecordingFindMany,
  mockSubscriptionFindMany,
  mockShowSessionFindMany,
} = vi.hoisted(() => ({
  mockParticipationFindMany: vi.fn(),
  mockRecordingFindMany: vi.fn(),
  mockSubscriptionFindMany: vi.fn(),
  mockShowSessionFindMany: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    showParticipation: { findMany: mockParticipationFindMany },
    recording: { findMany: mockRecordingFindMany },
    subscription: { findMany: mockSubscriptionFindMany },
    showSession: { findMany: mockShowSessionFindMany },
  },
}));
vi.mock('@/lib/plans', () => ({
  PLAN_PRICE_CENTS: { free: 0, plus: 299, pro: 699 },
}));
vi.mock('@/lib/subscriptions', () => ({
  SUBSCRIPTION_GRACE_MS: 3 * 24 * 60 * 60 * 1000,
}));

import {
  quoteLiveKit,
  quoteCloudflare,
  quoteRevenue,
  estimateMonthlyCosts,
  LIVEKIT_PLANS,
  CLOUDFLARE,
  BANDWIDTH_MB_PER_LISTENER_HOUR,
} from '@/lib/cost-estimate';

beforeEach(() => {
  vi.clearAllMocks();
  mockParticipationFindMany.mockResolvedValue([]);
  mockRecordingFindMany.mockResolvedValue([]);
  mockSubscriptionFindMany.mockResolvedValue([]);
  mockShowSessionFindMany.mockResolvedValue([]);
});

describe('quoteLiveKit', () => {
  it('picks Ship at small scale (900 listener-hours)', () => {
    const hours = 900;
    const q = quoteLiveKit(hours * 60, 0, (hours * BANDWIDTH_MB_PER_LISTENER_HOUR) / 1000);
    expect(q.cheapestPlan).toBe('ship');
    expect(q.cheapestUsd).toBeCloseTo(50, 6);
    expect(q.shipUsd).toBeLessThan(q.scaleUsd);
  });

  it('picks Scale at large scale (21,000 listener-hours)', () => {
    const hours = 21_000;
    const q = quoteLiveKit(hours * 60, 0, (hours * BANDWIDTH_MB_PER_LISTENER_HOUR) / 1000);
    expect(q.cheapestPlan).toBe('scale');
    expect(q.cheapestUsd).toBeCloseTo(500, 6);
    expect(q.shipUsd).toBeGreaterThan(q.scaleUsd);
  });

  it('charges no overage while every usage stays inside the included allowances', () => {
    const q = quoteLiveKit(
      LIVEKIT_PLANS.ship.includedParticipantMinutes,
      LIVEKIT_PLANS.ship.includedTranscodeMinutes,
      LIVEKIT_PLANS.ship.includedBandwidthGb
    );
    expect(q.shipUsd).toBeCloseTo(LIVEKIT_PLANS.ship.monthlyFeeUsd, 6);
  });

  it('charges overage per unit just past each allowance', () => {
    const p = LIVEKIT_PLANS.ship;
    const q = quoteLiveKit(
      p.includedParticipantMinutes + 1,
      p.includedTranscodeMinutes + 1,
      p.includedBandwidthGb + 1
    );
    expect(q.shipUsd).toBeCloseTo(p.monthlyFeeUsd + p.overagePerMinuteUsd + p.overagePerTranscodeMinuteUsd + p.overagePerGbUsd, 6);
  });

  it('never charges negative overage when usage is below the allowances', () => {
    const q = quoteLiveKit(0, 0, 0);
    expect(q.shipUsd).toBeCloseTo(LIVEKIT_PLANS.ship.monthlyFeeUsd, 6);
    expect(q.scaleUsd).toBeCloseTo(LIVEKIT_PLANS.scale.monthlyFeeUsd, 6);
  });
});

describe('quoteCloudflare', () => {
  it('is just the base fee with no usage', () => {
    const q = quoteCloudflare(0, 0);
    expect(q.totalUsd).toBeCloseTo(CLOUDFLARE.baseMonthlyUsd, 6);
    expect(q.requests).toBe(0);
    expect(q.cpuMs).toBe(0);
  });

  it('charges request and CPU overage only beyond the included allowances', () => {
    // 100,000 participant-hours: 30M requests (20M over), 450M CPU-ms (420M over).
    const q = quoteCloudflare(100_000, 0);
    expect(q.requests).toBe(30_000_000);
    expect(q.cpuMs).toBe(450_000_000);
    const expected =
      CLOUDFLARE.baseMonthlyUsd +
      ((30_000_000 - CLOUDFLARE.includedRequests) / 1_000_000) * CLOUDFLARE.overagePerMillionRequestsUsd +
      ((450_000_000 - CLOUDFLARE.includedCpuMs) / 1_000_000) * CLOUDFLARE.overagePerMillionCpuMsUsd;
    expect(q.totalUsd).toBeCloseTo(expected, 6);
  });

  it('charges Whisper per transcribed minute', () => {
    const q = quoteCloudflare(0, 1000);
    expect(q.totalUsd).toBeCloseTo(CLOUDFLARE.baseMonthlyUsd + 1000 * CLOUDFLARE.whisperPerTranscribedMinuteUsd, 6);
  });
});

describe('quoteRevenue', () => {
  it('prices active subscriptions at list price', () => {
    expect(quoteRevenue({ plus: 3, pro: 2 })).toBeCloseTo(3 * 2.99 + 2 * 6.99, 6);
  });

  it('is zero with no active subscriptions', () => {
    expect(quoteRevenue({ plus: 0, pro: 0 })).toBe(0);
  });
});

describe('estimateMonthlyCosts', () => {
  const NOW = new Date('2026-12-15T12:00:00Z');

  it('aggregates participant minutes, records and subscriptions for the month', async () => {
    mockParticipationFindMany.mockResolvedValue([
      { listenSeconds: 3600, stageSeconds: 600, listenSince: null, stageSince: null },
      { listenSeconds: 0, stageSeconds: 0, listenSince: new Date('2026-12-15T11:30:00Z'), stageSince: null },
    ]);
    mockRecordingFindMany.mockResolvedValue([
      {
        startedAt: new Date('2026-12-10T10:00:00Z'),
        endedAt: new Date('2026-12-10T11:30:00Z'),
        transcripts: null,
        status: 'available',
        spaceId: 'space-1',
      },
      {
        startedAt: new Date('2026-12-11T10:00:00Z'),
        endedAt: new Date('2026-12-11T10:30:00Z'),
        transcripts: '[{"lang":"en"}]',
        status: 'available',
        spaceId: 'space-1',
      },
    ]);
    mockSubscriptionFindMany.mockResolvedValue([
      { plan: 'plus' },
      { plan: 'pro' },
      { plan: 'pro' },
    ]);

    const est = await estimateMonthlyCosts(NOW);

    // 3600 + 600 stored seconds, plus 1800 accrued since 11:30 for the open
    // participation: 6000s = 100 participant-minutes.
    expect(est.participantMinutes).toBeCloseTo(100, 6);
    expect(est.listenerHours).toBeCloseTo(100 / 60, 6);
    // 90 + 30 recording minutes; 30 of them transcribed.
    expect(est.recordingMinutes).toBeCloseTo(120, 6);
    expect(est.transcribedMinutes).toBeCloseTo(30, 6);
    expect(est.activeSubscriptions).toEqual({ plus: 1, pro: 2 });
    expect(est.revenueUsd).toBeCloseTo(2.99 + 2 * 6.99, 6);
    expect(est.monthStart).toBe('2026-12-01T00:00:00.000Z');
    expect(est.monthEnd).toBe('2027-01-01T00:00:00.000Z');
  });

  it('queries only participations active in the month and this month\'s recordings', async () => {
    await estimateMonthlyCosts(NOW);
    expect(mockParticipationFindMany).toHaveBeenCalledWith({
      where: {
        AND: [
          { joinedAt: { lt: new Date('2027-01-01T00:00:00.000Z') } },
          { OR: [{ leftAt: null }, { leftAt: { gte: new Date('2026-12-01T00:00:00.000Z') } }] },
        ],
      },
      select: { listenSeconds: true, stageSeconds: true, listenSince: true, stageSince: true },
    });
    expect(mockRecordingFindMany).toHaveBeenCalledWith({
      where: { startedAt: { gte: new Date('2026-12-01T00:00:00.000Z'), lt: new Date('2027-01-01T00:00:00.000Z') } },
      select: { startedAt: true, endedAt: true, transcripts: true, status: true, spaceId: true },
    });
  });

  it('counts revenue only from active subscriptions inside the grace window', async () => {
    await estimateMonthlyCosts(NOW);
    expect(mockSubscriptionFindMany).toHaveBeenCalledWith({
      where: {
        status: 'active',
        currentPeriodEnd: { gte: new Date(NOW.getTime() - 3 * 24 * 60 * 60 * 1000) },
      },
      select: { plan: true },
    });
  });

  it('counts only recording minutes that are real: settled rows, or unsettled rows on an open session', async () => {
    const startedAt = new Date('2026-12-15T10:00:00Z');
    mockRecordingFindMany.mockResolvedValue([
      // Settled and healthy: full span counts.
      { startedAt: new Date('2026-12-10T10:00:00Z'), endedAt: new Date('2026-12-10T11:00:00Z'), transcripts: null, status: 'available', spaceId: 's1' },
      // Settled but the egress failed: no audio was produced, counts nothing.
      { startedAt: new Date('2026-12-10T12:00:00Z'), endedAt: new Date('2026-12-10T13:00:00Z'), transcripts: null, status: 'failed', spaceId: 's1' },
      // Stuck "starting" row with no open session: a teardown that never
      // finished; must not accrue to now.
      { startedAt, endedAt: null, transcripts: null, status: 'starting', spaceId: 's2' },
      // Genuinely live: the space's session is still open.
      { startedAt, endedAt: null, transcripts: null, status: 'starting', spaceId: 's3' },
    ]);
    mockShowSessionFindMany.mockResolvedValue([
      { spaceId: 's3', startedAt: new Date('2026-12-15T09:00:00Z') },
    ]);

    const est = await estimateMonthlyCosts(NOW);
    // 60 (settled) + 0 (failed) + 0 (stuck) + 120 (live, 10:00 to 12:00).
    expect(est.recordingMinutes).toBeCloseTo(180, 6);
  });

  it('does not count an unsettled recording that predates its session start', async () => {
    mockRecordingFindMany.mockResolvedValue([
      { startedAt: new Date('2026-12-15T08:00:00Z'), endedAt: null, transcripts: null, status: 'starting', spaceId: 's3' },
    ]);
    mockShowSessionFindMany.mockResolvedValue([
      { spaceId: 's3', startedAt: new Date('2026-12-15T09:00:00Z') },
    ]);

    const est = await estimateMonthlyCosts(NOW);
    expect(est.recordingMinutes).toBe(0);
  });

  it('projects month-end by scaling only the variable part of each cost', async () => {
    // Noon on the 15th of a 31-day month: 14.5/31 of December has elapsed.
    const elapsed = (NOW.getTime() - new Date('2026-12-01T00:00:00Z').getTime()) /
      (new Date('2027-01-01T00:00:00Z').getTime() - new Date('2026-12-01T00:00:00Z').getTime());
    // 300,000 participant-minutes: 150,000 over the Ship allowance at
    // $0.0005/min, so $75 of overage on top of the $50 base.
    mockParticipationFindMany.mockResolvedValue([
      { listenSeconds: 300_000 * 60, stageSeconds: 0, listenSince: null, stageSince: null },
    ]);

    const est = await estimateMonthlyCosts(NOW);
    expect(est.elapsedFraction).toBeCloseTo(elapsed, 6);
    expect(est.liveKit.cheapestUsd).toBeCloseTo(125, 6);
    // The $50 base is not divided by the elapsed fraction — only the $75
    // of overage is scaled to month end.
    expect(est.liveKit.projectedUsd).toBeCloseTo(50 + 75 / elapsed, 6);
    expect(est.cloudflare.projectedUsd).toBeCloseTo(5 + (est.cloudflare.totalUsd - 5) / elapsed, 6);
  });

  it('picks the plan by projected month-end cost, not month-to-date cost', async () => {
    // 600,000 participant-minutes: Ship is cheaper so far ($275 vs $500),
    // but projected to month end Ship ($531) passes Scale's flat $500.
    mockParticipationFindMany.mockResolvedValue([
      { listenSeconds: 600_000 * 60, stageSeconds: 0, listenSince: null, stageSince: null },
    ]);

    const est = await estimateMonthlyCosts(NOW);
    expect(est.liveKit.shipUsd).toBeCloseTo(275, 6);
    expect(est.liveKit.scaleUsd).toBeCloseTo(500, 6);
    expect(est.liveKit.cheapestPlan).toBe('scale');
    expect(est.liveKit.cheapestUsd).toBeCloseTo(500, 6);
    expect(est.liveKit.projectedUsd).toBeCloseTo(500, 6);
  });
});
