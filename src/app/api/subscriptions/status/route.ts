// src/app/api/subscriptions/status/route.ts
//
// GET /api/subscriptions/status
//
// The Plus/Pro iOS Plans screen's only source for plan limits and the
// viewer's current plan (issue #483) — mobile has no server-rendered page
// of its own the way /plans is on the web, so the limits table
// (src/lib/plans.ts#PLAN_LIMITS) has to live in an API response instead of
// a server component's props. Works signed out too (`current: null`), like
// the web page does.

import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/session';
import { PLAN_LIMITS, PLAN_DISPLAY_NAMES, PLAN_PRICE_CENTS, planFor, activeSubscriptionFor, type Plan } from '@/lib/plans';
import { appStoreProductIdForPlan, appStoreProductsConfigured } from '@/lib/app-store';
import type { PlanInfo, SubscriptionStatusResponse } from '@/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function planInfo(plan: Plan): PlanInfo {
  const limits = PLAN_LIMITS[plan];
  return {
    displayName: PLAN_DISPLAY_NAMES[plan],
    priceCents: PLAN_PRICE_CENTS[plan],
    maxListeners: limits.maxListeners,
    maxStageSize: limits.maxStageSize,
    maxShowMinutes: limits.maxShowMinutes,
    maxShowsPerWeek: limits.maxShowsPerWeek,
    maxListenSecondsPerWeek: limits.maxListenSecondsPerWeek,
    canRecord: limits.canRecord,
    hasPodcastFeed: limits.hasPodcastFeed,
    appStoreProductId: plan === 'free' ? null : appStoreProductIdForPlan(plan),
  };
}

export async function GET(): Promise<NextResponse<SubscriptionStatusResponse>> {
  const user = await getCurrentUser();

  let current: SubscriptionStatusResponse['current'] = null;
  if (user) {
    const [resolved, active] = await Promise.all([planFor(user.did), activeSubscriptionFor(user.did)]);
    current = {
      plan: resolved.plan,
      source: resolved.source,
      provider: resolved.source === 'subscription' ? (active?.provider ?? null) : null,
    };
  }

  const body: SubscriptionStatusResponse = {
    plans: {
      free: planInfo('free'),
      plus: planInfo('plus'),
      pro: planInfo('pro'),
    },
    current,
    appStoreEnabled: appStoreProductsConfigured(),
  };
  return NextResponse.json(body, { status: 200 });
}
