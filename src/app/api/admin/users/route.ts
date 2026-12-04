// src/app/api/admin/users/route.ts
//
// POST /api/admin/users -> ban, unban, kick a user, gift/clear their show
// limits, or gift/clear their plan. ADMIN_DIDS only.
//   Body: { did, action: 'ban' | 'unban' | 'kick' | 'set-limits' | 'clear-limits'
//                       | 'gift-plan' | 'clear-plan',
//           reason?, maxListeners?, maxShowMinutes?, limitsUntil?,
//           plan?, giftPlanUntil? }
//   Response: { ok: true, user?: AdminUserRow, kicked?: number } or an error
//   envelope.

import { NextResponse, type NextRequest } from 'next/server';
import { getCurrentUser } from '@/lib/session';
import { jsonError, readJson } from '@/lib/api';
import {
  AdminActionError,
  banUser,
  clearGiftPlan,
  clearShowLimits,
  isAdmin,
  kickFromPlatform,
  setGiftPlan,
  setShowLimits,
  unbanUser,
  type AdminUserRow,
} from '@/lib/admin';
import { GIFTABLE_PLANS, type Plan } from '@/lib/plans';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface AdminUsersBody {
  did?: unknown;
  action?: unknown;
  reason?: unknown;
  maxListeners?: unknown;
  maxShowMinutes?: unknown;
  limitsUntil?: unknown;
  plan?: unknown;
  giftPlanUntil?: unknown;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | null | undefined =>
  v === null || v === undefined ? (v as null | undefined) : typeof v === 'number' ? v : undefined;
const date = (v: unknown): Date | null => {
  if (v === null || v === undefined) return null;
  const parsed = typeof v === 'string' ? new Date(v) : undefined;
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed : null;
};

function serializeUser(row: AdminUserRow) {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    limitsUntil: row.limitsUntil ? row.limitsUntil.toISOString() : null,
    giftPlanUntil: row.giftPlanUntil ? row.giftPlanUntil.toISOString() : null,
  };
}

const ACTIONS = ['ban', 'unban', 'kick', 'set-limits', 'clear-limits', 'gift-plan', 'clear-plan'] as const;
type Action = (typeof ACTIONS)[number];

export async function POST(request: NextRequest): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!isAdmin(user)) {
    return jsonError(403, 'forbidden');
  }

  const body = await readJson<AdminUsersBody>(request);
  if (body instanceof NextResponse) return body;

  const did = str(body.did);
  const action = str(body.action) as Action | undefined;
  if (!did || !action || !ACTIONS.includes(action)) {
    return jsonError(
      400,
      'validation_error',
      "did is required and action must be 'ban', 'unban', 'kick', 'set-limits', 'clear-limits', 'gift-plan' or 'clear-plan'."
    );
  }
  if (action === 'ban' && did === user?.did) {
    return jsonError(400, 'validation_error', 'You cannot ban yourself.');
  }

  try {
    if (action === 'kick') {
      const kicked = await kickFromPlatform(did);
      return NextResponse.json({ ok: true, kicked }, { status: 200 });
    }
    if (action === 'set-limits' || action === 'clear-limits') {
      const row =
        action === 'clear-limits'
          ? await clearShowLimits(did)
          : await setShowLimits(did, {
              maxListeners: num(body.maxListeners),
              maxShowMinutes: num(body.maxShowMinutes),
              limitsUntil: (() => {
                const raw = body.limitsUntil;
                if (raw === null || raw === undefined) return null;
                const parsed = typeof raw === 'string' ? new Date(raw) : undefined;
                return parsed && !Number.isNaN(parsed.getTime()) ? parsed : null;
              })(),
            });
      logger.info('admin.user_action', { adminDid: user?.did, did, action });
      return NextResponse.json({ ok: true, user: serializeUser(row) }, { status: 200 });
    }
    if (action === 'gift-plan' || action === 'clear-plan') {
      if (action === 'gift-plan') {
        const plan = str(body.plan) as Plan | undefined;
        if (!plan || !GIFTABLE_PLANS.includes(plan)) {
          return jsonError(400, 'validation_error', `plan must be one of: ${GIFTABLE_PLANS.join(', ')}.`);
        }
      }
      const row =
        action === 'clear-plan'
          ? await clearGiftPlan(did)
          : await setGiftPlan(did, {
              plan: str(body.plan) as Plan,
              giftPlanUntil: date(body.giftPlanUntil),
            });
      logger.info('admin.user_action', { adminDid: user?.did, did, action });
      return NextResponse.json({ ok: true, user: serializeUser(row) }, { status: 200 });
    }
    const row = action === 'ban' ? await banUser(did, str(body.reason) ?? null) : await unbanUser(did);
    logger.info('admin.user_action', { adminDid: user?.did, did, action });
    return NextResponse.json({ ok: true, user: serializeUser(row) }, { status: 200 });
  } catch (err) {
    if (err instanceof AdminActionError && err.message === 'user_not_found') {
      return jsonError(404, 'not_found');
    }
    if (err instanceof AdminActionError) {
      return jsonError(400, 'validation_error', err.message);
    }
    logger.error('admin.user_action_failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    return jsonError(500, 'action_failed', 'Could not complete that action.');
  }
}
