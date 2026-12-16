// src/app/api/push/fanout/route.ts
//
// POST /api/push/fanout  { kind, spaceId, eventTime, hostDid, hostHandle,
//                          hostDisplayName, [fanout, afterDid] }
//
// Internal target of the push-notification queue (issue #972). The queue
// consumer (custom-worker.ts) forwards each queued message here; the route is
// guarded by the same in-process cron token as the other internal routes, so
// outside callers get 403.
//
// Two message shapes arrive here:
//   - a show-event trigger (no `fanout`): fan out the first page of every
//     fan-out the event triggers (reminders, host/show followers, ...);
//   - a fan-out page (`fanout` + `afterDid`): process one page of recipients
//     and enqueue the next page if the fan-out is not exhausted.
//
// Paging the work across queue messages is what keeps a single Worker
// invocation's D1 usage bounded no matter how many followers a host has.

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError } from '@/lib/api';
import { isCronRequest } from '@/lib/cron';
import { logger } from '@/lib/logger';
import {
  enqueueFanoutMessage,
  planFanouts,
  processFanoutPage,
  type PushEventMessage,
  type PushFanoutMessage,
} from '@/lib/push-queue';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const FANOUT_KINDS = new Set(['reminders', 'host_follows', 'show_follows', 'scheduled_host_follows']);

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isCronRequest(request)) {
    return jsonError(403, 'forbidden');
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, 'bad_request');
  }
  const msg = body as Partial<PushFanoutMessage> | null;
  if (
    !msg ||
    (msg.kind !== 'on_air' && msg.kind !== 'scheduled') ||
    typeof msg.spaceId !== 'string' ||
    typeof msg.eventTime !== 'number' ||
    typeof msg.hostDid !== 'string' ||
    typeof msg.hostHandle !== 'string'
  ) {
    return jsonError(400, 'bad_request');
  }

  const base: PushEventMessage = {
    kind: msg.kind,
    spaceId: msg.spaceId,
    eventTime: msg.eventTime,
    hostDid: msg.hostDid,
    hostHandle: msg.hostHandle,
    hostDisplayName: typeof msg.hostDisplayName === 'string' ? msg.hostDisplayName : null,
  };

  try {
    if (typeof msg.fanout === 'string') {
      if (!FANOUT_KINDS.has(msg.fanout)) return jsonError(400, 'bad_request');
      const pageMsg: PushFanoutMessage = {
        ...base,
        fanout: msg.fanout as PushFanoutMessage['fanout'],
        afterDid: typeof msg.afterDid === 'string' ? msg.afterDid : null,
      };
      const result = await processFanoutPage(pageMsg);
      if (result.hasMore) {
        enqueueFanoutMessage({ ...pageMsg, afterDid: result.lastDid });
      }
      return NextResponse.json({ ok: true });
    }

    // A fresh show event: enqueue the first page of every fan-out it triggers.
    const fanouts = await planFanouts(base);
    for (const fanout of fanouts) {
      enqueueFanoutMessage({ ...base, fanout, afterDid: null });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    // name/code only, never .message: a Prisma error's message embeds the
    // full call arguments, i.e. this page's follower DIDs.
    logger.error('push.fanout_route_failed', {
      spaceId: msg.spaceId,
      errorName: err instanceof Error ? err.name : typeof err,
      errorCode: (err as { code?: unknown })?.code,
    });
    return jsonError(500, 'fanout_failed');
  }
}
