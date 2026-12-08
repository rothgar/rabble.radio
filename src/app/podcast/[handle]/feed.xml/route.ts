// src/app/podcast/[handle]/feed.xml/route.ts
//
// GET /podcast/[handle]/feed.xml
//
// RSS 2.0 podcast feed of every recording the host has published. `handle`
// may also be a DID. Enclosures point at /api/recordings/[id]/audio, which
// redirects to a fresh signed object URL on every request.

import { NextResponse, type NextRequest } from 'next/server';
import { getPublishedEpisodesForHost, type PublishedEpisode } from '@/lib/recording';
import { defaultPublicOrigin } from '@/lib/spaces';
import { isResolutionTimeout, resolveHostByIdentifier } from '@/lib/hosts';
import { feedAuthorName, renderFeed, type FeedHost } from '@/lib/podcast-feed';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export type { FeedHost };

/**
 * `decodeURIComponent` throws a `URIError` on a malformed percent sequence
 * instead of returning an invalid string, so decode through this instead of
 * calling it directly — an unparseable handle is just another not-found one.
 */
function safeDecode(value: string | undefined): string {
  try {
    return decodeURIComponent(value ?? '').trim();
  } catch {
    return '';
  }
}

/** Render the feed document. Exported so tests can check it without Prisma. */
export function renderPodcastFeed(
  host: FeedHost,
  episodes: PublishedEpisode[],
  origin: string
): string {
  const name = feedAuthorName(host);
  return renderFeed(
    {
      title: `${name} on Rabble Radio`,
      link: `${origin}/hosts/${encodeURIComponent(host.handle)}`,
      feedUrl: `${origin}/podcast/${encodeURIComponent(host.handle)}/feed.xml`,
      description: `Live shows hosted by ${name} on Rabble Radio.`,
      authorName: name,
      image: host.avatarUrl,
    },
    episodes,
    origin
  );
}

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ handle: string }> }
): Promise<NextResponse> {
  const { handle } = await context.params;
  const key = safeDecode(handle);
  if (!key) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  const resolved = await resolveHostByIdentifier(key);
  // A timed-out resolution is a temporary failure, not "no such host": answer
  // 503 with a Retry-After so podcast clients retry instead of dropping a feed
  // that exists (issue #732).
  if (isResolutionTimeout(resolved)) {
    return NextResponse.json({ error: 'unavailable' }, { status: 503, headers: { 'Retry-After': '5' } });
  }
  if (!resolved) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  const origin = defaultPublicOrigin();
  if (resolved.redirectHandle) {
    return NextResponse.redirect(
      `${origin}/podcast/${encodeURIComponent(resolved.redirectHandle)}/feed.xml`,
      301
    );
  }
  const { user } = resolved;
  const episodes = await getPublishedEpisodesForHost(user.did);
  const xml = renderPodcastFeed(
    {
      did: user.did,
      handle: user.handle,
      displayName: user.displayName ?? null,
      avatarUrl: user.avatarUrl ?? null,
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
