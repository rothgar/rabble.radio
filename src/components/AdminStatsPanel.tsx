'use client';

import { useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { Button, Card } from '@/components/ui';

export type StatsWindow = '7d' | '30d' | 'all';

const WINDOW_LABEL: Record<StatsWindow, string> = {
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  all: 'All time',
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
  return (
    <Card className="flex flex-col gap-3" data-testid={testId}>
      <h3 className="text-title font-semibold text-[var(--color-text)]">{title}</h3>
      {rows.length === 0 ? (
        <p className="text-body text-[var(--color-text-secondary)]">No one yet.</p>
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
                    banned
                  </span>
                ) : null}
              </div>
              <div className="shrink-0 flex flex-col items-end text-right text-body">
                <span className="font-semibold">
                  <Hours value={row.hours} />
                </span>
                <span className="text-caption text-[var(--color-text-secondary)]">
                  {row.shows} {row.shows === 1 ? 'show' : 'shows'}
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
  const [window_, setWindow] = useState<StatsWindow>('7d');
  const current = windows[window_];

  return (
    <section className="flex flex-col gap-3" data-testid="admin-stats-panel">
      <h2 className="text-title font-display font-bold">Hosting and listening</h2>
      <nav className="flex gap-2" data-testid="admin-stats-tabs">
        {(Object.keys(WINDOW_LABEL) as StatsWindow[]).map((w) => (
          <Button
            key={w}
            type="button"
            variant={w === window_ ? 'primary' : 'secondary'}
            size="sm"
            aria-pressed={w === window_}
            onClick={() => setWindow(w)}
            data-testid={`admin-stats-window-${w}`}
          >
            {WINDOW_LABEL[w]}
          </Button>
        ))}
      </nav>
      {current.totals.hasParticipationData ? (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" data-testid="admin-stats-totals">
            <TotalTile label="Hours hosted" value={<Hours value={current.totals.hoursHosted} />} />
            <TotalTile
              label="Signed-in listening hours"
              value={<Hours value={current.totals.signedInListeningHours} />}
            />
            <TotalTile
              label="Anonymous listening hours"
              value={<Hours value={current.totals.anonymousListeningHours} />}
            />
          </div>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <LeaderboardList title="Top hosts" testId="admin-leaderboard-hosting" rows={current.hosting} />
            <LeaderboardList title="Top listeners" testId="admin-leaderboard-listening" rows={current.listening} />
          </div>
        </>
      ) : (
        <p className="text-body text-[var(--color-text-secondary)]" data-testid="admin-stats-empty">
          No listening data yet. This LiveKit project may not have its webhook configured
          (src/app/api/livekit/webhook/route.ts), so this isn&apos;t necessarily zero activity.
        </p>
      )}
    </section>
  );
}

export default AdminStatsPanel;
