// src/lib/bind-limit.ts
//
// Headroom under D1's 98-bind-parameter limit (@prisma/adapter-d1's
// `maxBindValues`) for whatever other params share a statement (did,
// notifiedAt, spaceId, …) alongside a chunked `in:` list — see
// host-follows.ts, show-follows.ts, issue #325, #326, and push.ts's
// notified-marking updateManys, issue #334.
export const BIND_CHUNK_SIZE = 90;

/** Splits a list into groups of at most `size`, in order. */
export function chunk<T>(items: T[], size: number = BIND_CHUNK_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
