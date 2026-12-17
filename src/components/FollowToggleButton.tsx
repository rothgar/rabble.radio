'use client';

// src/components/FollowToggleButton.tsx
//
// Shared shape behind NotifyMeButton, ShowFollowButton and FollowHostButton:
// sign in to follow when signed out; otherwise a toggle button that POSTs
// the new state, shows a hint and (once turned on) the push subscription
// status, and surfaces a server error. The three wrappers differ only in
// the endpoint, the response key, the icon pair, the copy and the
// data-testid prefix, passed in here.

import type { ReactElement, ReactNode } from 'react';
import type { Icon } from '@phosphor-icons/react';
import { Button } from '@/components/ui';
import { useFollowToggle } from '@/lib/use-follow-toggle';

export interface FollowToggleButtonLabels {
  signIn: ReactNode;
  on: string;
  off: string;
  hintOn: string;
  hintOff: string;
  /** Prefix for the error shown when the server gives no message, e.g. "Could not update the reminder" (no trailing period: postJson appends " (HTTP <status>)."). */
  errorFallback: string;
}

export interface FollowToggleButtonProps {
  /** Full URL to POST `{ on }` to; the response carries the new state under `responseKey`. */
  endpoint: string;
  responseKey: string;
  isAuthenticated: boolean;
  active: boolean;
  signInHref: string;
  icons: { off: Icon; on: Icon };
  labels: FollowToggleButtonLabels;
  testIdPrefix: string;
  size?: 'sm' | 'md' | 'lg';
  /** Full radius, matching the show page's round join/follow row. */
  pill?: boolean;
  /** Replaces the off/on icon, e.g. the host's round avatar. */
  leading?: ReactNode;
  /**
   * Whether to render the helper line under the button. The show page keeps
   * its buttons subtext-free, so its buttons (Notify me, Follow host/show)
   * opt out.
   */
  showHint?: boolean;
  onChange?: (active: boolean) => void;
}

export function FollowToggleButton({
  endpoint,
  responseKey,
  isAuthenticated,
  active: initial,
  signInHref,
  icons,
  labels,
  testIdPrefix,
  size = 'md',
  pill = false,
  leading,
  showHint = true,
  onChange,
}: FollowToggleButtonProps): ReactElement {
  const { active, busy, error, push, toggle } = useFollowToggle({
    endpoint,
    responseKey,
    initial,
    errorFallback: labels.errorFallback,
    onChange,
  });

  const OffIcon = icons.off;
  const OnIcon = icons.on;

  if (!isAuthenticated) {
    return (
      <Button href={signInHref} size={size} pill={pill} variant="secondary" data-testid={`${testIdPrefix}-signin`}>
        {leading ?? <OffIcon size={18} aria-hidden />} {labels.signIn}
      </Button>
    );
  }

  return (
    // items-start keeps the button sized to its own content instead of
    // stretching to the hint line's width.
    <div className="flex flex-col items-start gap-2">
      <Button
        type="button"
        size={size}
        pill={pill}
        variant={active ? 'secondary' : 'primary'}
        disabled={busy}
        aria-pressed={active}
        onClick={() => {
          void toggle();
        }}
        data-testid={`${testIdPrefix}-button`}
      >
        {leading ?? (active ? <OnIcon size={18} aria-hidden /> : <OffIcon size={18} aria-hidden />)}
        {busy ? 'Saving…' : active ? labels.on : labels.off}
      </Button>
      {showHint ? (
        <p className="text-caption text-[var(--color-text-secondary)]" data-testid={`${testIdPrefix}-hint`}>
          {active ? labels.hintOn : labels.hintOff}
        </p>
      ) : null}
      {active && push && push !== 'subscribed' ? (
        <p className="text-caption text-[var(--color-text-tertiary)]" data-testid={`${testIdPrefix}-push-status`}>
          {push === 'denied'
            ? 'Browser notifications are blocked, so you will only see the alert while the site is open.'
            : push === 'unsupported'
              ? 'This browser cannot receive push notifications; you will see the alert while the site is open.'
              : 'Push setup did not finish; you will still see the alert while the site is open.'}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-label text-[var(--color-live-text)]" data-testid={`${testIdPrefix}-error`}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

export default FollowToggleButton;
