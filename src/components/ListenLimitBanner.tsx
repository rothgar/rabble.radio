'use client';

// src/components/ListenLimitBanner.tsx
//
// Countdown for a listen limit: the weekly limit (a Free listener sees this
// in the last 10 minutes before their 4 hours run out) or the anonymous
// listening budget (issue #865, always visible since 5 minutes is always
// inside the 10-minute window). Styled as a warning in the last 5 minutes,
// mirroring ShowDurationBanner's countdown for the show duration cap.
// Calls `onLimitReached` once, right at zero, so the room can disconnect
// the listener itself rather than waiting on the cron backstop
// (src/lib/listen-limit.ts).

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';

export interface ListenLimitBannerProps {
  /**
   * Seconds left before the limit, from the join response — null when the
   * listener's plan is unlimited, or they are host/stage (never checked).
   * Measured from this component's own mount time, not from when the
   * caller last rendered it: the deadline is `mountedAt + secondsLeft`, so
   * if this prop changes later in the same room visit the countdown
   * retargets to the new deadline from that fixed mount point, the same as
   * `ShowDurationBanner` retargets when its own `endsAt` changes.
   */
  secondsLeft: number | null;
  /** Called once when the countdown reaches zero. */
  onLimitReached?: () => void;
  /**
   * Which limit this countdown counts down. `weekly` (the default) is the
   * 4-hours-a-week cap; `anonymous` is the 5-minute budget of an unsigned-in
   * listener (issue #865), whose copy nudges toward signing in.
   */
  variant?: 'weekly' | 'anonymous';
}

const COUNTDOWN_MS = 10 * 60 * 1000;
const WARNING_MS = 5 * 60 * 1000;

function formatRemaining(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function ListenLimitBanner({
  secondsLeft,
  onLimitReached,
  variant = 'weekly',
}: ListenLimitBannerProps): ReactElement | null {
  const [mountedAt] = useState(() => Date.now());
  const limitAtMs = useMemo(
    () => (secondsLeft === null ? null : mountedAt + secondsLeft * 1000),
    [mountedAt, secondsLeft]
  );
  const [now, setNow] = useState(() => Date.now());
  const fired = useRef(false);

  useEffect(() => {
    if (limitAtMs === null) return undefined;
    const tick = (): void => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [limitAtMs]);

  useEffect(() => {
    if (limitAtMs === null || !onLimitReached) return;
    if (now >= limitAtMs && !fired.current) {
      fired.current = true;
      onLimitReached();
    }
  }, [limitAtMs, now, onLimitReached]);

  if (limitAtMs === null) return null;
  const remaining = limitAtMs - now;
  if (remaining > COUNTDOWN_MS) return null;

  const warning = remaining <= WARNING_MS;
  // The anonymous budget (issue #865) is always inside the 10-minute
  // countdown window, so it is always in its warning style; the weekly
  // limit only reaches it in the final 5 of its 4 hours.
  const text =
    variant === 'anonymous'
      ? remaining > 0
        ? `You have ${formatRemaining(remaining)} of anonymous listening left. Sign in to keep listening.`
        : 'Your anonymous listening time is up. Sign in to keep listening.'
      : remaining > 0
        ? `You have ${formatRemaining(remaining)} of listening time left this week`
        : "You've used your listening time this week.";
  return (
    <p
      role={warning ? 'alert' : 'status'}
      className={
        warning
          ? 'rounded-sm border border-[var(--color-live-border)] bg-[var(--color-live-muted)] px-3 py-2 text-label text-[var(--color-live-text)]'
          : 'rounded-sm border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-label text-[var(--color-text-secondary)]'
      }
      data-testid="listen-limit-countdown"
    >
      {text}
    </p>
  );
}

export default ListenLimitBanner;
