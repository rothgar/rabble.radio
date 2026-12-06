'use client';

import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { UserMenu } from '@/components/UserMenu';
import { StartShowButton } from '@/components/StartShowButton';
import { FeedbackButton } from '@/components/FeedbackButton';
import { ThemeToggle } from '@/components/ThemeToggle';
import { AppInstallBanner } from '@/components/AppInstallBanner';
import { Button, Wordmark } from '@/components/ui';
import { useHeaderLogoMotion } from '@/components/ActiveRoomProvider';
import { asPlanBadge, type PlanBadge } from '@/lib/plan-badge';

export interface Me {
  did: string;
  handle: string;
  displayName?: string | null;
  avatarUrl?: string | null;
  /** The viewer's own paid-plan ring (issue #585), from GET /api/me. */
  planBadge?: PlanBadge | null;
  isAdmin?: boolean;
  isModerator?: boolean;
}

export interface SiteHeaderProps {
  /**
   * The signed-in user as already known server-side when this page was
   * rendered (from the same session cookie), or `null` for a confirmed
   * anonymous visitor. Omitted on a page that can't read the session itself
   * (src/app/show/[id]/page.tsx stays a client component to avoid bundling
   * Prisma into it, see that file): the header then starts out not knowing
   * either way and waits for `/api/me`.
   */
  initialMe?: Me | null;
}

/**
 * Global site header shown on the main pages. Always renders the Rabble Radio
 * brand and navigation, plus the signed-in user's profile picture with a
 * logout menu (or a sign-in action when anonymous).
 */
export function SiteHeader({ initialMe }: SiteHeaderProps = {}): ReactElement {
  const [me, setMe] = useState<Me | null | undefined>(initialMe);
  const t = useTranslations('SiteHeader');
  // issue #352, the owner's addition: the header logo echoes the
  // signal-arc vocabulary the buttons use. See useHeaderLogoMotion's own
  // doc comment for why this isn't just reading `echo` straight off the
  // context.
  const { motion: logoMotion, playKey: logoPlayKey } = useHeaderLogoMotion();

  useEffect(() => {
    let cancelled = false;

    type FetchResult = { known: false } | { known: true; me: Me | null };

    const toResult = async (res: Response): Promise<FetchResult> => {
      if (res.status === 401) return { known: true, me: null };
      // A 404 (session cookie's DID has no User row, e.g. #359) or a
      // 5xx says nothing about whether this visitor is signed in — only a
      // 401 does. Leave whatever's already known (the server seed, or
      // still pending) alone rather than flipping it to "Sign in".
      if (!res.ok) return { known: false };
      const data: Me = await res.json();
      return { known: true, me: data };
    };

    fetch('/api/me', { credentials: 'include' })
      .then(toResult)
      .then((result) => {
        if (cancelled || !result.known) return;
        const data = result.me;
        setMe(data && data.did && data.handle ? data : null);
      })
      .catch(() => {
        // Network error: unrelated to session validity, keep what we know.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const pending = me === undefined;

  return (
    <>
    <header
      className="sticky top-0 z-30 flex items-center justify-between border-b border-[var(--color-border)] bg-[var(--color-bg-translucent)] px-4 py-3 backdrop-blur sm:px-6"
      data-testid="site-header"
    >
      <Link
        href="/"
        className="flex min-h-touch min-w-touch items-center gap-2 text-[var(--color-text)]"
        data-testid="site-brand"
      >
        <Wordmark compact motion={logoMotion} playKey={logoPlayKey} />
      </Link>

      <nav className="flex items-center gap-3">
        <ThemeToggle />
        <FeedbackButton className="hidden sm:inline-flex" />
        {pending ? null : me ? (
          <>
            <StartShowButton size="sm" />
            <UserMenu
              handle={me.handle}
              displayName={me.displayName ?? null}
              avatarUrl={me.avatarUrl ?? null}
              planBadge={asPlanBadge(me.planBadge)}
              isAdmin={me.isAdmin}
              isModerator={me.isModerator}
            />
          </>
        ) : (
          <Button href="/login" size="md" data-testid="site-signin">
            {t('signIn')}
          </Button>
        )}
      </nav>
    </header>
    <AppInstallBanner />
    </>
  );
}

export default SiteHeader;
