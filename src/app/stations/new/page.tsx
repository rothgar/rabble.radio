// src/app/stations/new/page.tsx
//
// The "Start a show" page: every Start a show button opens it (the form,
// then the studio). Signed-out visitors go to login and come back here.

import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { ReactElement } from 'react';
import { CreateSpaceForm } from '@/components/CreateSpaceForm';
import { PageLayout } from '@/components/ui';
import { getCurrentUser } from '@/lib/session';
import { checkHostEligibility, hostIneligibleMessage } from '@/lib/host-eligibility';
import { canUsePaidFeatures } from '@/lib/paid-features';

export const dynamic = 'force-dynamic';

export default async function NewShowPage(): Promise<ReactElement> {
  const user = await getCurrentUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent('/stations/new')}`);
  }
  // A lookup failure shows the form rather than a false "ineligible": the
  // create route re-checks and fails closed on its own terms. Same for the
  // plan: a wrong "locked" here only hides what the API would allow.
  const [eligibility, paidFeatures] = await Promise.all([
    checkHostEligibility(user, { failOpen: true }),
    canUsePaidFeatures(user).catch(() => false),
  ]);

  return (
    <PageLayout className="max-w-xl">
      <header className="flex items-center gap-3">
        <Link
          href="/stations"
          className="inline-flex min-h-touch items-center self-start text-sm text-[var(--color-text-secondary)] hover:text-[var(--color-text)]"
        >
          &larr; Stations
        </Link>
      </header>
      <div className="flex flex-col gap-2">
        <h1 className="text-3xl font-bold tracking-tight">Start a show</h1>
        <p className="text-sm text-[var(--color-text-secondary)]">
          Pick up to 3 topics so people can find it in Stations. Starting now
          opens your studio off air; you go on air when you&apos;re ready.
        </p>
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
        <CreateSpaceForm paidFeatures={paidFeatures} />
      )}
    </PageLayout>
  );
}
