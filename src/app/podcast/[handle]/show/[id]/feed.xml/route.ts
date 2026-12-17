// src/app/podcast/[handle]/show/[id]/feed.xml/route.ts
//
// GET /podcast/[handle]/show/[id]/feed.xml
//
// RSS 2.0 podcast feed scoped to one show's own published recordings,
// separate from the host's all-shows feed at /podcast/[handle]/feed.xml.
// A host turns this on from their dashboard (PATCH /api/spaces/[id] with
// podcastFeedEnabled). `handle` is cosmetic (kept for a readable URL); the
// lookup and scoping are by the show's id, which is stable across a handle
// or title change. 404s when the show doesn't exist, the feed is off, or
// the show is restricted (issue #679): a podcatcher has no session to
// clear the audience gate with, so a restricted show's own feed can never
// be served, the same as its episodes are already filtered out of it.

import { NextResponse, type NextRequest } from 'next/server';
import { getSpaceById, defaultPublicOrigin, resolvePodcastCustomization } from '@/lib/spaces';
import { getPublishedEpisodesForSpace, type PublishedEpisode } from '@/lib/recording';
import { feedAuthorName, renderFeed, safeDecode, type FeedHost } from '@/lib/podcast-feed';
import { isRestrictedAudience } from '@/lib/audience';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * The resolved, feed-ready values for a show's feed (issue #857). The channel
 * <title>/<description> and the cover image all come from the host's
 * customisation with derived fallbacks, resolved in one place
 * (src/lib/spaces.ts#resolvePodcastCustomization) so the feed and the public
 * space view can't drift apart.
 */
export interface FeedShow {
  id: string;
  /** Resolved feed <title>. */
  title: string;
  /** Resolved feed <description>. */
  description: string;
  /** Absolute URL of the cover art (uploaded art or the generated cover). */
  imageUrl: string;
}

/** Render the feed document. Exported so tests can check it without Prisma. */
export function renderShowPodcastFeed(
  host: FeedHost,
  show: FeedShow,
  episodes: PublishedEpisode[],
  origin: string
): string {
  const name = feedAuthorName(host);
  return renderFeed(
    {
      title: show.title,
      // The channel link is the show's podcast page, not the room: it is the
      // page about this feed (issue #885), and it 404s with the feed.
      link: `${origin}/podcast/${encodeURIComponent(host.handle)}/show/${encodeURIComponent(show.id)}`,
      feedUrl: `${origin}/podcast/${encodeURIComponent(host.handle)}/show/${encodeURIComponent(show.id)}/feed.xml`,
      description: show.description,
      authorName: name,
      image: show.imageUrl,
    },
    episodes,
    origin
  );
}

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ handle: string; id: string }> }
): Promise<NextResponse> {
  const { id } = await context.params;
  const key = safeDecode(id);
  if (!key) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  const space = await getSpaceById(key);
  if (!space || !space.podcastFeedEnabled || isRestrictedAudience(space.audience)) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  // The feed shows the show's episodes in their own language; a podcatcher
  // has already chosen this show by subscribing, so it is not filtered by the
  // (usually absent) requester locale, which would empty a non-English show's
  // feed for every subscriber.
  const episodes = await getPublishedEpisodesForSpace(space.id);
  const origin = defaultPublicOrigin();
  const customization = resolvePodcastCustomization(space, origin);
  const xml = renderShowPodcastFeed(
    {
      did: space.host.did,
      handle: space.host.handle,
      displayName: space.host.displayName ?? null,
      avatarUrl: space.host.avatarUrl ?? null,
    },
    {
      id: space.id,
      title: customization.title,
      description: customization.description,
      imageUrl: customization.artUrl,
    },
    episodes,
    origin
  );
  return new NextResponse(xml, {
    status: 200,
    headers: {
      'content-type': 'application/rss+xml; charset=utf-8',
      'cache-control': 'public, max-age=300',
    },
  });
}
