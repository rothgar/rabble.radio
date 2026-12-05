// src/app/api/admin/users/route.ts
//
// GET /api/admin/users -> the user list for the Android/iOS Admin screen
//   (issue #590). ADMIN_DIDS or MODERATOR_DIDS; 404 for everyone else, same
//   as /admin. Separate from GET /api/admin/overview, which stays
//   admin-only (src/lib/admin.ts, the moderator comment) — a moderator
//   never reaches the platform overview counts, only this list. `canAct`
//   is false when the viewer is a moderator and the row is an admin or
//   another moderator (isProtectedTarget); the apps use it to hide the
//   kick/ban/unban buttons, the same as the web AdminUsersTable. The
//   commerce fields (show-limit and plan gifting) never appear here —
//   neither app's Admin screen has ever shown them.
//   Response: { users: AdminUserRow[] }
//
// POST /api/admin/users -> ban, unban, kick a user, gift/clear their show
// limits, or gift/clear their plan. ADMIN_DIDS or MODERATOR_DIDS (issue
// #459); the four commerce actions (set-limits, clear-limits, gift-plan,
// clear-plan) and acting on an admin or a moderator stay ADMIN_DIDS only.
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
  canModerate,
  clearGiftPlan,
  clearShowLimits,
  isAdmin,
  isProtectedTarget,
  kickFromPlatform,
  listUsersForAdmin,
  setGiftPlan,
  setShowLimits,
  unbanUser,
  type AdminUserRow,
} from '@/lib/admin';
import { GIFTABLE_PLANS, type Plan } from '@/lib/plans';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!canModerate(user)) {
    return jsonError(404, 'not_found');
  }
  const admin = isAdmin(user);

  const users = await listUsersForAdmin(100);
  return NextResponse.json(
    {
      users: users.map((row) => ({
        did: row.did,
        handle: row.handle,
        displayName: row.displayName,
        createdAt: row.createdAt.toISOString(),
        bannedAt: row.bannedAt ? row.bannedAt.toISOString() : null,
        banReason: row.banReason,
        canAct: admin || !isProtectedTarget(row.did),
      })),
    },
    { status: 200 }
  );
}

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

// An absent or null expiry means "no expiry". Anything else must be a
// parseable, non-past date string, or the request is a 400: a value that
// doesn't parse is not the same as no expiry at all, and a grant that fails
// open becomes a silent permanent one.
type ExpiryResult = { ok: true; value: Date | null } | { ok: false };
const parseExpiry = (v: unknown): ExpiryResult => {
  if (v === null || v === undefined) return { ok: true, value: null };
  if (typeof v !== 'string') return { ok: false };
  const parsed = new Date(v);
  if (Number.isNaN(parsed.getTime()) || parsed.getTime() < Date.now()) return { ok: false };
  return { ok: true, value: parsed };
};

// Gift/limits are commerce data withheld from a moderator (issue #459) —
// the page already holds them back (src/app/admin/page.tsx), so a
// moderator's ban/unban/kick response must not hand them out either.
function serializeUser(row: AdminUserRow, admin: boolean) {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    maxListeners: admin ? row.maxListeners : null,
    maxShowMinutes: admin ? row.maxShowMinutes : null,
    limitsUntil: admin && row.limitsUntil ? row.limitsUntil.toISOString() : null,
    giftPlan: admin ? row.giftPlan : null,
    giftPlanUntil: admin && row.giftPlanUntil ? row.giftPlanUntil.toISOString() : null,
  };
}

const ACTIONS = ['ban', 'unban', 'kick', 'set-limits', 'clear-limits', 'gift-plan', 'clear-plan'] as const;
type Action = (typeof ACTIONS)[number];
const COMMERCE_ACTIONS: readonly Action[] = ['set-limits', 'clear-limits', 'gift-plan', 'clear-plan'];
const MODERATION_ACTIONS: readonly Action[] = ['ban', 'unban', 'kick'];

export async function POST(request: NextRequest): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!user || !canModerate(user)) {
    return jsonError(403, 'forbidden');
  }
  const admin = isAdmin(user);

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
  // The four commerce actions are admin-only: a moderator gifts no limits
  // and no plan (issue #459's design, point 3).
  if (!admin && COMMERCE_ACTIONS.includes(action)) {
    return jsonError(403, 'forbidden');
  }
  if (action === 'ban' && did === user.did) {
    return jsonError(400, 'validation_error', 'You cannot ban yourself.');
  }
  // A moderator may not ban, unban or kick an admin or another moderator —
  // enforced here, not only by hiding the buttons (issue #459's design,
  // point 3). An admin is unchanged: they may act on anyone.
  if (!admin && MODERATION_ACTIONS.includes(action) && isProtectedTarget(did)) {
    return jsonError(403, 'forbidden', 'You cannot act on an admin or a moderator.');
  }
  const actor = { did: user.did, handle: user.handle };

  try {
    if (action === 'kick') {
      const kicked = await kickFromPlatform(did, actor);
      return NextResponse.json({ ok: true, kicked }, { status: 200 });
    }
    if (action === 'set-limits' || action === 'clear-limits') {
      let limitsUntil: Date | null = null;
      if (action === 'set-limits') {
        const parsed = parseExpiry(body.limitsUntil);
        if (!parsed.ok) {
          return jsonError(400, 'validation_error', 'limitsUntil must be a parseable date that is not in the past, or absent.');
        }
        limitsUntil = parsed.value;
      }
      const row =
        action === 'clear-limits'
          ? await clearShowLimits(did)
          : await setShowLimits(did, {
              maxListeners: num(body.maxListeners),
              maxShowMinutes: num(body.maxShowMinutes),
              limitsUntil,
            });
      logger.info('admin.user_action', { adminDid: user.did, did, action });
      return NextResponse.json({ ok: true, user: serializeUser(row, admin) }, { status: 200 });
    }
    if (action === 'gift-plan' || action === 'clear-plan') {
      let giftPlanUntil: Date | null = null;
      if (action === 'gift-plan') {
        const plan = str(body.plan) as Plan | undefined;
        if (!plan || !GIFTABLE_PLANS.includes(plan)) {
          return jsonError(400, 'validation_error', `plan must be one of: ${GIFTABLE_PLANS.join(', ')}.`);
        }
        const parsed = parseExpiry(body.giftPlanUntil);
        if (!parsed.ok) {
          return jsonError(400, 'validation_error', 'giftPlanUntil must be a parseable date that is not in the past, or absent.');
        }
        giftPlanUntil = parsed.value;
      }
      const row =
        action === 'clear-plan'
          ? await clearGiftPlan(did)
          : await setGiftPlan(did, {
              plan: str(body.plan) as Plan,
              giftPlanUntil,
            });
      logger.info('admin.user_action', { adminDid: user.did, did, action });
      return NextResponse.json({ ok: true, user: serializeUser(row, admin) }, { status: 200 });
    }
    const row =
      action === 'ban' ? await banUser(did, str(body.reason) ?? null, actor) : await unbanUser(did, actor);
    logger.info('admin.user_action', { adminDid: user.did, did, action });
    return NextResponse.json({ ok: true, user: serializeUser(row, admin) }, { status: 200 });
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
