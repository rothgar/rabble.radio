// src/lib/host-follows.ts
//
// "Follow this host" — notified whenever any of their shows goes live
// (scheduled or instant-started), unlike ShowReminder which is scoped to
// one scheduled show. A HostFollow row is reused across many live
// sessions, so `notifiedAt` is cleared each time the host goes live
// (resetHostFollowNotifications) instead of firing once ever.

import { prisma } from '@/lib/db';
import { chunk, BIND_CHUNK_SIZE } from '@/lib/bind-limit';
import { getPresentIdentities } from '@/lib/follows';

export interface DueHostFollow {
  spaceId: string;
  title: string;
  host: { did: string; handle: string; displayName: string | null; avatarUrl: string | null };
}

/** Turn a host follow on or off. Returns the resulting state. */
export async function setHostFollow(hostDid: string, did: string, on: boolean): Promise<boolean> {
  if (on) {
    await prisma.hostFollow.upsert({
      where: { hostDid_did: { hostDid, did } },
      // A follow made with the in-app button always notifies (issue #977);
      // the column default is the same, but say it where the decision is.
      create: { hostDid, did, notify: true },
      update: {},
    });
    return true;
  }
  await prisma.hostFollow.deleteMany({ where: { hostDid, did } });
  return false;
}

export async function hasHostFollow(hostDid: string, did: string): Promise<boolean> {
  const row = await prisma.hostFollow.findUnique({ where: { hostDid_did: { hostDid, did } } });
  return Boolean(row);
}

/** Which of these hosts the viewer already follows. */
export async function getFollowedHostDids(did: string | null, hostDids: string[]): Promise<Set<string>> {
  if (!did || hostDids.length === 0) return new Set();
  const rows = await prisma.hostFollow.findMany({
    where: { did, hostDid: { in: hostDids } },
    select: { hostDid: true },
  });
  return new Set(rows.map((r) => r.hostDid));
}

/** Every host this listener follows, manual or imported (the "shows I follow" feed, issue #241). */
export async function getAllFollowedHostDids(did: string): Promise<string[]> {
  const rows = await prisma.hostFollow.findMany({
    where: { did },
    select: { hostDid: true },
  });
  return rows.map((r) => r.hostDid);
}

/**
 * A host is about to go live: clear their followers' notified flag so this
 * new session is due again, even for people notified during a past one.
 */
export async function resetHostFollowNotifications(hostDid: string): Promise<void> {
  await prisma.hostFollow.updateMany({
    where: { hostDid, notifiedAt: { not: null } },
    data: { notifiedAt: null },
  });
}

/**
 * Follows whose followed person is on-air right now — hosting or guesting
 * as a speaker (StageSpeaker, added by acceptStageInvite) — and have not
 * fired for this session yet, excluding any show the viewer is already
 * present in (issue #384: being in the room already tells them it's live).
 * Marks the rest notified so the next poll does not repeat them; a show
 * skipped only for presence stays due, so leaving it still gets notified.
 * Shape matches DueReminder (src/lib/reminders.ts) so clients can treat both
 * the same way.
 */
export async function takeDueHostFollows(did: string, now: Date = new Date()): Promise<DueHostFollow[]> {
  // Reads the live spaces first (bounded by how many shows are on air right
  // now) and intersects with the viewer's follows in memory, instead of
  // spreading the viewer's whole follow list into the live-space lookup's
  // `in:` filter twice (hostId and speakers.identity) — that filter's
  // parameter count used to grow with the viewer's follow count and crossed
  // D1's 98-bind-parameter limit for an active account (issue #325, #326).
  const liveSpaces = await prisma.space.findMany({
    where: { isLive: true },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      title: true,
      hostId: true,
      host: { select: { did: true, handle: true, displayName: true, avatarUrl: true } },
      speakers: { select: { identity: true } },
    },
  });
  if (liveSpaces.length === 0) return [];

  const onAirDids = new Set<string>();
  for (const space of liveSpaces) {
    onAirDids.add(space.hostId);
    for (const speaker of space.speakers) onAirDids.add(speaker.identity);
  }

  // Chunked so the number of people currently on air, platform-wide, can
  // never itself cross the bind limit this fix exists to stay under.
  const followedDids = new Set<string>();
  for (const batch of chunk([...onAirDids], BIND_CHUNK_SIZE)) {
    // notify: true — a follow whose bell is off (issue #977) is not due,
    // and its notifiedAt is left alone so it is due the moment the bell
    // comes back on.
    const rows = await prisma.hostFollow.findMany({
      where: { did, notifiedAt: null, notify: true, hostDid: { in: batch } },
      select: { hostDid: true },
    });
    for (const row of rows) followedDids.add(row.hostDid);
  }
  if (followedDids.size === 0) return [];

  // Who's already in each live room, so a viewer already present in the
  // show that just went live isn't told to come watch it (issue #384).
  const present = await getPresentIdentities(liveSpaces.map((s) => s.id));

  // One due item per followed person on air: if someone is somehow on-air
  // (as host or guest) on two spaces at once, the oldest space wins (see
  // REVIEW.md on this file for the gap that leaves — the other room's
  // HostFollow row is still marked notified).
  const byOnAirDid = new Map<string, (typeof liveSpaces)[number]>();
  const guestDids = new Set<string>();
  for (const space of liveSpaces) {
    if ((present.get(space.id) ?? []).includes(did)) continue;
    const candidateDids = new Set(
      space.speakers.map((s) => s.identity).filter((identity) => followedDids.has(identity))
    );
    if (followedDids.has(space.hostId)) candidateDids.add(space.hostId);
    for (const onAirDid of candidateDids) {
      if (byOnAirDid.has(onAirDid)) continue;
      byOnAirDid.set(onAirDid, space);
      if (onAirDid !== space.hostId) guestDids.add(onAirDid);
    }
  }
  const dueDids = [...byOnAirDid.keys()];
  if (dueDids.length === 0) return [];

  const guestProfiles: { did: string; handle: string; displayName: string | null; avatarUrl: string | null }[] = [];
  for (const batch of chunk([...guestDids], BIND_CHUNK_SIZE)) {
    guestProfiles.push(
      ...(await prisma.user.findMany({
        where: { did: { in: batch } },
        select: { did: true, handle: true, displayName: true, avatarUrl: true },
      }))
    );
  }
  const guestProfileByDid = new Map(guestProfiles.map((u) => [u.did, u]));

  // Marks notified batch by batch rather than in one call, so a batch that
  // fails (a transient D1 error) must not cost the viewer the batches that
  // already committed notifiedAt=now: those rows are never due again, so
  // this response has to return them now or lose them for good. Stopping
  // at the first failure and returning only what was actually marked keeps
  // what's returned and what's committed in sync (the failure itself is
  // already logged by db.ts's query telemetry).
  const notifiedDids: string[] = [];
  for (const batch of chunk(dueDids, BIND_CHUNK_SIZE)) {
    try {
      await prisma.hostFollow.updateMany({
        where: { did, hostDid: { in: batch } },
        data: { notifiedAt: now },
      });
      notifiedDids.push(...batch);
    } catch {
      break;
    }
  }

  return notifiedDids.map((onAirDid) => {
    const space = byOnAirDid.get(onAirDid) as (typeof liveSpaces)[number];
    const profile = onAirDid === space.hostId ? space.host : guestProfileByDid.get(onAirDid);
    return {
      spaceId: space.id,
      title: space.title,
      host: {
        did: onAirDid,
        handle: profile?.handle ?? '',
        displayName: profile?.displayName ?? null,
        avatarUrl: profile?.avatarUrl ?? null,
      },
    };
  });
}
