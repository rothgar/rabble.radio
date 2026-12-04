// tests/lib/share-buffer.test.ts
//
// src/lib/share-buffer.ts buffers share taps per space in memory and only
// flushes them to D1 in a batch, the same pattern reaction-buffer.ts uses
// (issue #73). Unlike reactions, a share tap carries no identity: every tap
// counts, anonymous or not, with no dedupe.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockSpaceFindUnique,
  mockSpaceUpdate,
  mockSessionFindFirst,
  mockShareCreateMany,
  mockTransaction,
  mockRunInBackground,
  mockWarn,
} = vi.hoisted(() => ({
  mockSpaceFindUnique: vi.fn(),
  mockSpaceUpdate: vi.fn(),
  mockSessionFindFirst: vi.fn(),
  mockShareCreateMany: vi.fn(),
  mockTransaction: vi.fn(),
  mockRunInBackground: vi.fn(),
  mockWarn: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    space: { findUnique: mockSpaceFindUnique, update: mockSpaceUpdate },
    showSession: { findFirst: mockSessionFindFirst },
    showShare: { createMany: mockShareCreateMany },
    $transaction: mockTransaction,
  },
}));

vi.mock('@/lib/background', () => ({
  runInBackground: mockRunInBackground,
}));

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: mockWarn, error: vi.fn() },
}));

import {
  bufferShare,
  flushSpaceShares,
  __resetShareBufferForTests,
} from '@/lib/share-buffer';

const T0 = new Date('2026-11-01T10:00:00Z');

beforeEach(() => {
  vi.clearAllMocks();
  __resetShareBufferForTests();
  mockSpaceFindUnique.mockResolvedValue({ shareCount: 0 });
  mockSessionFindFirst.mockResolvedValue(null);
  mockTransaction.mockImplementation(async (ops: unknown[]) => Promise.all(ops));
  mockSpaceUpdate.mockResolvedValue({ shareCount: 0 });
  mockShareCreateMany.mockResolvedValue({ count: 0 });
});

describe('bufferShare', () => {
  it('warms a space\'s count from D1 once, then counts in memory', async () => {
    mockSpaceFindUnique.mockResolvedValueOnce({ shareCount: 5 });
    const first = await bufferShare({ spaceId: 'sp1', kind: 'bluesky', now: T0 });
    expect(first).toBe(6);

    const second = await bufferShare({
      spaceId: 'sp1',
      kind: 'copy_link',
      now: new Date(T0.getTime() + 1_000),
    });
    expect(second).toBe(7);
    expect(mockSpaceFindUnique).toHaveBeenCalledTimes(1);
  });

  it('keeps separate counts per space', async () => {
    mockSpaceFindUnique.mockResolvedValueOnce({ shareCount: 10 }).mockResolvedValueOnce({ shareCount: 0 });
    const a = await bufferShare({ spaceId: 'sp1', now: T0 });
    const b = await bufferShare({ spaceId: 'sp2', now: T0 });
    expect(a).toBe(11);
    expect(b).toBe(1);
  });

  it('does not require an identity: an anonymous tap counts the same', async () => {
    const count = await bufferShare({ spaceId: 'sp1', now: T0 });
    expect(count).toBe(1);
  });

  it('does not touch D1 for the write itself', async () => {
    await bufferShare({ spaceId: 'sp1', now: T0 });
    expect(mockSpaceUpdate).not.toHaveBeenCalled();
    expect(mockShareCreateMany).not.toHaveBeenCalled();
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it('triggers a background flush once the buffer is overdue', async () => {
    await bufferShare({ spaceId: 'sp1', now: T0 });
    expect(mockRunInBackground).not.toHaveBeenCalled();

    await bufferShare({ spaceId: 'sp1', now: new Date(T0.getTime() + 16_000) });
    expect(mockRunInBackground).toHaveBeenCalledTimes(1);
    expect(mockRunInBackground).toHaveBeenCalledWith(expect.any(Promise), 'share_buffer.flush');
  });

  it('triggers a flush once a single burst grows past the cap, without waiting on time', async () => {
    for (let i = 0; i < 200; i++) {
      await bufferShare({ spaceId: 'sp1', now: T0 });
    }
    expect(mockRunInBackground).toHaveBeenCalledTimes(1);
  });
});

describe('flushSpaceShares', () => {
  it('is a no-op for a space with nothing buffered', async () => {
    await flushSpaceShares('never-seen');
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it('batches every buffered tap into one transaction and resyncs the count', async () => {
    await bufferShare({ spaceId: 'sp1', kind: 'bluesky', now: T0 });
    await bufferShare({ spaceId: 'sp1', kind: 'copy_link', now: T0 });
    mockSpaceUpdate.mockResolvedValueOnce({ shareCount: 42 });

    await flushSpaceShares('sp1');

    expect(mockShareCreateMany).toHaveBeenCalledWith({
      data: [
        { spaceId: 'sp1', sessionId: null, kind: 'bluesky', createdAt: T0 },
        { spaceId: 'sp1', sessionId: null, kind: 'copy_link', createdAt: T0 },
      ],
    });
    expect(mockSpaceUpdate).toHaveBeenCalledWith({
      where: { id: 'sp1' },
      data: { shareCount: { increment: 2 } },
      select: { shareCount: true },
    });

    // The resynced count (42) carries forward, not the stale local base + 2.
    const next = await bufferShare({ spaceId: 'sp1', now: T0 });
    expect(next).toBe(43);
  });

  it('attaches the open session id to the buffered rows when the show is live', async () => {
    mockSessionFindFirst.mockResolvedValue({ id: 'sess1' });
    await bufferShare({ spaceId: 'sp1', now: T0 });

    await flushSpaceShares('sp1');

    expect(mockShareCreateMany).toHaveBeenCalledWith({
      data: [{ spaceId: 'sp1', sessionId: 'sess1', kind: 'share', createdAt: T0 }],
    });
  });

  it('is a no-op when called again with nothing newly buffered', async () => {
    await bufferShare({ spaceId: 'sp1', now: T0 });
    await flushSpaceShares('sp1');
    expect(mockTransaction).toHaveBeenCalledTimes(1);

    await flushSpaceShares('sp1');
    expect(mockTransaction).toHaveBeenCalledTimes(1);
  });

  it('drops the batch instead of retrying when the transaction fails', async () => {
    await bufferShare({ spaceId: 'sp1', now: T0 });
    mockTransaction.mockRejectedValueOnce(new Error('boom'));

    await flushSpaceShares('sp1');
    expect(mockWarn).toHaveBeenCalledWith(
      'share_buffer.flush_failed',
      expect.objectContaining({ spaceId: 'sp1', count: 1 })
    );

    mockTransaction.mockImplementation(async (ops: unknown[]) => Promise.all(ops));
    await flushSpaceShares('sp1');
    expect(mockShareCreateMany).toHaveBeenCalledTimes(1);
  });

  it('waits for an already in-flight flush instead of starting a second one', async () => {
    await bufferShare({ spaceId: 'sp1', now: T0 });
    mockSpaceUpdate.mockResolvedValueOnce({ shareCount: 9 });

    const first = flushSpaceShares('sp1');
    const second = flushSpaceShares('sp1');
    await Promise.all([first, second]);

    expect(mockTransaction).toHaveBeenCalledTimes(1);
    const next = await bufferShare({ spaceId: 'sp1', now: T0 });
    expect(next).toBe(10);
  });
});
