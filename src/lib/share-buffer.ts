// src/lib/share-buffer.ts
//
// Buffers share taps per space in memory and flushes them to D1 in one
// batched write instead of a round trip per tap, the same pattern as
// reaction-buffer.ts (issue #73's lesson: a burst of concurrent taps queued
// one D1 round trip per tap behind the single connection and hung a live
// show). Unlike reactions, a share tap carries no identity — the owner's
// decision on issue #458 is every tap counts, anonymous or not, with no
// dedupe.
//
// Buffered state is per-isolate and lost if the isolate is evicted before a
// flush runs. That's accepted, same as reactions: a share tap doesn't need
// immediate consistency.

import { prisma } from '@/lib/db';
import { runInBackground } from '@/lib/background';
import { logger } from '@/lib/logger';
import type { Prisma } from '@prisma/client';

interface PendingShare {
  kind: string;
  createdAt: Date;
}

interface SpaceShareBuffer {
  taps: PendingShare[];
  /** Space.shareCount as of the last read or flush. */
  baseCount: number;
  lastFlushAt: number;
  /** The in-flight flush, if one is already running for this space. */
  flushing: Promise<void> | null;
}

const buffers = new Map<string, SpaceShareBuffer>();
const initializing = new Map<string, Promise<SpaceShareBuffer>>();

/** A buffer flushes once it's held a tap this long... */
const FLUSH_INTERVAL_MS = 15_000;
/** ...or once it's grown this large, whichever comes first. */
const FLUSH_MAX_TAPS = 200;

async function getBuffer(spaceId: string, now: number): Promise<SpaceShareBuffer> {
  const existing = buffers.get(spaceId);
  if (existing) return existing;
  const pending = initializing.get(spaceId);
  if (pending) return pending;

  const init = (async (): Promise<SpaceShareBuffer> => {
    const space = await prisma.space
      .findUnique({ where: { id: spaceId }, select: { shareCount: true } })
      .catch(() => null);
    const buffer: SpaceShareBuffer = {
      taps: [],
      baseCount: space?.shareCount ?? 0,
      lastFlushAt: now,
      flushing: null,
    };
    buffers.set(spaceId, buffer);
    initializing.delete(spaceId);
    return buffer;
  })();
  initializing.set(spaceId, init);
  return init;
}

async function findOpenSessionId(spaceId: string): Promise<string | null> {
  const session = await prisma.showSession.findFirst({
    where: { spaceId, endedAt: null },
    orderBy: { startedAt: 'desc' },
    select: { id: true },
  });
  return session?.id ?? null;
}

export interface BufferShareInput {
  spaceId: string;
  kind?: string;
  now?: Date;
}

/**
 * Record a share tap in memory and return the space's share count as of this
 * tap. Triggers a background flush once the buffer is overdue.
 */
export async function bufferShare(input: BufferShareInput): Promise<number> {
  const now = input.now ?? new Date();
  const buffer = await getBuffer(input.spaceId, now.getTime());
  buffer.taps.push({ kind: input.kind ?? 'share', createdAt: now });
  const count = buffer.baseCount + buffer.taps.length;

  if (buffer.taps.length >= FLUSH_MAX_TAPS || now.getTime() - buffer.lastFlushAt >= FLUSH_INTERVAL_MS) {
    runInBackground(flushSpaceShares(input.spaceId), 'share_buffer.flush');
  }
  return count;
}

/**
 * Write a space's buffered taps to D1: a batch insert of the ShowShare rows
 * plus one increment on the Space, sent together through `$transaction`. A
 * no-op when nothing is buffered. Safe to call while another flush for the
 * same space is already in flight — this call waits for it rather than
 * starting a second one.
 */
export async function flushSpaceShares(spaceId: string): Promise<void> {
  const buffer = buffers.get(spaceId);
  if (!buffer) return;
  if (buffer.flushing) {
    await buffer.flushing;
    return;
  }
  if (buffer.taps.length === 0) {
    buffer.lastFlushAt = Date.now();
    return;
  }

  const taps = buffer.taps;
  buffer.taps = [];
  buffer.lastFlushAt = Date.now();

  buffer.flushing = (async () => {
    try {
      const sessionId = await findOpenSessionId(spaceId);
      const ops: Prisma.PrismaPromise<unknown>[] = [
        prisma.showShare.createMany({
          data: taps.map((t) => ({
            spaceId,
            sessionId,
            kind: t.kind,
            createdAt: t.createdAt,
          })),
        }),
        prisma.space.update({
          where: { id: spaceId },
          data: { shareCount: { increment: taps.length } },
          select: { shareCount: true },
        }),
      ];
      const [, updatedSpace] = (await prisma.$transaction(ops)) as [unknown, { shareCount: number }];
      buffer.baseCount = updatedSpace.shareCount;
    } catch (err) {
      // D1 has no real transactions (prisma/schema.prisma): a failure here
      // may mean the createMany already landed, so retrying would risk
      // duplicating rows and double-counting. Dropped instead, matching
      // reaction-buffer.ts's tolerance for an occasional lost tap.
      logger.warn('share_buffer.flush_failed', { spaceId, count: taps.length, err });
    } finally {
      buffer.flushing = null;
    }
  })();
  await buffer.flushing;
}

// Test-only: reset the module-level buffers between runs. Not exported via
// the public API surface.
export function __resetShareBufferForTests(): void {
  buffers.clear();
  initializing.clear();
}
