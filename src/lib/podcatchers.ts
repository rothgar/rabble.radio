// src/lib/podcatchers.ts
//
// Subscribe links for a show's podcast feed, one per podcatcher. Pure string
// building, no network: every template comes from the app's own
// documentation for subscribing by feed URL.

export type PodcatcherKind = 'web' | 'app';

export interface PodcatcherLink {
  /** Stable id, e.g. 'pocket-casts'. */
  id: string;
  /** The app's display name, for the link label. */
  name: string;
  href: string;
  /**
   * 'web' links are plain https URLs that work in any browser; 'app' links
   * are custom schemes that do nothing unless the app is installed.
   */
  kind: PodcatcherKind;
}

/** The feed URL without its `https://` scheme, as the custom schemes expect. */
function stripped(feedUrl: string): string {
  return feedUrl.replace(/^https:\/\//, '');
}

const LINKS: Array<{
  id: string;
  name: string;
  kind: PodcatcherKind;
  href: (feed: string) => string;
}> = [
  {
    id: 'pocket-casts',
    name: 'Pocket Casts',
    kind: 'web',
    href: (feed) => `https://pca.st/feed/${encodeURIComponent(feed)}`,
  },
  {
    id: 'antennapod',
    name: 'AntennaPod',
    kind: 'web',
    href: (feed) => `https://antennapod.org/deeplink/subscribe?url=${encodeURIComponent(feed)}`,
  },
  {
    id: 'podcast-addict',
    name: 'Podcast Addict',
    kind: 'web',
    href: (feed) => `https://podcastaddict.com/feed/${encodeURIComponent(feed)}`,
  },
  {
    id: 'apple-podcasts',
    name: 'Apple Podcasts',
    kind: 'app',
    href: (feed) => `podcast://${stripped(feed)}`,
  },
  {
    id: 'downcast',
    name: 'Downcast',
    kind: 'app',
    href: (feed) => `downcast://${stripped(feed)}`,
  },
  {
    id: 'overcast',
    name: 'Overcast',
    kind: 'app',
    href: (feed) => `overcast://x-callback-url/add?url=${encodeURIComponent(feed)}`,
  },
  {
    id: 'castro',
    name: 'Castro',
    kind: 'app',
    href: (feed) => `castros://subscribe/${stripped(feed)}`,
  },
];

/** One subscribe link per podcatcher, in a stable order. */
export function podcatcherLinks(feedUrl: string): PodcatcherLink[] {
  return LINKS.map(({ id, name, kind, href }) => ({ id, name, kind, href: href(feedUrl) }));
}
