// tests/lib/podcatchers.test.ts
//
// The podcatcher subscribe links are pure string building (no network):
// pin every template, including a feed URL with a query string, so a
// template edit can't silently break a subscribe deep link.

import { describe, it, expect } from 'vitest';
import { podcatcherLinks } from '@/lib/podcatchers';

const FEED = 'https://rabble.rodeo/podcast/alice.bsky.social/show/sp1/feed.xml';

describe('podcatcherLinks', () => {
  it('builds one link per podcatcher, in a stable order', () => {
    const links = podcatcherLinks(FEED);
    expect(links.map((l) => l.id)).toEqual([
      'pocket-casts',
      'antennapod',
      'podcast-addict',
      'apple-podcasts',
      'downcast',
      'overcast',
      'castro',
    ]);
  });

  it('builds the web links as plain https URLs', () => {
    const byId = new Map(podcatcherLinks(FEED).map((l) => [l.id, l]));
    expect(byId.get('pocket-casts')?.href).toBe(
      `https://pca.st/feed/${encodeURIComponent(FEED)}`
    );
    expect(byId.get('antennapod')?.href).toBe(
      `https://antennapod.org/deeplink/subscribe?url=${encodeURIComponent(FEED)}`
    );
    expect(byId.get('podcast-addict')?.href).toBe(
      `https://podcastaddict.com/feed/${encodeURIComponent(FEED)}`
    );
    for (const id of ['pocket-casts', 'antennapod', 'podcast-addict']) {
      expect(byId.get(id)?.kind).toBe('web');
    }
  });

  it('builds the custom-scheme links from the stripped feed URL', () => {
    const byId = new Map(podcatcherLinks(FEED).map((l) => [l.id, l]));
    const stripped = FEED.replace(/^https:\/\//, '');
    expect(byId.get('apple-podcasts')?.href).toBe(`podcast://${stripped}`);
    expect(byId.get('downcast')?.href).toBe(`downcast://${stripped}`);
    expect(byId.get('overcast')?.href).toBe(
      `overcast://x-callback-url/add?url=${encodeURIComponent(FEED)}`
    );
    expect(byId.get('castro')?.href).toBe(`castros://subscribe/${stripped}`);
    for (const id of ['apple-podcasts', 'downcast', 'overcast', 'castro']) {
      expect(byId.get(id)?.kind).toBe('app');
    }
  });

  it('keeps a query string in the feed URL intact', () => {
    const feed = 'https://rabble.rodeo/feed.xml?token=abc&v=2';
    const byId = new Map(podcatcherLinks(feed).map((l) => [l.id, l]));
    expect(byId.get('pocket-casts')?.href).toBe(
      `https://pca.st/feed/${encodeURIComponent(feed)}`
    );
    expect(byId.get('antennapod')?.href).toBe(
      `https://antennapod.org/deeplink/subscribe?url=${encodeURIComponent(feed)}`
    );
    expect(byId.get('podcast-addict')?.href).toBe(
      `https://podcastaddict.com/feed/${encodeURIComponent(feed)}`
    );
    expect(byId.get('overcast')?.href).toBe(
      `overcast://x-callback-url/add?url=${encodeURIComponent(feed)}`
    );
    // The custom schemes take the URL minus its https:// prefix, query
    // string included.
    expect(byId.get('apple-podcasts')?.href).toBe(
      'podcast://rabble.rodeo/feed.xml?token=abc&v=2'
    );
    expect(byId.get('castro')?.href).toBe(
      'castros://subscribe/rabble.rodeo/feed.xml?token=abc&v=2'
    );
  });
});
