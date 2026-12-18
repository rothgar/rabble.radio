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
import {
  CATEGORY_PROMPTS,
  primaryTagOf,
  YOUTUBE_CATEGORIES,
} from '@/lib/tags';
import { StationCard } from '@/components/StationCard';
import { StationSuggestionCard } from '@/components/StationSuggestionCard';
import { SiteHeader } from '@/components/SiteHeaderServer';
import { Footer } from '@/components/Footer';
import { StartShowButton } from '@/components/StartShowButton';
import { Button, PageLayout } from '@/components/ui';

export const dynamic = 'force-dynamic';

const SUGGESTION_COUNT = 2;

const STATIONS_TITLE = 'Stations — Rabble';
const STATIONS_DESCRIPTION = 'Every show category on Rabble Radio, on-air and upcoming.';

export const metadata: Metadata = {
  title: STATIONS_TITLE,
  description: STATIONS_DESCRIPTION,
  openGraph: {
    title: STATIONS_TITLE,
    description: STATIONS_DESCRIPTION,
    images: [{ url: '/og-default.png', width: 1200, height: 630 }],
  },
};

export default async function StationsPage(): Promise<ReactElement> {
  const t = await getTranslations('StationsPage');
  const user = await getCurrentUser();
  // Lists are scoped to the viewer's language (issue #1004): the locale this
  // page resolves to (NEXT_LOCALE cookie, then Accept-Language).
  const pageLocale = await getLocale();
  const locale: Locale | undefined = isLocale(pageLocale) ? pageLocale : undefined;
  const spaces = await getSpacesForUser(user?.did ?? null, new Date(), locale);
  // Auto-classified topic labels count as tags for station grouping, so a
  // show appears under a station the host never tagged it with (issue #1029).
  const topicLabels = await getTopicLabelsBySpace(spaces);
  const shows = await decoratePublicSpaces(
    spaces.map((s) => toPublicSpace(s)),
    user?.did ?? null
  );

  const byStation = new Map<string, typeof shows>();
  for (const show of shows) {
    const primary = primaryTagOf([...show.tags, ...(topicLabels.get(show.id) ?? [])]);
    if (!primary) continue;
    const list = byStation.get(primary) ?? [];
    list.push(show);
    byStation.set(primary, list);
  }
  const stations = YOUTUBE_CATEGORIES.filter((tag) => byStation.has(tag));

  const suggestions = YOUTUBE_CATEGORIES.filter(
    (tag) => !byStation.has(tag) && CATEGORY_PROMPTS[tag]
  ).slice(0, SUGGESTION_COUNT);

  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader />
      <PageLayout>
        <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-display font-bold tracking-tight">{t('title')}</h1>
            <p className="mt-1 text-label text-[var(--color-text-secondary)]">{t('subtitle')}</p>
          </div>
          {user ? (
            <div data-testid="stations-start-show">
              <StartShowButton size="lg" />
            </div>
          ) : null}
        </header>

        {stations.length === 0 && suggestions.length === 0 ? (
          <div
            className="flex flex-col items-center justify-center gap-4 rounded-lg border border-dashed border-[var(--color-border-strong)] p-8 text-center"
            data-testid="home-empty"
          >
            <p className="text-title text-[var(--color-text)]">{t('emptyTitle')}</p>
            <p className="max-w-sm text-body text-[var(--color-text-secondary)]">{t('emptyBody')}</p>
            {user ? (
              <StartShowButton size="lg" />
            ) : (
              <Button href="/login?next=%2Fstations" size="lg" data-testid="create-show-link">
                {t('signInToStart')}
              </Button>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-8" data-testid="station-list">
            <div className="flex flex-col gap-3" data-testid="station-grid">
              {stations.map((tag) => (
                <StationCard key={tag} tag={tag} shows={byStation.get(tag)!} />
              ))}
            </div>

            {suggestions.length > 0 && (
              <div className="flex flex-col gap-3" data-testid="station-suggestions">
                <p className="text-label font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]">
                  {t('startNewStation')}
                </p>
                <div className="flex flex-col gap-3">
                  {suggestions.map((tag) => (
                    <StationSuggestionCard
                      key={tag}
                      tag={tag}
                      prompt={CATEGORY_PROMPTS[tag]}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </PageLayout>
      <Footer />
    </div>
  );
}
