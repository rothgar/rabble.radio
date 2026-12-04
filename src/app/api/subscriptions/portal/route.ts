// src/app/api/subscriptions/portal/route.ts
//
// POST /api/subscriptions/portal -> { url }
// Opens the Stripe Customer Portal (cancel, change plan, card, invoices)
// for the signed-in user's existing Stripe customer (issue #482). 404 for
// someone who has never subscribed — there is nothing to manage yet.

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError, requireUser } from '@/lib/api';
import { prisma } from '@/lib/db';
import { createCustomerPortalSession } from '@/lib/subscriptions';
import { originFromRequest } from '@/lib/spaces';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;

  const row = await prisma.user.findUnique({ where: { did: user.did }, select: { stripeCustomerId: true } });
  if (!row?.stripeCustomerId) {
    return jsonError(404, 'no_subscription', 'You do not have a subscription to manage yet.');
  }

  const origin = originFromRequest(request);
  const { url } = await createCustomerPortalSession(row.stripeCustomerId, `${origin}/plans`);
  return NextResponse.json({ url }, { status: 200 });
}
