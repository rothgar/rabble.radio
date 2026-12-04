// src/app/stations/new/page.tsx
//
// Authenticated page that hosts the "Create a show" form.

import Link from 'next/link';
import type { ReactElement } from 'react';
import { CreateSpaceForm } from '@/components/CreateSpaceForm';
import { PageLayout } from '@/components/ui';
import { getCurrentUser } from '@/lib/session';
import { checkHostEligibility, hostIneligibleMessage } from '@/lib/host-eligibility';

export const dynamic = 'force-dynamic';

export default async function NewShowPage(): Promise<ReactElement> {
  const user = await getCurrentUser();
  // A lookup failure shows the form rather than a false "ineligible": the
  // create route re-checks and fails closed on its own terms.
  const eligibility = user ? await checkHostEligibility(user, { failOpen: true }) : null;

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
        <h1 className="text-3xl font-bold tracking-tight">Create a show</h1>
        <p className="text-sm text-[var(--color-text-secondary)]">
          Give your show a title, (optionally) a description, and up to 3 tags
          so people can find it in Stations. You can start the audio room once
          the show is created.
        </p>
      </div>
      {eligibility && !eligibility.eligible ? (
        <p
          role="alert"
          className="rounded-md border border-[var(--color-error)] bg-[var(--color-error-muted)] px-3 py-2 text-sm text-[var(--color-error-text)]"
          data-testid="host-ineligible-notice"
        >
          {hostIneligibleMessage(eligibility)}
        </p>
      ) : (
        <CreateSpaceForm />
      )}
    </PageLayout>
  );
}
