'use client';

// src/components/StartShowButton.tsx
//
// The signed-in call to action. A new show starts on the Start a show form
// (/stations/new: title, topics, when, who can join), which then opens the
// studio. With `spaceId` (reopening a show the viewer already hosts) one tap
// still reopens it, mints the host token and drops the host straight into
// the room, off air: the join payload goes to the show page through
// sessionStorage exactly like CreateSpaceForm's "Start now".

import type { ReactElement } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui';
import { SignalMark } from '@/components/ui/SignalMark';
import { useActiveRoomOptional } from '@/components/ActiveRoomProvider';
import { useStartShow } from '@/components/useStartShow';

export interface StartShowButtonProps {
  size?: 'sm' | 'md' | 'lg';
  variant?: 'primary' | 'secondary' | 'ghost';
  fullWidth?: boolean;
  className?: string;
  label?: string;
  /** Reopen this show the viewer hosts for a new session instead of the default one. */
  spaceId?: string;
}

export function StartShowButton({
  size = 'md',
  variant = 'primary',
  fullWidth = false,
  className = '',
  label,
  spaceId,
}: StartShowButtonProps): ReactElement {
  const t = useTranslations('StartShowButton');
  const { busy, error, anim, start } = useStartShow();
  const { session } = useActiveRoomOptional() ?? {};

  if (session?.isHost) {
    return (
      <Button
        href={`/show/${encodeURIComponent(session.spaceId)}`}
        size={size}
        variant={variant}
        fullWidth={fullWidth}
        className={className}
        data-testid="start-show-button"
      >
        {t('backToStudio')}
      </Button>
    );
  }

  if (!spaceId) {
    return (
      <Button
        href="/stations/new"
        size={size}
        variant={variant}
        fullWidth={fullWidth}
        className={className}
        data-testid="start-show-button"
      >
        {label ?? t('label')}
      </Button>
    );
  }

  return (
    <div className={fullWidth ? 'flex w-full flex-col gap-2' : 'inline-flex flex-col gap-2'}>
      <Button
        type="button"
        size={size}
        variant={variant}
        fullWidth={fullWidth}
        className={className}
        disabled={busy}
        onClick={() => {
          void start(spaceId);
        }}
        data-testid="start-show-button"
      >
        {anim ? <SignalMark size={16} motion={anim.motion} playKey={anim.key} /> : null}
        {busy ? t('starting') : (label ?? t('label'))}
      </Button>
      {error ? (
        <p
          role="alert"
          className="rounded-sm border border-[var(--color-live-border)] bg-[var(--color-live-muted)] px-3 py-2 text-label text-[var(--color-live-text)]"
          data-testid="start-show-error"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}

export default StartShowButton;
