// src/app/hosts/[handle]/page.tsx
//
// A host's own public page (issue #680): avatar, display name, handle,
// follow/tip actions, their live show, upcoming scheduled shows, past shows
// with a replay, published podcast episodes, and the stations they've
// hosted in. Keyed by DID — `/hosts/<did>` always works; `/hosts/<handle>`
// resolves the handle through atproto identity resolution and permanently
// redirects to the current handle once it's changed
// (resolveHostByIdentifier, src/lib/hosts.ts). A host with no public shows
// gets a small "no shows yet" page rather than a 404; a host nobody has
// ever signed into Rabble as (no `User` row at all) is a real 404.
//
// A viewer who has blocked this host sees the same "no shows yet" shell
// everyone with nothing public gets — the same outcome blocking already has
// on /hosts, where a blocked host is simply never listed.

import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import { notFound, permanentRedirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { isLocale, type Locale } from '@/lib/locale';
import { isResolutionTimeout, resolveHostByIdentifier } from '@/lib/hosts';
import {
  canonicalizeOrigin,
  defaultPublicOrigin,
  getSpacesForHost,
  toPublicSpace,
} from '@/lib/spaces';
import { decoratePublicSpaces } from '@/lib/space-extras';
import { getHostShowPodcasts, type HostShowPodcast } from '@/lib/recording';
import { getCurrentUser } from '@/lib/session';
import { getFollowedHostDids } from '@/lib/host-follows';
import { getBlockedDids } from '@/lib/blocks';
import { tipsEnabled } from '@/lib/payments';
import { planBadgeFor } from '@/lib/plans';
import { YOUTUBE_CATEGORIES } from '@/lib/tags';
import { formatLocalDateTime } from '@/lib/format';
import { SiteHeader } from '@/components/SiteHeaderServer';
import { Footer } from '@/components/Footer';
import { Card, PageLayout } from '@/components/ui';
import { HostAvatarButton } from '@/components/HostAvatarButton';
import { FollowHostButton } from '@/components/FollowHostButton';
import { TipHostButton } from '@/components/TipHostButton';
import { SupporterBadge } from '@/components/SupporterBadge';
import { ShowListCard } from '@/components/ShowListCard';
import { TagChip } from '@/components/TagChip';

export const dynamic = 'force-dynamic';

/**
 * `decodeURIComponent` throws a `URIError` on a malformed percent sequence
 * instead of returning an invalid string — an unparseable identifier is
 * just another not-found one.
 */
function decodeHandleParam(handle: string): string | null {
  try {
    return decodeURIComponent(handle);
  } catch {
    return null;
  }
}

function profileHref(identifier: string): string {
  return `/hosts/${encodeURIComponent(identifier)}`;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ handle: string }>;
}): Promise<Metadata> {
  const { handle } = await params;
  const decoded = handle ? decodeHandleParam(handle) : null;
  if (!decoded) return {};
  const resolved = await resolveHostByIdentifier(decoded);
  // A timed-out resolution is a temporary failure, not a confirmed host: emit
  // no metadata for it rather than risk metadata for the wrong host (#732).
  if (!resolved || isResolutionTimeout(resolved)) return {};

  const name = resolved.user.displayName?.trim() || resolved.user.handle;
  const canonicalHandle = resolved.redirectHandle ?? resolved.user.handle;
  const origin = canonicalizeOrigin(defaultPublicOrigin());
  const description = `${name}'s live shows, replays and podcast on Rabble Radio.`;
  return {
    title: `${name} on Rabble Radio`,
    description,
    alternates: { canonical: `${origin}${profileHref(canonicalHandle)}` },
    openGraph: {
      title: `${name} on Rabble Radio`,
      description,
      images: [{ url: '/og-default.png', width: 1200, height: 630 }],
    },
  };
}

