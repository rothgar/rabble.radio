'use client';

import type { ReactElement, ReactNode } from 'react';
import { useTranslations } from 'next-intl';

export interface RoomHeaderHost {
  handle: string;
  displayName?: string | null;
  avatarUrl?: string | null;
}

export interface RoomHeaderProps {
  title: string;
  /** Kept for call-site compatibility; the host is shown on-stage instead. */
  host: RoomHeaderHost;
  listenerCount: number;
  /** True while the host is broadcasting; false in the pre-show green room. */
  onAir?: boolean;
  /** Rendered at the end of the status row (e.g. the feedback button). */
  trailing?: ReactNode;
}

export function RoomHeader({
  title,
  listenerCount,
  onAir = true,
  trailing,
}: RoomHeaderProps): ReactElement {
  const t = useTranslations('RoomHeader');
  return (
    <header
      className="flex flex-col gap-4"
      data-testid="room-header"
      data-on-air={onAir ? 'true' : 'false'}
    >
      <div className="flex items-center gap-3">
        {onAir ? (
          <span
            data-testid="live-tag"
            className="inline-flex items-center gap-2 rounded-full border border-[var(--color-live-border)] bg-[var(--color-live-muted)] px-3 py-1 text-xs font-semibold uppercase tracking-wide text-[var(--color-live-text)]"
          >
            <span
              aria-hidden
              className="h-2 w-2 rounded-full bg-[var(--color-live)] animate-pulse-live"
            />
            {t('onAir')}
          </span>
        ) : (
          <span
            data-testid="live-tag"
            className="inline-flex items-center gap-2 rounded-full border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3 py-1 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-secondary)]"
          >
            <span aria-hidden className="h-2 w-2 rounded-full bg-[var(--color-text-tertiary)]" />
            {t('offAir')}
          </span>
        )}
        {trailing ? <span className="ml-auto">{trailing}</span> : null}
      </div>

      <h1
        className="text-2xl font-medium leading-tight tracking-tight text-[var(--color-text)] sm:text-3xl md:text-[42px]"
        style={{ fontFamily: 'var(--font-heading)' }}
        data-testid="room-title"
      >
        {title}
      </h1>

      <div
        className="flex items-center gap-2 text-sm text-[var(--color-text-tertiary)]"
        data-testid="room-listener-count"
      >
        {t('listenersCount', { count: listenerCount })}
      </div>
    </header>
  );
}

export default RoomHeader;
