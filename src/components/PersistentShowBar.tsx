'use client';

// src/components/PersistentShowBar.tsx
//
// Sticky footer shown on every route except the joined show's own page
// (SpaceRoom already has full controls there) while ActiveRoomProvider
// holds a live connection. Lets a host who clicked away from /show/[id]
// get back to the studio, or leave the show, without losing the
// connection in between.

import { useState, type ReactElement } from 'react';
import { useTranslations } from 'next-intl';
import { useActiveRoom } from '@/components/ActiveRoomProvider';
import { Button } from '@/components/ui';
import { SIGNAL_OFF_MS, SignalMark } from '@/components/ui/SignalMark';
import { usePrefersReducedMotion } from '@/components/usePrefersReducedMotion';

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function PersistentShowBar(): ReactElement | null {
  const t = useTranslations('PersistentShowBar');
  const { session, barVisible, leave } = useActiveRoom();
  const reducedMotion = usePrefersReducedMotion();
  const [leaving, setLeaving] = useState(false);

  // `barVisible` already accounts for there being a session, the connect
  // attempt having succeeded, and not being on the show's own page.
  if (!session || !barVisible) return null;
  const showHref = `/show/${encodeURIComponent(session.spaceId)}`;

  const hostLabel = session.host.displayName ?? `@${session.host.handle}`;

  // Leaving plays the reversed signal-out where the user can see it (issue
  // #424) — `leave()` unmounts this bar the instant it's called (it clears
  // the session), so the mark has to finish playing before `leave` runs,
  // not alongside it. `leaving` also guards against a second press
  // mid-wait restarting the arc and scheduling a second `leave()`.
  const onLeave = async (): Promise<void> => {
    if (leaving) return;
    setLeaving(true);
    if (reducedMotion) {
      leave();
      return;
    }
    await wait(SIGNAL_OFF_MS);
    leave();
  };

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-40 border-t border-[var(--color-border)] bg-[var(--color-bg-translucent)] px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3 backdrop-blur sm:px-6"
      data-testid="persistent-show-bar"
      role="region"
      aria-label={t('ariaLabel')}
    >
      <div className="mx-auto flex max-w-content items-center gap-3">
        <span
          className={`h-2.5 w-2.5 shrink-0 rounded-full ${
            session.isLive
              ? 'bg-[var(--color-live)]'
              : 'bg-[var(--color-text-tertiary)]'
          }`}
          aria-hidden
          data-testid="persistent-show-bar-status"
        />
        <div className="min-w-0 flex-1">
          <p className="truncate text-body font-semibold text-[var(--color-text)]">
            {session.title}
          </p>
          <p className="truncate text-caption text-[var(--color-text-secondary)]">
            {session.isLive ? t('onAir') : t('offAir')} · {hostLabel}
          </p>
        </div>
        <Button
          href={showHref}
          variant="primary"
          size="sm"
          data-testid="persistent-show-bar-return"
        >
          {session.isHost ? t('backToStudio') : t('returnToShow')}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            void onLeave();
          }}
          data-testid="persistent-show-bar-leave"
        >
          {leaving && !reducedMotion ? <SignalMark size={16} motion="off" /> : null}
          {t('leave')}
        </Button>
      </div>
    </div>
  );
}

export default PersistentShowBar;
