// src/lib/space-extras.ts
//
// Attach the per-viewer and per-recording fields to PublicSpace rows:
//   - `replay`: the newest playable recording for off-air shows, so the
//     clients can offer "Replay" instead of a join button.
//   - `reminded`: whether the viewer set "Notify me" on the show.
//   - `hostSubscribed`: whether the viewer follows the host (any show).
//   - `showFollowed`: whether the viewer follows this exact named show.
//   - `onStageHosts`: the host plus up to 3 current on-stage speakers, for
//     live shows; just the host otherwise.
//   - `hostsCount`/`audienceCount`: cumulative for the life of the show,
//     live or not (issue #458); see getCumulativeCounts.
// Kept out of `toPublicSpace` so that stays a pure mapper.

import type { PlanBadge, PublicHost, PublicReplay, PublicSpace } from '@/types';
import {
  getAvailableRecordingsForSpaces,
  getLatestAvailableRecordings,
  recordingDurationSeconds,
  type RecordingRow,
} from '@/lib/recording';
import { getRemindedSpaceIds } from '@/lib/reminders';
import { getFollowedHostDids } from '@/lib/host-follows';
import { getFollowedSpaceIds } from '@/lib/show-follows';
import { getFollowedDids, getPresentIdentities } from '@/lib/follows';
import { getCumulativeCounts, getTunedInCounts } from '@/lib/metrics';
import { getUsersByDid } from '@/lib/users';
import { listActiveSpeakersForSpaces } from '@/lib/stage';
import { planBadgesFor } from '@/lib/plans';

export function toPublicReplay(row: RecordingRow): PublicReplay {
  return {
    recordingId: row.id,
    audioUrl: `/api/recordings/${encodeURIComponent(row.id)}/audio`,
    contentType: row.contentType,
    startedAt: row.startedAt.toISOString(),
    endedAt: row.endedAt ? row.endedAt.toISOString() : null,
    durationSeconds: recordingDurationSeconds(row),
    sizeBytes: row.sizeBytes,
  };
}

/** Every did carrying an avatar on these spaces: hosts, on-stage speakers,
 *  and the followed people the viewer sees in each room. */
function ringedDids(spaces: PublicSpace[]): string[] {
  const dids: string[] = [];
  for (const s of spaces) {
    dids.push(s.host.did);
    for (const h of s.onStageHosts ?? []) dids.push(h.did);
    for (const h of s.followedInRoom ?? []) dids.push(h.did);
  }
  return dids;
}

/**
 * Fill `planBadge` on every `PublicHost` these spaces carry (issue #585):
 * two queries whatever the list length. `decoratePublicSpaces` calls it, and
 * so does every response that returns a space without decorating it (the
 * create, patch and go-live routes), so a person's ring doesn't come and go
 * between one screen and the next.
 *
 * A decoration like the rest of this file: if the lookup fails the listing
 * still renders, just without rings.
 */
export async function attachPlanBadges(spaces: PublicSpace[]): Promise<PublicSpace[]> {
  if (spaces.length === 0) return spaces;
  const badges = await Promise.resolve()
    .then(() => planBadgesFor(ringedDids(spaces)))
    .catch(() => new Map<string, PlanBadge>());
  if (badges.size === 0) return spaces;
  const ring = <T extends PublicHost>(h: T): T => ({ ...h, planBadge: badges.get(h.did) ?? null });
  return spaces.map((s) => ({
    ...s,
    host: ring(s.host),
    onStageHosts: s.onStageHosts?.map(ring),
    ...(s.followedInRoom ? { followedInRoom: s.followedInRoom.map(ring) } : {}),
  }));
}

/** {@link attachPlanBadges} for the single-space responses (create, patch,
 *  go live/off air) that don't go through `decoratePublicSpaces`. */
export async function withPlanBadges(space: PublicSpace): Promise<PublicSpace> {
  return (await attachPlanBadges([space]))[0];
}

export interface DecorateOptions {
  /**
   * Also attach each show's full recording list (issue #965). Only the show
   * view asks for it: list endpoints would otherwise ship every show's whole
   * episode history down with them.
   */
  withRecordings?: boolean;
}

