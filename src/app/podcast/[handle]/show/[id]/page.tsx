// src/app/podcast/[handle]/show/[id]/page.tsx
//
// The HTML sibling of the show's podcast feed (./feed.xml/route.ts): the page
// a host shares and the page the feed's channel <link> points at. It answers
// the same 404 as the feed, through the same guard — no such show, feed off,
// or a restricted show all look identical, so the page can never confirm a
// feed's existence that the feed itself would not serve.

import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import {
  defaultPublicOrigin,
  getSpaceById,
  resolvePodcastCustomization,
} from '@/lib/spaces';
import { getPublishedEpisodesForSpace } from '@/lib/recording';
import { isRestrictedAudience } from '@/lib/audience';
import { getCurrentUser } from '@/lib/session';
import { planBadgeFor } from '@/lib/plans';
import { podcatcherLinks } from '@/lib/podcatchers';
import { safeDecode } from '@/lib/podcast-feed';
import { formatLocalDateTime, formatSize } from '@/lib/format';
import { SiteHeader } from '@/components/SiteHeaderServer';
import { Footer } from '@/components/Footer';
import { Card, PageLayout } from '@/components/ui';
import { HostAvatarButton } from '@/components/HostAvatarButton';
import { ShareLine } from '@/components/ShareLine';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ handle: string; id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const key = safeDecode(id);
  if (!key) return {};
  const space = await getSpaceById(key);
  if (!space || !space.podcastFeedEnabled || isRestrictedAudience(space.audience)) return {};
  const origin = defaultPublicOrigin();
  const customization = resolvePodcastCustomization(space, origin);
  const showPath = `/podcast/${encodeURIComponent(space.host.handle)}/show/${encodeURIComponent(space.id)}`;
  return {
    title: customization.title,
    description: customization.description,
    alternates: {
      canonical: `${origin}${showPath}`,
      types: { 'application/rss+xml': `${origin}${showPath}/feed.xml` },
    },
    openGraph: {
      images: [{ url: customization.artUrl }],
    },
  };
}

