// src/app/api/admin/users/route.ts
//
// POST /api/admin/users -> ban, unban, kick a user, or gift/clear their show
// limits. ADMIN_DIDS only.
//   Body: { did, action: 'ban' | 'unban' | 'kick' | 'set-limits' | 'clear-limits',
//           reason?, maxListeners?, maxShowMinutes?, limitsUntil? }
//   Response: { ok: true, user?: AdminUserRow, kicked?: number } or an error
//   envelope.

import { NextResponse, type NextRequest } from 'next/server';
import { getCurrentUser } from '@/lib/session';
import { jsonError, readJson } from '@/lib/api';
import {
  AdminActionError,
  banUser,
  clearShowLimits,
  isAdmin,
  kickFromPlatform,
  setShowLimits,
  unbanUser,
  type AdminUserRow,
} from '@/lib/admin';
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
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | null | undefined =>
  v === null || v === undefined ? (v as null | undefined) : typeof v === 'number' ? v : undefined;

function serializeUser(row: AdminUserRow) {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    limitsUntil: row.limitsUntil ? row.limitsUntil.toISOString() : null,
  };
}

const ACTIONS = ['ban', 'unban', 'kick', 'set-limits', 'clear-limits'] as const;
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
      "did is required and action must be 'ban', 'unban', 'kick', 'set-limits' or 'clear-limits'."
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
