'use client';

// src/components/ReplayPlayer.tsx
//
// Plays a finished show's recording straight from the show page, with no
// room, stage or LiveKit connection. The audio URL is the stable
// /api/recordings/[id]/audio route, which redirects to a short-lived
// signed object URL when the browser starts fetching.

import type { ReactElement } from 'react';
import type { PublicReplay } from '@/types';
import { useTranslations, useLocale } from 'next-intl';
import { formatSize, formatLocalDateTime } from '@/lib/format';

export interface ReplayPlayerProps {
  replay: PublicReplay;
  /**
   * The show's title, for the "Listen to the recording of …" line. Omit it
   * in list rows (issue #965), where the recording's own date is the label
   * and the line would just repeat the page header.
   */
  title?: string;
  /** Marks a published podcast episode in a recording list (issue #965). */
  episode?: boolean;
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return '';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export function ReplayPlayer({ replay, title, episode = false }: ReplayPlayerProps): ReactElement {
  const t = useTranslations('ReplayPlayer');
  const locale = useLocale();
  const recorded = new Date(replay.startedAt);
  const recordedLabel = Number.isNaN(recorded.getTime())
    ? ''
    : t('recordedDate', { date: formatLocalDateTime(replay.startedAt, locale) });
  const meta = [
    recordedLabel,
    formatDuration(replay.durationSeconds),
    formatSize(replay.sizeBytes),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <section
      className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-[var(--color-divider)] bg-[var(--color-surface)] p-4 sm:p-6"
      data-testid="replay-player"
    >
      <div className="flex items-center gap-2">
        <span className="inline-flex items-center rounded-full bg-[var(--color-highlight-muted)] px-3 py-1 text-xs font-semibold uppercase tracking-wide text-[var(--color-accent-2-700)]">
          {t('replayBadge')}
        </span>
        {episode ? (
          <span
            className="inline-flex items-center rounded-full bg-[var(--color-accent-muted)] px-3 py-1 text-xs font-semibold uppercase tracking-wide text-[var(--color-accent-2-700)]"
            data-testid="episode-badge"
          >
            {t('episodeBadge')}
          </span>
        ) : null}
        <span className="text-caption text-[var(--color-text-secondary)]">{t('offAir')}</span>
      </div>
      {title ? (
        <p className="text-body text-[var(--color-text)]">{t('listenToRecording', { title })}</p>
      ) : null}
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <audio
        controls
        preload="none"
        src={replay.audioUrl}
        className="w-full"
        data-testid="replay-audio"
      >
        {t('browserCannotPlay')}{' '}
        <a href={replay.audioUrl}>{t('downloadInstead')}</a>
      </audio>
      {meta ? (
        <p className="text-caption text-[var(--color-text-tertiary)]" data-testid="replay-meta">
          {meta}
        </p>
      ) : null}
    </section>
  );
}

export default ReplayPlayer;
