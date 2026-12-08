// src/app/api/me/shows/route.ts
//
// GET /api/me/shows -> { hosted, joined, coHostInvites }
// The signed-in user's own shows (every show they host or co-host, most
// recently live first, including ended and expired ones), the shows they took
// part in, and the co-host invitations awaiting their answer (issue #682).
// Backs the account screen in the native apps; the web account page renders
// the same data server-side.

import { NextResponse, type NextRequest } from 'next/server';
import { requireUser } from '@/lib/api';
import { getHostedSpaces, originFromRequest, toPublicSpace } from '@/lib/spaces';
import { getJoinedShows } from '@/lib/metrics';
import { decoratePublicSpaces } from '@/lib/space-extras';
import { getFollowedHostDids } from '@/lib/host-follows';
import { planBadgesFor, type PlanBadge } from '@/lib/plans';
import { getRecordingsForHost, toPublicRecording } from '@/lib/recording';
import { getPendingCoHostInvites } from '@/lib/cohosts';
import type { PublicSpace } from '@/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** One hosted show's recording, enough to list and delete it (issue #699);
 *  the web account page reads the richer PublicRecording for publishing. */
export interface HostedRecording {
  id: string;
  status: string;
  startedAt: string;
  endedAt: string | null;
  sizeBytes: number | null;
}

export type HostedShowSummary = PublicSpace & { recordings: HostedRecording[] };

export interface JoinedShowSummary {
  sessionId: string;
  role: string;
  joinedAt: string;
  stageSeconds: number;
  space: {
    id: string;
    title: string;
    status: string;
    isLive: boolean;
    tags: string[];
    host: { did: string; handle: string; displayName: string | null; avatarUrl: string | null; planBadge: PlanBadge | null };
    /** Whether the viewer gets notified whenever this host goes live, on any show. */
    hostSubscribed: boolean;
  };
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;
  const [hostedRows, joinedRows, recordingRows, coHostInvites] = await Promise.all([
    getHostedSpaces(user.did),
    getJoinedShows(user.did),
    // Display/delete only, like every lookup here: a failure shows the show
    // with no recordings rather than failing the whole listing.
    getRecordingsForHost(user.did).catch(() => []),
    // Pending co-host invites (issue #682); a failure just hides the cards.
    getPendingCoHostInvites(user.did).catch(() => []),
  ]);
  const recordingsBySpace = new Map<string, HostedRecording[]>();
  for (const row of recordingRows) {
    const pub = toPublicRecording(row);
    const list = recordingsBySpace.get(row.spaceId) ?? [];
    list.push({ id: pub.id, status: pub.status, startedAt: pub.startedAt, endedAt: pub.endedAt, sizeBytes: pub.sizeBytes });
    recordingsBySpace.set(row.spaceId, list);
  }
  const origin = originFromRequest(request);
  const decorated = await decoratePublicSpaces(
    hostedRows.map((s) => toPublicSpace(s, origin)),
    user.did
  );
  const hosted: HostedShowSummary[] = decorated.map((space) => ({
    ...space,
    recordings: recordingsBySpace.get(space.id) ?? [],
  }));
  // A lookup, like every one in decoratePublicSpaces: if it fails the
  // listing still renders, just without the avatar's follow ring.
  const joinedHostDids = joinedRows.map((j) => j.space.host.did);
  const [subscribed, planBadges] = await Promise.all([
    Promise.resolve()
      .then(() => getFollowedHostDids(user.did, joinedHostDids))
      .catch(() => new Set<string>()),
    // The same rings /me renders server-side (src/app/me/page.tsx), for the
    // apps' Me screen, which reads this route instead (issue #585). Both
    // renderers of the same list have to resolve them or the ring appears
    // on one surface and not the other.
    Promise.resolve()
      .then(() => planBadgesFor(joinedHostDids))
      .catch(() => new Map<string, PlanBadge>()),
  ]);
  const joined: JoinedShowSummary[] = joinedRows.map((j) => ({
    sessionId: j.sessionId,
    role: j.role,
    joinedAt: j.joinedAt.toISOString(),
    stageSeconds: j.stageSeconds,
    space: {
      id: j.space.id,
      title: j.space.title,
      status: j.space.status,
      isLive: j.space.isLive,
      tags: j.space.tags,
      host: { ...j.space.host, planBadge: planBadges.get(j.space.host.did) ?? null },
      hostSubscribed: subscribed.has(j.space.host.did),
    },
  }));
  return NextResponse.json({ hosted, joined, coHostInvites }, { status: 200 });
}
