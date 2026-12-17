// src/app/podcast/following/[token]/feed.xml/route.ts
//
// GET /podcast/following/[token]/feed.xml
//
// RSS 2.0 feed of every published episode from a host the listener follows
// (HostFollow: the follow button or the Bluesky-follow import, issue #240),
// reached by an unguessable per-listener token rather than login — a
// podcatcher can't do Bluesky OAuth (issue #241, getOrCreateFollowingFeedToken
// in src/lib/feed-token.ts). Unlike the per-host and per-show feeds, this one
// is scoped to one listener's token, so it must never be publicly cacheable.

import { NextResponse, type NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { getAllFollowedHostDids } from '@/lib/host-follows';
import { getPublishedEpisodesForFollowedHosts, type PublishedEpisode } from '@/lib/recording';
import { defaultPublicOrigin } from '@/lib/spaces';
import { feedAuthorName, renderFeed, safeDecode, type FeedHost } from '@/lib/podcast-feed';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export type { FeedHost };

/** Render the feed document. Exported so tests can check it without Prisma. */
export function renderFollowingFeed(
  listener: FeedHost,
  token: string,
  episodes: PublishedEpisode[],
  origin: string
): string {
  const name = feedAuthorName(listener);
  return renderFeed(
    {
      title: `Shows ${name} follows on Rabble Radio`,
      link: `${origin}/me`,
      feedUrl: `${origin}/podcast/following/${encodeURIComponent(token)}/feed.xml`,
      description: `Published episodes from hosts ${name} follows on Rabble Radio.`,
      authorName: name,
      image: listener.avatarUrl,
    },
    episodes,
    origin
  );
}

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ token: string }> }
): Promise<NextResponse> {
  const { token } = await context.params;
  const key = safeDecode(token);
  if (!key) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  const user = await prisma.user.findUnique({ where: { followingFeedToken: key } });
  if (!user) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  const hostDids = await getAllFollowedHostDids(user.did);
  // The feed aggregates every host the token owner follows, in whatever
  // language each host publishes. It is not filtered by locale: the owner
  // chose to follow these hosts, and a podcatcher fetching it carries no
  // session from which a locale could be inferred anyway.
  const episodes = await getPublishedEpisodesForFollowedHosts(hostDids);
  const xml = renderFollowingFeed(
    {
      did: user.did,
      handle: user.handle,
      displayName: user.displayName ?? null,
      avatarUrl: user.avatarUrl ?? null,
    },
    key,
    episodes,
    defaultPublicOrigin()
  );
  return new NextResponse(xml, {
    status: 200,
    headers: {
      'content-type': 'application/rss+xml; charset=utf-8',
      'cache-control': 'private, max-age=300',
    },
  });
}
