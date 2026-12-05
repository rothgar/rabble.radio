// src/app/admin/reports/page.tsx
//
// Reports filed by hosts against speakers, newest first. The DIDs in
// REPORT_ADMIN_DIDS can see it, and so can any admin or moderator (issue
// #459: a moderator needs the reports queue to judge a ban) — everyone
// else gets a 404 so the page's existence is not leaked.

import { notFound } from 'next/navigation';
import type { ReactElement } from 'react';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { getCurrentUser } from '@/lib/session';
import { canModerate } from '@/lib/admin';
import { isReportAdmin, listReports, type ReportRow } from '@/lib/reports';
import { formatUtcDateTime } from '@/lib/format';
import { SiteHeader } from '@/components/SiteHeaderServer';
import { Card, PageLayout } from '@/components/ui';

export const dynamic = 'force-dynamic';

function ReportEntry({ row }: { row: ReportRow }): ReactElement {
  const t = useTranslations('AdminReportsPage');
  return (
    <Card className="flex flex-col gap-3" data-testid={`report-${row.id}`}>
      <div className="flex flex-wrap items-center gap-2 text-caption text-[var(--color-text-secondary)]">
        <span>{formatUtcDateTime(row.createdAt)}</span>
        <span>{t('spaceLabel', { id: row.spaceId })}</span>
      </div>
      <div className="text-caption text-[var(--color-text-secondary)]">
        {t('reportedLabel')}
        <span className="font-medium text-[var(--color-text)]">
          {row.reportedHandle ? `@${row.reportedHandle}` : row.reportedDid}
        </span>
      </div>
      <div className="text-caption text-[var(--color-text-secondary)]">
        {t('reportedByLabel')}
        <span className="font-medium text-[var(--color-text)]">
          {row.reporterHandle ? `@${row.reporterHandle}` : row.reporterDid}
        </span>
      </div>
      <p className="whitespace-pre-wrap text-body text-[var(--color-text)]" data-testid="report-reason">
        {row.reason}
      </p>
    </Card>
  );
}

export default async function AdminReportsPage(): Promise<ReactElement> {
  const t = await getTranslations('AdminReportsPage');
  const user = await getCurrentUser();
  if (!isReportAdmin(user) && !canModerate(user)) notFound();
  const rows = await listReports(200);
  return (
    <>
      <SiteHeader />
      <PageLayout>
        <header>
          <h1 className="text-display font-bold tracking-tight">{t('title')}</h1>
          <p className="mt-1 text-label text-[var(--color-text-secondary)]">{t('subtitle')}</p>
        </header>
        {rows.length === 0 ? (
          <p className="text-body text-[var(--color-text-secondary)]" data-testid="report-empty">
            {t('empty')}
          </p>
        ) : (
          <ul className="flex flex-col gap-4" data-testid="report-list">
            {rows.map((row) => (
              <li key={row.id}>
                <ReportEntry row={row} />
              </li>
            ))}
          </ul>
        )}
      </PageLayout>
    </>
  );
}
