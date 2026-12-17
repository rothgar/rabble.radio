'use client';

import Link from 'next/link';
import { Wordmark } from '@/components/ui';
import { ThemeToggle } from '@/components/ThemeToggle';
import { useHeaderLogoMotion } from '@/components/ActiveRoomProvider';
import type { ReactElement, ReactNode } from 'react';

export interface NocturneShellProps {
  navAvatar?: ReactNode;
  /** Rendered in the nav bar, e.g. the feedback button. */
  feedback?: ReactNode;
  header: ReactNode;
  main: ReactNode;
  sidebar: ReactNode;
  bottomBar: ReactNode;
}

export function NocturneShell({
  navAvatar,
  feedback,
  header,
  main,
  sidebar,
  bottomBar,
}: NocturneShellProps): ReactElement {
  // This is the only header on screen for the whole connecting window
  // (src/app/show/[id]/page.tsx:399 unmounts SiteHeader the moment the room
  // takes over the page), so it echoes the signal-arc vocabulary too — see
  // useHeaderLogoMotion's doc comment.
  const { motion: logoMotion, playKey: logoPlayKey } = useHeaderLogoMotion();
  return (
    <div
      className="flex min-h-screen flex-col bg-[var(--color-bg)] text-[var(--color-text)]"
      data-testid="nocturne-shell"
    >
      <header
        className="sticky top-0 z-30 flex min-h-touch items-center justify-between border-b border-[var(--color-divider)] bg-[var(--color-bg-translucent)] px-4 py-3 backdrop-blur sm:px-6"
        data-testid="nocturne-nav"
      >
        <Link
          href="/stations"
          className="flex min-h-touch min-w-touch items-center gap-2 text-[var(--color-text)]"
        >
          <Wordmark compact motion={logoMotion} playKey={logoPlayKey} />
        </Link>
        <div className="flex items-center gap-2">
          <ThemeToggle />
          {feedback}
          <div data-testid="nocturne-nav-avatar">{navAvatar}</div>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-[1400px] flex-1 flex-col gap-6 px-4 py-6 md:grid md:grid-cols-[minmax(0,1fr)_minmax(280px,360px)]">
        <main className="flex min-w-0 flex-col gap-6" data-testid="nocturne-main">
          {header}
          {main}
        </main>
        <aside className="flex min-w-0 flex-col gap-4" data-testid="nocturne-sidebar">
          {sidebar}
        </aside>
      </div>

      <footer
        className="sticky bottom-0 z-30 mt-auto border-t border-[var(--color-divider)] bg-[var(--color-bg-translucent)] px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3 backdrop-blur sm:px-6"
        data-testid="nocturne-footer"
        data-room-footer="true"
      >
        <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-3">
          {bottomBar}
        </div>
      </footer>
    </div>
  );
}

export default NocturneShell;
