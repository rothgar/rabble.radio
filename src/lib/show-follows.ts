// src/lib/show-follows.ts
//
// "Follow this show" — notified whenever this exact named show (Space)
// goes live as its host, not any other show the same host appears on.
// Space.hostId never changes after creation, so scoping by spaceId alone
// keeps a guest appearance on someone else's show from firing this.
// A ShowFollow row is reused across many live sessions, so `notifiedAt` is
// cleared each time the show goes live (resetShowFollowNotifications)
// instead of firing once ever, mirroring host-follows.ts.

import { prisma } from '@/lib/db';
import { chunk } from '@/lib/bind-limit';
import { getPresentIdentities } from '@/lib/follows';

export interface DueShowFollow {
  spaceId: string;
  title: string;
  host: { did: string; handle: string; displayName: string | null; avatarUrl: string | null };
}

/** Turn a show follow on or off. Returns the resulting state. */
export async function setShowFollow(spaceId: string, did: string, on: boolean): Promise<boolean> {
  if (on) {
    await prisma.showFollow.upsert({
      where: { spaceId_did: { spaceId, did } },
      create: { spaceId, did },
      update: {},
    });
    return true;
  }
  await prisma.showFollow.deleteMany({ where: { spaceId, did } });
  return false;
}

export async function hasShowFollow(spaceId: string, did: string): Promise<boolean> {
  const row = await prisma.showFollow.findUnique({ where: { spaceId_did: { spaceId, did } } });
  return Boolean(row);
}

/** Which of these shows the viewer already follows. */
export async function getFollowedSpaceIds(did: string | null, spaceIds: string[]): Promise<Set<string>> {
  if (!did || spaceIds.length === 0) return new Set();
  const rows = await prisma.showFollow.findMany({
    where: { did, spaceId: { in: spaceIds } },
    select: { spaceId: true },
  });
  return new Set(rows.map((r) => r.spaceId));
}

/**
 * A show is about to go live: clear its followers' notified flag so this
 * new session is due again, even for people notified during a past one.
 */
export async function resetShowFollowNotifications(spaceId: string): Promise<void> {
  await prisma.showFollow.updateMany({
    where: { spaceId, notifiedAt: { not: null } },
    data: { notifiedAt: null },
  });
}

/**
 * Follows whose show is live right now and have not fired for this session
 * yet, excluding any show the viewer is already present in (issue #384:
 * being in the room already tells them it's live). Marks the rest notified
 * so the next poll does not repeat them; a show skipped only for presence
 * stays due, so leaving it still gets notified. Shape matches DueReminder
 * (src/lib/reminders.ts) so clients can treat all three kinds the same way.
 */
export async function takeDueShowFollows(did: string, now: Date = new Date()): Promise<DueShowFollow[]> {
  // Filters on the follow row's own relation to its Space instead of
  // collecting followed ids first and spreading them into a second query's
  // `in:` filter — that second filter's parameter count used to grow with
  // the viewer's follow count and crossed D1's 98-bind-parameter limit for
  // an active account (issue #325, #326).
  const allFollows = await prisma.showFollow.findMany({
    where: { did, notifiedAt: null, space: { isLive: true } },
    select: {
      spaceId: true,
      space: { select: { title: true, host: { select: { did: true, handle: true, displayName: true, avatarUrl: true } } } },
    },
  });
  if (allFollows.length === 0) return [];

  const present = await getPresentIdentities(allFollows.map((f) => f.spaceId));
  const follows = allFollows.filter((f) => !(present.get(f.spaceId) ?? []).includes(did));
  if (follows.length === 0) return [];

  // Marks notified batch by batch (bounded by how many of the viewer's
  // followed shows are live right now, which is not necessarily small) and
  // stops at the first failing batch: a later batch failing must not cost
  // the viewer the batches that already committed notifiedAt=now, since
  // those rows are never due again (issue #325, #326 review). The failure
  // itself is already logged by db.ts's query telemetry.
  const notified: typeof follows = [];
  for (const batch of chunk(follows)) {
    try {
      await prisma.showFollow.updateMany({
        where: { did, spaceId: { in: batch.map((f) => f.spaceId) } },
        data: { notifiedAt: now },
      });
      notified.push(...batch);
    } catch {
      break;
    }
  }

  return notified.map((f) => ({
    spaceId: f.spaceId,
    title: f.space.title,
    host: {
      did: f.space.host.did,
      handle: f.space.host.handle,
      displayName: f.space.host.displayName ?? null,
      avatarUrl: f.space.host.avatarUrl ?? null,
    },
  }));
}
