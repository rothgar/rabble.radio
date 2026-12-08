// src/lib/bind-limit.ts
//
// Headroom under D1's 98-bind-parameter limit (@prisma/adapter-d1's
// `maxBindValues`) for whatever other params share a statement (did,
// notifiedAt, spaceId, …) alongside a chunked `in:` list — see
// host-follows.ts, show-follows.ts, issue #325, #326, and push.ts's
// notified-marking updateManys, issue #334.
//
// Issue #712 checked whether this is all still load-bearing against a real
// Prisma 6.19.3 + @prisma/adapter-d1 client (engineType = "client"): the
// query compiler now auto-chunks `createMany` and `findMany({ in: })` under
// the bind limit on its own, but NOT `updateMany({ in: })`, which still
// throws P2029 past 98 binds. So every `chunk()` call stays:
// - `updateMany` sites (show-follows.ts and host-follows.ts, issue #325/
//   #326; push.ts's notified-marking updateManys, issue #334) are still
//   load-bearing — removing any of them reintroduces its own issue's P2029.
// - Plain fan-out `createMany`/`findMany in:` sites, where chunk order
//   never matters (users.ts, plans.ts, audience.ts, and host-follows.ts's
//   own findMany calls) are now belt-and-suspenders: the compiler already
//   auto-chunks these, but `chunk()` is kept as cheap insurance against a
//   Prisma/adapter downgrade (or an engineType change) silently losing
//   that auto-chunking.
// - recording.ts's chunked findMany is different: its chunking is
//   load-bearing independent of the bind limit, because each chunk takes
//   its own top N before a merge-resort-recap step (see REVIEW.md on that
//   file) — removing the manual batching would change the result, not
//   just the risk of a P2029, so it stays regardless of what the compiler
//   auto-chunks.
export const BIND_CHUNK_SIZE = 90;

/** Splits a list into groups of at most `size`, in order. */
export function chunk<T>(items: T[], size: number = BIND_CHUNK_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