export async function decoratePublicSpaces(
  spaces: PublicSpace[],
  viewerDid: string | null,
  { withRecordings = false }: DecorateOptions = {}
): Promise<PublicSpace[]> {
  if (spaces.length === 0) return spaces;
  const ids = spaces.map((s) => s.id);
  const offAirIds = spaces.filter((s) => !s.isLive).map((s) => s.id);
  const liveIds = spaces.filter((s) => s.isLive).map((s) => s.id);
  // Every lookup is a decoration: if one fails the listing still renders.
  const [replays, recordings, reminded, subscribed, showFollowed, followed, present, tunedIn, speakers, cumulative] = await Promise.all([
    Promise.resolve()
      .then(() => getLatestAvailableRecordings(offAirIds))
      .catch(() => new Map<string, RecordingRow>()),
    Promise.resolve()
      .then(() => (withRecordings ? getAvailableRecordingsForSpaces(ids) : new Map<string, RecordingRow[]>()))
      .catch(() => new Map<string, RecordingRow[]>()),
    Promise.resolve()
      .then(() => getRemindedSpaceIds(viewerDid, ids))
      .catch(() => new Set<string>()),
    Promise.resolve()
      .then(() => getFollowedHostDids(viewerDid, spaces.map((s) => s.host.did)))
      .catch(() => new Set<string>()),
    Promise.resolve()
      .then(() => getFollowedSpaceIds(viewerDid, ids))
      .catch(() => new Set<string>()),
    Promise.resolve()
      .then(() => (viewerDid ? getFollowedDids(viewerDid) : new Set<string>()))
      .catch(() => new Set<string>()),
    Promise.resolve()
      .then(() => (viewerDid && liveIds.length > 0 ? getPresentIdentities(liveIds) : new Map<string, string[]>()))
      .catch(() => new Map<string, string[]>()),
    Promise.resolve()
      .then(() => (liveIds.length > 0 ? getTunedInCounts(liveIds) : new Map<string, number>()))
      .catch(() => new Map<string, number>()),
    Promise.resolve()
      .then(() => (liveIds.length > 0 ? listActiveSpeakersForSpaces(liveIds) : new Map<string, string[]>()))
      .catch(() => new Map<string, string[]>()),
    Promise.resolve()
      .then(() => getCumulativeCounts(spaces.map((s) => ({ id: s.id, hostDid: s.host.did }))))
      .catch(() => new Map<string, { hostsCount: number; audienceCount: number }>()),
  ]);

  // Profiles for followed people in rooms and on-stage speakers, one lookup
  // for all shows.
  const followedPresent = new Map<string, string[]>();
  const needProfiles = new Set<string>();
  for (const [spaceId, identities] of present) {
    const hits = identities.filter((d) => followed.has(d) && d !== viewerDid);
    if (hits.length > 0) {
      followedPresent.set(spaceId, hits);
      hits.forEach((d) => needProfiles.add(d));
    }
  }
  for (const s of spaces) {
    for (const d of speakers.get(s.id) ?? []) {
      if (d !== s.host.did) needProfiles.add(d);
    }
  }
  const profiles = new Map<string, PublicHost>();
  if (needProfiles.size > 0) {
    const rows = await Promise.resolve()
      .then(() => getUsersByDid([...needProfiles]))
      .catch(() => []);
    for (const u of rows) {
      // These are on-stage speakers and followed people in the room, not
      // "the host" (Space.hostId) — their own supporter status, if any, is
      // shown on their own card/profile, not borrowed here.
      profiles.set(u.did, {
        did: u.did,
        handle: u.handle,
        displayName: u.displayName ?? null,
        avatarUrl: u.avatarUrl ?? null,
        // Filled for everyone by attachPlanBadges below: unlike
        // `isSupporter`, the ring is this person's own and must be the
        // same here as on their own card (issue #585).
        planBadge: null,
        isSupporter: false,
      });
    }
  }

  const decorated = spaces.map((s) => {
    const rec = replays.get(s.id);
    const inRoom = (followedPresent.get(s.id) ?? [])
      .map((d) => profiles.get(d))
      .filter((p): p is PublicHost => Boolean(p));
    const extraHosts = [...new Set(speakers.get(s.id) ?? [])]
      .filter((d) => d !== s.host.did)
      .map((d) => profiles.get(d))
      .filter((p): p is PublicHost => Boolean(p));
    return {
      ...s,
      replay: rec ? toPublicReplay(rec) : null,
      ...(withRecordings
        ? {
            recordings: (recordings.get(s.id) ?? []).map((r) => ({
              ...toPublicReplay(r),
              published: r.published,
            })),
          }
        : {}),
      reminded: reminded.has(s.id),
      onStageHosts: [s.host, ...extraHosts].slice(0, 4),
      hostSubscribed: subscribed.has(s.host.did),
      showFollowed: showFollowed.has(s.id),
      tunedInCount: tunedIn.get(s.id) ?? s.tunedInCount,
      hostsCount: cumulative.get(s.id)?.hostsCount ?? 0,
      audienceCount: cumulative.get(s.id)?.audienceCount ?? 0,
      ...(viewerDid
        ? { hostFollowed: followed.has(s.host.did), followedInRoom: inRoom }
        : {}),
    };
  });

  // Last, so it sees the speakers and followed-in-room profiles the loop
  // above just attached, not only the hosts the spaces arrived with.
  return attachPlanBadges(decorated);
}
