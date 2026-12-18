// src/app/stations/new/page.tsx
//
// The "Start a show" page: every Start a show button opens it (the form,
// then the studio). Signed-out visitors go to login and come back here.

import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { ReactElement } from 'react';
import { getTranslations } from 'next-intl/server';
import { CreateSpaceForm } from '@/components/CreateSpaceForm';
import { PageLayout } from '@/components/ui';
import { getCurrentUser } from '@/lib/session';
import { checkHostEligibility, hostIneligibleMessage } from '@/lib/host-eligibility';
import { canUsePaidFeatures } from '@/lib/paid-features';
import { weeklyShowUsage } from '@/lib/weekly-show-limit';
import { defaultShowTitle } from '@/lib/spaces';
import { getUserByDid } from '@/lib/users';

export const dynamic = 'force-dynamic';

export default async function NewShowPage(): Promise<ReactElement> {
  const t = await getTranslations('NewStationPage');
  const user = await getCurrentUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent('/stations/new')}`);
  }
  // A lookup failure shows the form rather than a false "ineligible": the
  // create route re-checks and fails closed on its own terms. Same for the
  // plan: a wrong "locked" here only hides what the API would allow.
  const [eligibility, paidFeatures, showUsage, profile] = await Promise.all([
    checkHostEligibility(user, { failOpen: true }),
    canUsePaidFeatures(user).catch(() => false),
    weeklyShowUsage(user.did).catch(() => undefined),
    getUserByDid(user.did).catch(() => null),
  ]);

  return (
    <PageLayout className="max-w-xl">
      <header className="flex items-center gap-3">
        <Link
          href="/stations"
          className="inline-flex min-h-touch items-center self-start text-sm text-[var(--color-text-secondary)] hover:text-[var(--color-text)]"
        >
          {t('backToStations')}
        </Link>
      </header>
      <div className="flex flex-col gap-2">
        <h1 className="text-3xl font-bold tracking-tight">{t('title')}</h1>
        <p className="text-sm text-[var(--color-text-secondary)]">{t('description')}</p>
      </div>
      {!eligibility.eligible ? (
        <p
          role="alert"
          className="rounded-md border border-[var(--color-error)] bg-[var(--color-error-muted)] px-3 py-2 text-sm text-[var(--color-error-text)]"
          data-testid="host-ineligible-notice"
        >
          {hostIneligibleMessage(eligibility)}
        </p>
      ) : (
        <CreateSpaceForm
          paidFeatures={paidFeatures}
          weeklyShowUsage={showUsage}
          defaultTitle={defaultShowTitle(user.handle, user.displayName)}
          hostAvatar={profile?.avatarUrl ?? null}
          hostName={user.displayName ?? user.handle}
        />
      )}
    </PageLayout>
  );
}
