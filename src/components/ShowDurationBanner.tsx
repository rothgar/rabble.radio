'use client';

// src/components/ShowDurationBanner.tsx
//
// Countdown for a show's duration cap (issue #476): everyone in the room
// sees the time left in the last 10 minutes, styled as a warning in the
// last 5; the host's client calls `onLimitReached` once, right when it hits
// zero, so it can end the show itself the same way the end button does.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';

export interface ShowDurationBannerProps {
  /** ISO string of when the duration cap ends the show, or null (off air or unlimited). */
  endsAt: string | null;
  /** Host only: called once when the countdown reaches zero. */
  onLimitReached?: () => void;
}

const COUNTDOWN_MS = 10 * 60 * 1000;
const WARNING_MS = 5 * 60 * 1000;

function formatRemaining(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function ShowDurationBanner({ endsAt, onLimitReached }: ShowDurationBannerProps): ReactElement | null {
  const endsAtMs = useMemo(() => (endsAt ? new Date(endsAt).getTime() : null), [endsAt]);
  const [now, setNow] = useState(() => Date.now());
  const firedFor = useRef<number | null>(null);

  useEffect(() => {
    if (endsAtMs === null) return;
    const tick = (): void => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [endsAtMs]);

  useEffect(() => {
    if (endsAtMs === null || !onLimitReached) return;
    if (now >= endsAtMs && firedFor.current !== endsAtMs) {
      firedFor.current = endsAtMs;
      onLimitReached();
    }
  }, [endsAtMs, now, onLimitReached]);

  if (endsAtMs === null) return null;
  const remaining = endsAtMs - now;
  if (remaining > COUNTDOWN_MS) return null;

  const warning = remaining <= WARNING_MS;
  return (
    <p
      role={warning ? 'alert' : 'status'}
      className={
        warning
          ? 'rounded-sm border border-[var(--color-live-border)] bg-[var(--color-live-muted)] px-3 py-2 text-label text-[var(--color-live-text)]'
          : 'rounded-sm border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-label text-[var(--color-text-secondary)]'
      }
      data-testid="show-duration-countdown"
    >
      {remaining > 0 ? `This show ends in ${formatRemaining(remaining)}` : 'This show has reached its time limit.'}
    </p>
  );
}

export default ShowDurationBanner;