export default async function HostPage({
  params,
}: {
  params: Promise<{ handle: string }>;
}): Promise<ReactElement> {
  const t = await getTranslations('HostPage');
  // Scopes the host's show lists to the viewer's language (issue #1004):
  // the locale this page resolves to (NEXT_LOCALE cookie, then
  // Accept-Language).
  const pageLocale = await getLocale();
  const locale: Locale | undefined = isLocale(pageLocale) ? pageLocale : undefined;
  const { handle } = await params;
  const decoded = decodeHandleParam(handle);
  if (decoded === null) notFound();

  const resolved = await resolveHostByIdentifier(decoded);
  // A timed-out resolution is a temporary failure, not "no such host": show a
  // retry-able error state instead of a 404 (issue #732).
  if (isResolutionTimeout(resolved)) {
    return (
      <div className="flex min-h-screen flex-col">
        <SiteHeader />
        <PageLayout>
          <div
            className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-[var(--color-border-strong)] p-12 text-center"
            data-testid="host-page-unavailable"
          >
            <p className="text-lg text-[var(--color-text)]">{t('unavailableTitle')}</p>
            <p className="max-w-md text-sm text-[var(--color-text-tertiary)]">
              {t('unavailableHint')}
            </p>
          </div>
        </PageLayout>
        <Footer />
      </div>
    );
  }
  if (!resolved) notFound();

  if (resolved.redirectHandle) {
    permanentRedirect(profileHref(resolved.redirectHandle));
  }

  const host = resolved.user;
  const viewer = await getCurrentUser();
  const viewerDid = viewer?.did ?? null;
  const isSelf = viewerDid === host.did;
  const authed = Boolean(viewer);

  const [blockedDids, followedHostDids, tips, planBadge] = await Promise.all([
    getBlockedDids(viewerDid),
    getFollowedHostDids(viewerDid, [host.did]),
    tipsEnabled(),
    planBadgeFor(host.did),
  ]);

  // A blocked host's content is simply never surfaced, the same as on
  // /hosts (issue #680's "Blocked hosts behave as on /hosts").
  const blocked = !isSelf && blockedDids.has(host.did);

  const rawSpaces = blocked ? [] : await getSpacesForHost(host.did, viewerDid, new Date(), locale);
  const shows = await decoratePublicSpaces(
    rawSpaces.map((s) => toPublicSpace(s)),
    viewerDid
  );

  const live = shows.filter((s) => s.isLive);
  const upcoming = shows
    .filter((s) => !s.isLive && s.status === 'scheduled')
    .sort((a, b) => (a.scheduledAt ?? '').localeCompare(b.scheduledAt ?? ''));
  const past = shows
    .filter((s) => !s.isLive && s.status !== 'scheduled')
    .sort((a, b) => (b.lastLiveAt ?? b.updatedAt).localeCompare(a.lastLiveAt ?? a.updatedAt));

  const stationTags = YOUTUBE_CATEGORIES.filter((tag) => shows.some((s) => s.tags.includes(tag)));

  const origin = canonicalizeOrigin(defaultPublicOrigin());
  const showCards: HostShowPodcast[] = blocked
    ? []
    : await getHostShowPodcasts(host.did, origin, undefined, locale);
  const feedUrl =
    showCards.length > 0 ? `${origin}/podcast/${encodeURIComponent(host.handle)}/feed.xml` : null;
  const blueskyUrl = `https://bsky.app/profile/${encodeURIComponent(host.handle)}`;

  const name = host.displayName?.trim() || host.handle;
  const hasContent =
    live.length > 0 ||
    upcoming.length > 0 ||
    past.length > 0 ||
    showCards.length > 0 ||
    stationTags.length > 0;

  const returnPath = profileHref(decoded);

  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader />
      <PageLayout>
        <header className="flex items-start gap-4">
          <HostAvatarButton
            hostDid={host.did}
            hostName={name}
            avatarUrl={host.avatarUrl}
            planBadge={planBadge}
            isAuthenticated={authed && !isSelf}
            following={followedHostDids.has(host.did)}
            size={72}
          />
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-display font-bold tracking-tight text-[var(--color-text)]">{name}</h1>
            <p className="truncate text-sm text-[var(--color-text-secondary)]">@{host.handle}</p>
            {host.firstTipAt ? (
              <div className="mt-1">
                <SupporterBadge />
              </div>
            ) : null}
          </div>
        </header>

        <div className="flex flex-wrap items-center gap-2">
          {!isSelf ? (
            <FollowHostButton
              hostDid={host.did}
              hostName={name}
              isAuthenticated={authed}
              following={followedHostDids.has(host.did)}
              loginNext={returnPath}
            />
          ) : null}
          {!isSelf && tips ? (
            <TipHostButton hostDid={host.did} hostName={name} returnPath={returnPath} />
          ) : null}
          <a
            href={blueskyUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-touch items-center rounded-md border border-[var(--color-border)] px-3 text-sm font-medium text-[var(--color-accent-2-700)] hover:bg-[var(--color-ink-muted)]"
            data-testid="host-bluesky-link"
          >
            {t('viewOnBluesky')}
          </a>
        </div>

        {!hasContent ? (
          <div
            className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-[var(--color-border-strong)] p-12 text-center"
            data-testid="host-page-empty"
          >
            <p className="text-lg text-[var(--color-text)]">{t('noShowsYet')}</p>
            <p className="max-w-md text-sm text-[var(--color-text-tertiary)]">{t('noShowsYetHint')}</p>
          </div>
        ) : (
          <>
            {live.length > 0 ? (
              <section className="flex flex-col gap-3" data-testid="host-live-section">
                <h2 className="text-heading font-semibold text-[var(--color-text)]">{t('liveNow')}</h2>
                {live.map((space) => (
                  <ShowListCard key={space.id} space={space} />
                ))}
              </section>
            ) : null}

            {upcoming.length > 0 ? (
              <section className="flex flex-col gap-3" data-testid="host-upcoming-section">
                <h2 className="text-heading font-semibold text-[var(--color-text)]">{t('upcoming')}</h2>
                {upcoming.map((space) => (
                  <ShowListCard key={space.id} space={space} />
                ))}
              </section>
            ) : null}

            {past.length > 0 ? (
              <section className="flex flex-col gap-3" data-testid="host-past-section">
                <h2 className="text-heading font-semibold text-[var(--color-text)]">{t('pastShows')}</h2>
                {past.map((space) => (
                  <ShowListCard key={space.id} space={space} />
                ))}
              </section>
            ) : null}

            {showCards.length > 0 ? (
              <section className="flex flex-col gap-3" data-testid="host-podcasts-section">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-heading font-semibold text-[var(--color-text)]">
                    {t('podcasts')}
                  </h2>
                  {feedUrl ? (
                    <a
                      href={feedUrl}
                      className="text-sm text-[var(--color-accent-2-700)] hover:underline"
                      data-testid="host-podcast-feed-link"
                    >
                      {t('podcastFeedLink')}
                    </a>
                  ) : null}
                </div>
                <ul className="flex flex-col gap-3" data-testid="host-podcasts-list">
                  {showCards.map((card) => (
                    <li key={card.spaceId}>
                      <Card
                        href={card.pageUrl ?? `/show/${encodeURIComponent(card.spaceId)}`}
                        interactive
                        className="flex items-center gap-3"
                        data-testid={`host-podcast-card-${card.spaceId}`}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={card.artUrl}
                          alt=""
                          width={64}
                          height={64}
                          className="h-16 w-16 shrink-0 rounded-md object-cover"
                          data-testid="host-podcast-art"
                        />
                        <div className="min-w-0 flex-1">
                          <h3 className="truncate text-title font-semibold text-[var(--color-text)]">
                            {card.title}
                          </h3>
                          <p className="line-clamp-2 text-caption text-[var(--color-text-secondary)]">
                            {card.description}
                          </p>
                          <p className="text-caption text-[var(--color-text-tertiary)]">
                            {t('episodeCount', { count: card.episodeCount })} ·{' '}
                            {formatLocalDateTime(card.latestAt, viewer?.locale)}
                          </p>
                        </div>
                      </Card>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {stationTags.length > 0 ? (
              <section className="flex flex-col gap-2" data-testid="host-stations-section">
                <h2 className="text-heading font-semibold text-[var(--color-text)]">{t('stations')}</h2>
                <div className="flex flex-wrap gap-1.5">
                  {stationTags.map((tag) => (
                    <TagChip key={tag} tag={tag} />
                  ))}
                </div>
              </section>
            ) : null}
          </>
        )}
      </PageLayout>
      <Footer />
    </div>
  );
}
