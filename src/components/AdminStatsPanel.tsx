'use client';

import { useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Card } from '@/components/ui';

export type StatsWindow = '7d' | '30d' | 'all';

const WINDOW_ORDER: StatsWindow[] = ['7d', '30d', 'all'];

const WINDOW_KEY: Record<StatsWindow, string> = {
  '7d': 'window7d',
  '30d': 'window30d',
  all: 'windowAll',
};

export interface StatsLeaderboardRowView {
  did: string;
  handle: string;
  displayName: string | null;
  bannedAt: string | null;
  hours: number;
  shows: number;
}

export interface PlatformStatsTotalsView {
  hoursHosted: number;
  signedInListeningHours: number;
  anonymousListeningHours: number;
  hasParticipationData: boolean;
}

export interface WindowedStats {
  hosting: StatsLeaderboardRowView[];
  listening: StatsLeaderboardRowView[];
  totals: PlatformStatsTotalsView;
}

export interface AdminStatsPanelProps {
  windows: Record<StatsWindow, WindowedStats>;
}

function Hours({ value }: { value: number }): ReactElement {
  return <>{value.toLocaleString(undefined, { maximumFractionDigits: 1 })}h</>;
}

function LeaderboardList({
  title,
  testId,
  rows,
}: {
  title: string;
  testId: string;
  rows: StatsLeaderboardRowView[];
}): ReactElement {
  const t = useTranslations('AdminStatsPanel');
  return (
    <Card className="flex flex-col gap-3" data-testid={testId}>
      <h3 className="text-title font-semibold text-[var(--color-text)]">{title}</h3>
      {rows.length === 0 ? (
        <p className="text-body text-[var(--color-text-secondary)]">{t('noOneYet')}</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {rows.map((row, i) => (
            <li
              key={row.did}
              className="flex items-center justify-between gap-3 border-b border-[var(--color-divider)] pb-2 last:border-0 last:pb-0"
              data-testid={`${testId}-row-${row.did}`}
            >
              <div className="flex min-w-0 items-baseline gap-2">
                <span className="text-caption text-[var(--color-text-tertiary)]">{i + 1}.</span>
                <span className="truncate font-semibold text-[var(--color-text)]">
                  {row.displayName ?? (row.handle ? `@${row.handle}` : row.did)}
                </span>
                {row.handle && row.displayName ? (
                  <span className="truncate text-caption text-[var(--color-text-tertiary)]">@{row.handle}</span>
                ) : null}
                {row.bannedAt ? (
                  <span className="rounded-full bg-[var(--color-error-muted)] px-2 py-0.5 text-caption font-semibold text-[var(--color-error-text)]">
                    {t('banned')}
                  </span>
                ) : null}
              </div>
              <div className="shrink-0 flex flex-col items-end text-right text-body">
                <span className="font-semibold">
                  <Hours value={row.hours} />
                </span>
                <span className="text-caption text-[var(--color-text-secondary)]">
                  {t('showsCount', { count: row.shows })}
                </span>
              </div>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

function TotalTile({ label, value }: { label: string; value: ReactNode }): ReactElement {
  return (
    <Card className="flex flex-col gap-1">
      <span className="text-caption text-[var(--color-text-secondary)]">{label}</span>
      <span className="text-heading font-display font-bold">{value}</span>
    </Card>
  );
}

export function AdminStatsPanel({ windows }: AdminStatsPanelProps): ReactElement {
  const t = useTranslations('AdminStatsPanel');
  const [window_, setWindow] = useState<StatsWindow>('7d');
  const current = windows[window_];

  return (
    <section className="flex flex-col gap-3" data-testid="admin-stats-panel">
      <h2 className="text-title font-display font-bold">{t('hostingAndListening')}</h2>
      <nav className="flex gap-2" data-testid="admin-stats-tabs">
        {WINDOW_ORDER.map((w) => (
          <Button
            key={w}
            type="button"
            variant={w === window_ ? 'primary' : 'secondary'}
            size="sm"
            aria-pressed={w === window_}
            onClick={() => setWindow(w)}
            data-testid={`admin-stats-window-${w}`}
          >
            {t(WINDOW_KEY[w])}
          </Button>
        ))}
      </nav>
      {current.totals.hasParticipationData ? (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" data-testid="admin-stats-totals">
            <TotalTile label={t('hoursHosted')} value={<Hours value={current.totals.hoursHosted} />} />
            <TotalTile
              label={t('signedInListening')}
              value={<Hours value={current.totals.signedInListeningHours} />}
            />
            <TotalTile
              label={t('anonymousListening')}
              value={<Hours value={current.totals.anonymousListeningHours} />}
            />
          </div>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <LeaderboardList title={t('topHosts')} testId="admin-leaderboard-hosting" rows={current.hosting} />
            <LeaderboardList title={t('topListeners')} testId="admin-leaderboard-listening" rows={current.listening} />
          </div>
        </>
      ) : (
        <p className="text-body text-[var(--color-text-secondary)]" data-testid="admin-stats-empty">
          {t('noData')}
        </p>
      )}
    </section>
  );
}

export default AdminStatsPanel;