export default async function PodcastShowPage({
  params,
}: {
  params: Promise<{ handle: string; id: string }>;
}): Promise<ReactElement> {
  const { id } = await params;
  const key = safeDecode(id);
  if (!key) notFound();
  const space = await getSpaceById(key);
  // The one guard the page and the feed share: no such show, feed off, or a
  // restricted show all answer the same 404 (tests/security pins it).
  if (!space || !space.podcastFeedEnabled || isRestrictedAudience(space.audience)) notFound();

  const t = await getTranslations('PodcastShowPage');
  const [viewer, episodes, planBadge] = await Promise.all([
    getCurrentUser(),
    getPublishedEpisodesForSpace(space.id),
    planBadgeFor(space.host.did),
  ]);

  const origin = defaultPublicOrigin();
  const customization = resolvePodcastCustomization(space, origin);
  const feedUrl = `${origin}/podcast/${encodeURIComponent(space.host.handle)}/show/${encodeURIComponent(space.id)}/feed.xml`;
  const links = podcatcherLinks(feedUrl);
  const webLinks = links.filter((l) => l.kind === 'web');
  const appLinks = links.filter((l) => l.kind === 'app');
  const hostName = space.host.displayName?.trim() || space.host.handle;
  const latest = episodes[0];

  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader />
      <PageLayout>
        <section className="flex flex-col gap-4 sm:flex-row sm:items-start" data-testid="podcast-show-hero">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={customization.artUrl}
            alt=""
            width={200}
            height={200}
            className="h-40 w-40 shrink-0 rounded-md object-cover sm:h-[200px] sm:w-[200px]"
            data-testid="podcast-show-cover"
          />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <h1 className="text-display font-bold tracking-tight text-[var(--color-text)]">
              {customization.title}
            </h1>
            <div className="flex items-center gap-2">
              {/* The avatar is the link to the host's page here, so it stays
                  non-interactive: a follow toggle inside the link would nest
                  interactive elements. */}
              <Link
                href={`/hosts/${encodeURIComponent(space.host.handle)}`}
                data-testid="podcast-show-host-link"
                aria-label={`View ${hostName}'s profile`}
                className="inline-flex min-h-touch min-w-touch items-center justify-center"
              >
                <HostAvatarButton
                  hostDid={space.host.did}
                  hostName={hostName}
                  avatarUrl={space.host.avatarUrl}
                  planBadge={planBadge}
                  isAuthenticated={false}
                  following={false}
                  size={36}
                />
              </Link>
              <span className="truncate text-caption text-[var(--color-text-secondary)]">
                @{space.host.handle}
              </span>
            </div>
            {customization.description ? (
              <p className="text-body text-[var(--color-text-secondary)]">
                {customization.description}
              </p>
            ) : null}
            {latest ? (
              <p className="text-caption text-[var(--color-text-tertiary)]" data-testid="podcast-show-episode-count">
                {t('episodesCount', { count: episodes.length })} ·{' '}
                {formatLocalDateTime(latest.recording.startedAt.toISOString(), viewer?.locale)}
              </p>
            ) : null}
          </div>
        </section>

        <Card className="flex flex-col gap-3" data-testid="podcast-subscribe-card">
          <h2 className="text-heading font-semibold text-[var(--color-text)]">
            {t('subscribeHeading')}
          </h2>
          <ShareLine
            url={feedUrl}
            testId="podcast-feed-share"
            urlTestId="podcast-feed-url"
            copyTestId="podcast-feed-copy"
          />
          <div className="flex flex-col gap-2">
            {webLinks.map((link) => (
              <a
                key={link.id}
                href={link.href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-touch items-center rounded-md border border-[var(--color-border)] px-3 text-sm font-medium text-[var(--color-accent-2-700)] hover:bg-[var(--color-ink-muted)]"
                data-testid={`podcast-subscribe-${link.id}`}
              >
                {link.name}
              </a>
            ))}
          </div>
          <p className="text-caption text-[var(--color-text-tertiary)]" data-testid="podcast-apps-note">
            {t('appsNeedInstalled')}
          </p>
          <div className="flex flex-col gap-2">
            {appLinks.map((link) => (
              <a
                key={link.id}
                href={link.href}
                className="inline-flex min-h-touch items-center rounded-md border border-[var(--color-border)] px-3 text-sm font-medium text-[var(--color-accent-2-700)] hover:bg-[var(--color-ink-muted)]"
                data-testid={`podcast-subscribe-${link.id}`}
              >
                {link.name}
              </a>
            ))}
          </div>
        </Card>

        <section className="flex flex-col gap-3" data-testid="podcast-episodes">
          <h2 className="text-heading font-semibold text-[var(--color-text)]">
            {t('episodesHeading')}
          </h2>
          {episodes.length === 0 ? (
            <Card className="flex flex-col gap-1" data-testid="podcast-episodes-empty">
              <p className="text-body text-[var(--color-text)]">{t('noEpisodes')}</p>
              <p className="text-caption text-[var(--color-text-tertiary)]">
                {t('noEpisodesHint')}
              </p>
            </Card>
          ) : (
            episodes.map((episode) => {
              const audioUrl = `/api/recordings/${encodeURIComponent(episode.recording.id)}/audio`;
              return (
                <Card
                  key={episode.recording.id}
                  className="flex flex-col gap-2"
                  data-testid={`podcast-episode-${episode.recording.id}`}
                >
                  <h3 className="text-title font-semibold text-[var(--color-text)]">
                    {space.title}
                  </h3>
                  <p className="text-caption text-[var(--color-text-tertiary)]">
                    {formatLocalDateTime(
                      episode.recording.startedAt.toISOString(),
                      viewer?.locale
                    )}{' '}
                    · {formatSize(episode.recording.sizeBytes)}
                  </p>
                  {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                  <audio
                    controls
                    preload="none"
                    src={audioUrl}
                    className="w-full"
                    data-testid="podcast-episode-audio"
                  >
                    {t('audioFallback')}{' '}
                    <a href={audioUrl} data-testid="podcast-episode-download">
                      {t('download')}
                    </a>
                  </audio>
                </Card>
              );
            })
          )}
        </section>
      </PageLayout>
      <Footer />
    </div>
  );
}
