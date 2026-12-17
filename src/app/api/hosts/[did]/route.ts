// src/app/api/hosts/[did]/route.ts
//
// GET /api/hosts/<did> -> the native apps' host page (issue #695, mirroring
// /hosts/<handle>, #680): host profile, follow state, this host's shows (in
// the same shape GET /api/spaces already returns, so the apps bucket them
// into live/upcoming/past with the `Show` model they already parse), their
// published podcast episodes and the stations they've hosted in. Keyed by
// DID only — the apps already know a host's DID from the shows they render
// elsewhere, so there's no handle-to-DID resolution or stale-handle
// redirect to do here, unlike the web page.
//
// A blocked host (same rule /hosts/<handle> and /hosts follow) still
// answers 200 with an empty page rather than leaking the block to a
// listener.

import { NextResponse, type NextRequest } from 'next/server';
import { jsonError } from '@/lib/api';
import { getCurrentUser } from '@/lib/session';
import { getBlockedDids } from '@/lib/blocks';
import { hasHostFollow } from '@/lib/host-follows';
import { isSystemHost } from '@/lib/system-host';
import { planBadgeFor } from '@/lib/plans';
import { getHostShowPodcasts, getPublishedEpisodesForHost } from '@/lib/recording';
import { getSpacesForHost, originFromRequest, toPublicSpace } from '@/lib/spaces';
import { LOCALE_COOKIE, viewerLocale } from '@/lib/locale';
import { decoratePublicSpaces } from '@/lib/space-extras';
import { YOUTUBE_CATEGORIES } from '@/lib/tags';
import { prisma } from '@/lib/db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** One published episode, flattened for the mobile JSON parsers. */
export interface HostPageEpisode {
  id: string;
  startedAt: string;
  spaceId: string;
  spaceTitle: string;
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ did: string }> }
): Promise<NextResponse> {
  const { did } = await context.params;
  if (!did || isSystemHost(did)) return jsonError(404, 'not_found');
  const host = await prisma.user.findUnique({ where: { did } });
  if (!host) return jsonError(404, 'not_found');

  const viewer = await getCurrentUser();
  const viewerDid = viewer?.did ?? null;
  const isSelf = viewerDid === host.did;

  const [blockedDids, following, planBadge] = await Promise.all([
    getBlockedDids(viewerDid),
    viewerDid && !isSelf ? hasHostFollow(host.did, viewerDid) : Promise.resolve(false),
    planBadgeFor(host.did),
  ]);
  const blocked = !isSelf && blockedDids.has(host.did);

  // The host's shows and episodes are scoped to the viewer's language
  // (issue #1004): an explicit `?locale=`, else the cookie, then
  // Accept-Language.
  const locale = viewerLocale(
    request.nextUrl.searchParams.get('locale'),
    request.cookies.get(LOCALE_COOKIE)?.value,
    request.headers.get('accept-language')
  );

  const rawSpaces = blocked ? [] : await getSpacesForHost(host.did, viewerDid, new Date(), locale);
  const origin = originFromRequest(request);
  const shows = await decoratePublicSpaces(
    rawSpaces.map((s) => toPublicSpace(s, origin)),
    viewerDid
  );

  const episodeRows = blocked ? [] : await getPublishedEpisodesForHost(host.did, locale);
  const episodes: HostPageEpisode[] = episodeRows.map((e) => ({
    id: e.recording.id,
    startedAt: e.recording.startedAt.toISOString(),
    spaceId: e.space.id,
    spaceTitle: e.space.title,
  }));
  // Per-show podcast cards (issue #886): the same grouping the web host page
  // renders, so the apps can draw one card per show. Reuses the episode rows
  // fetched above rather than re-querying.
  const podcastShows = blocked
    ? []
    : await getHostShowPodcasts(host.did, origin, episodeRows, locale);

  const stationTags = YOUTUBE_CATEGORIES.filter((tag) => shows.some((s) => s.tags.includes(tag)));
  const feedUrl =
    episodes.length > 0 ? `${origin}/podcast/${encodeURIComponent(host.handle)}/feed.xml` : null;

  return NextResponse.json(
    {
      host: {
        did: host.did,
        handle: host.handle,
        displayName: host.displayName,
        avatarUrl: host.avatarUrl,
        isSupporter: Boolean(host.firstTipAt),
        planBadge,
      },
      isSelf,
      following,
      shows,
      episodes,
      podcastShows,
      stationTags,
      feedUrl,
    },
    { status: 200 }
  );
}
