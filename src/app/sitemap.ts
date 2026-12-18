// src/app/sitemap.ts
//
// Next.js's MetadataRoute.Sitemap convention: served at /sitemap.xml.
// Lists the static public pages, every show visible to an anonymous viewer
// (same set the home/stations pages show, src/lib/spaces.ts#getSpacesForUser),
// one entry per station that has a show, one entry per host with at least
// one public show (issue #680), and every podcast feed that currently has a
// published episode (issue #502).
//
// Unlike the in-app lists, the sitemap is NOT scoped to a language: it is a
// crawler-facing document, and a crawler carries no NEXT_LOCALE cookie and
// usually an English (or absent) Accept-Language, so scoping it would resolve
// to the default locale and quietly drop every non-default-language show from
// the index. It lists every public show so search engines can index them all;
// per-language discovery is the in-app lists' job.

import type { MetadataRoute } from 'next';
import { canonicalizeOrigin, defaultPublicOrigin, getSpacesForUser } from '@/lib/spaces';
import { getTopicLabelsBySpace } from '@/lib/space-topics';
import { primaryTagOf } from '@/lib/tags';
import { getPodcastHosts, getSpacesWithOwnPodcastFeeds } from '@/lib/recording';

export const dynamic = 'force-dynamic';

/** Public pages with no auth gate and no per-id variant. */
const STATIC_PAGES = ['/', '/stations', '/hosts', '/downloads', '/about', '/privacy', '/terms', '/plans'];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = canonicalizeOrigin(defaultPublicOrigin());
  const [shows, podcastHosts, ownPodcastShows] = await Promise.all([
    getSpacesForUser(null, new Date()),
    getPodcastHosts(),
    getSpacesWithOwnPodcastFeeds(),
  ]);

  const staticEntries: MetadataRoute.Sitemap = STATIC_PAGES.map((path) => ({
    url: `${origin}${path}`,
  }));

  const showEntries: MetadataRoute.Sitemap = shows.map((space) => ({
    url: `${origin}/show/${encodeURIComponent(space.id)}`,
    lastModified: space.updatedAt,
  }));

  const stationTags = new Set<string>();
  const hostHandles = new Set<string>();
  // Auto-classified topic labels count as tags too (issue #1029), so a show
  // that lands on a station only via a label still surfaces that station here.
  const topicLabels = await getTopicLabelsBySpace(shows);
  for (const space of shows) {
    const primary = primaryTagOf([...space.tags, ...(topicLabels.get(space.id) ?? [])]);
    if (primary) stationTags.add(primary);
    hostHandles.add(space.host.handle);
  }
  const stationEntries: MetadataRoute.Sitemap = [...stationTags].map((tag) => ({
    url: `${origin}/station/${encodeURIComponent(tag)}`,
  }));

  const hostEntries: MetadataRoute.Sitemap = [...hostHandles].map((handle) => ({
    url: `${origin}/hosts/${encodeURIComponent(handle)}`,
  }));

  const podcastHostEntries: MetadataRoute.Sitemap = podcastHosts.map((host) => ({
    url: `${origin}/podcast/${encodeURIComponent(host.handle)}/feed.xml`,
  }));

  const podcastShowEntries: MetadataRoute.Sitemap = ownPodcastShows.map((show) => ({
    url: `${origin}/podcast/${encodeURIComponent(show.handle)}/show/${encodeURIComponent(show.id)}/feed.xml`,
  }));

  return [
    ...staticEntries,
    ...showEntries,
    ...stationEntries,
    ...hostEntries,
    ...podcastHostEntries,
    ...podcastShowEntries,
  ];
}
