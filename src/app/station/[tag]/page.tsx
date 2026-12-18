// src/app/station/[tag]/page.tsx
//
// A single station: lists every show carrying the given category tag
// (including shows where it is a secondary tag). Shows all host profile
// pictures for the station and, for each show, the host's picture, a stacked
// listener cluster, and a reaction metric. Each show's other tags link to
// their own stations.

import Link from 'next/link';
import { Button } from '@/components/ui';
import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import { getLocale, getTranslations } from 'next-intl/server';
import {
  getSpacesForUser,
  toPublicSpace,
} from '@/lib/spaces';
import { isLocale, type Locale } from '@/lib/locale';
import { getCurrentUser } from '@/lib/session';
import { decoratePublicSpaces } from '@/lib/space-extras';
import { getTopicLabelsBySpace } from '@/lib/space-topics';
import { CATEGORY_PROMPTS, isValidTag, YOUTUBE_CATEGORIES } from '@/lib/tags';
import { StationShowCard } from '@/components/StationShowCard';
import { SiteHeader } from '@/components/SiteHeaderServer';
import { Footer } from '@/components/Footer';
import { PageLayout } from '@/components/ui';

export const dynamic = 'force-dynamic';

/**
 * `decodeURIComponent` throws a `URIError` on a malformed percent sequence
 * (e.g. a bare `%`) instead of returning an invalid string, so both the
 * route's `generateMetadata` and its page body decode through this instead
 * of calling it directly — an unparseable `tag` is just another invalid one.
 */
function decodeTagParam(tag: string): string | null {
  try {
    return decodeURIComponent(tag);
  } catch {
    return null;
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ tag: string }>;
}): Promise<Metadata> {
  const { tag } = await params;
  const decoded = decodeTagParam(tag);
  if (decoded === null || !isValidTag(decoded)) return {};

  const title = `${decoded} shows — Rabble`;
  const description = CATEGORY_PROMPTS[decoded] ?? `${decoded} shows on Rabble Radio.`;
  return {
    title,
    description,
    openGraph: {
      title,
      description,
      images: [{ url: '/og-default.png', width: 1200, height: 630 }],
    },
  };
}

export default async function StationPage({
  params,
}: {
  params: Promise<{ tag: string }>;
}): Promise<ReactElement> {
  const t = await getTranslations('StationPage');
  // Lists are scoped to the viewer's language (issue #1004): the locale this
  // page resolves to (NEXT_LOCALE cookie, then Accept-Language).
  const pageLocale = await getLocale();
  const locale: Locale | undefined = isLocale(pageLocale) ? pageLocale : undefined;
  const { tag } = await params;
  const decoded = decodeTagParam(tag) ?? '';

  if (!isValidTag(decoded)) {
    return (
      <div className="flex min-h-screen flex-col">
        <SiteHeader />
        <PageLayout>
          <Link
            href="/stations"
            className="inline-flex min-h-touch items-center self-start text-sm text-[var(--color-text-secondary)] hover:text-[var(--color-text)]"
          >
            {t('backToStations')}
          </Link>
          <h1 className="text-3xl font-bold tracking-tight">{t('stationNotFound')}</h1>
          <p className="text-sm text-[var(--color-text-secondary)]">
            {t('invalidCategory', { tag: decoded })}
          </p>
        </PageLayout>
        <Footer />
      </div>
    );
  }

  const user = await getCurrentUser();
  const spaces = await getSpacesForUser(user?.did ?? null, new Date(), locale);
  // Auto-classified topic labels count as tags, so a show appears on a
  // station the host never tagged it with (issue #1029).
  const topicLabels = await getTopicLabelsBySpace(spaces);
  const shows = (
    await decoratePublicSpaces(
      spaces.map((s) => toPublicSpace(s)),
      user?.did ?? null
    )
  ).filter(
    (s) => s.tags.includes(decoded) || (topicLabels.get(s.id) ?? []).includes(decoded)
  );

  const hosts = Array.from(
    new Map(shows.map((s) => [s.host.did, s.host])).values()
  );
  // Live occupancy from the LiveKit sweep; includes anonymous listeners.
  const listening = shows.reduce((sum, s) => sum + s.listenerCount, 0);

  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader />
      <PageLayout>
      <Link
        href="/stations"
        className="inline-flex min-h-touch items-center self-start text-sm text-[var(--color-text-secondary)] hover:text-[var(--color-text)]"
      >
        {t('backToStations')}
      </Link>
      <header className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-3xl font-bold tracking-tight">{decoded}</h1>
          <div className="flex shrink-0 items-center gap-2">
            <span
              className="rounded-full bg-[var(--color-surface-raised)] px-2 py-0.5 text-xs font-medium text-[var(--color-text-secondary)]"
              data-testid="station-count"
            >
              {t('showsCount', { count: shows.length })}
            </span>
            <span
              className="rounded-full bg-[var(--color-live-muted)] px-2 py-0.5 text-xs font-medium text-[var(--color-live-text)]"
              data-testid="station-listeners"
              title={t('listenersTitle')}
            >
              {t('listeningCount', { count: listening })}
            </span>
          </div>
        </div>
        {hosts.length > 0 ? (
          <div
            className="flex items-center gap-2"
            data-testid="station-hosts"
          >
            <div className="flex -space-x-2">
              {hosts.map((h) => (
                <span
                  key={h.did}
                  className="inline-flex h-8 w-8 items-center justify-center overflow-hidden rounded-full bg-[var(--color-surface-raised)] text-[10px] font-medium text-[var(--color-text)] ring-2 ring-[var(--color-bg)]"
                  data-testid="station-host-avatar"
                  title={`@${h.handle}`}
                >
                  {h.avatarUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={h.avatarUrl}
                      alt=""
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span>{h.handle.slice(0, 2).toUpperCase()}</span>
                  )}
                </span>
              ))}
            </div>
            <span className="text-xs text-[var(--color-text-tertiary)]">
              {t('hostsCount', { count: hosts.length })}
            </span>
          </div>
        ) : null}
      </header>

      {shows.length === 0 ? (
        <div
          className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-[var(--color-border-strong)] p-12 text-center"
          data-testid="station-empty"
        >
          <p className="text-lg text-[var(--color-text)]">{t('noShowsYet')}</p>
          <p className="max-w-md text-sm text-[var(--color-text-tertiary)]">
            {t('showWhenTagged', { tag: decoded })}
          </p>
          <Button
            href="/stations/new"
            variant="primary"
            size="sm"
            data-testid="station-create-show"
          >
            {t('createShow')}
          </Button>
        </div>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="station-shows">
          {shows.map((show) => (
            <StationShowCard
              key={show.id}
              show={show}
              activeTag={decoded}
            />
          ))}
        </ul>
      )}

      <p className="text-xs text-[var(--color-text-tertiary)]">
        {t('otherStations')}{' '}
        {YOUTUBE_CATEGORIES.filter((c) => c !== decoded)
          .slice(0, 8)
          .map((c) => (
            <span key={c}>
              <Link
                href={`/station/${encodeURIComponent(c)}`}
                className="text-[var(--color-accent-2-700)] hover:underline"
              >
                {c}
              </Link>
              {', '}
            </span>
          ))}
      </p>
      </PageLayout>
      <Footer />
    </div>
  );
}
