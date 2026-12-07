// src/app/admin/mentions/page.tsx
//
// Captured Bluesky mentions, replies, quotes and site links, newest first,
// each with a link to the real post for a human to react, repost, reply or
// quote by hand (issue #672). Gated the same way /admin/feedback is: only
// the DIDs in FEEDBACK_ADMIN_DIDS (isFeedbackAdmin, src/lib/feedback.ts)
// can see it; everyone else gets a 404 so the page's existence is not leaked.

import { notFound } from 'next/navigation';
import type { ReactElement } from 'react';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { getCurrentUser } from '@/lib/session';
import { isFeedbackAdmin } from '@/lib/feedback';
import { listMentions, type MentionRow } from '@/lib/bluesky-mentions';
import { formatUtcDateTime } from '@/lib/format';
import { SiteHeader } from '@/components/SiteHeaderServer';
import { Card, PageLayout } from '@/components/ui';

export const dynamic = 'force-dynamic';

function MentionEntry({ row }: { row: MentionRow }): ReactElement {
  const t = useTranslations('AdminMentionsPage');
  return (
    <Card className="flex flex-col gap-3" data-testid={`mention-${row.id}`}>
      <div className="flex flex-wrap items-center gap-2 text-caption text-[var(--color-text-secondary)]">
        <span className="rounded-full bg-[var(--color-surface-raised)] px-2 py-0.5 font-semibold uppercase">
          {row.reason}
        </span>
        <span>@{row.authorHandle}</span>
        <span>{formatUtcDateTime(row.indexedAt)}</span>
      </div>
      {row.text ? (
        <p className="whitespace-pre-wrap text-body text-[var(--color-text)]" data-testid="mention-text">
          {row.text}
        </p>
      ) : null}
      <a
        href={row.postUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="text-label font-medium text-[var(--color-accent-2-700)] underline"
        data-testid="mention-view-post"
      >
        {t('viewPost')}
      </a>
    </Card>
  );
}

export default async function AdminMentionsPage(): Promise<ReactElement> {
  const t = await getTranslations('AdminMentionsPage');
  const user = await getCurrentUser();
  if (!isFeedbackAdmin(user)) notFound();
  const rows = await listMentions(200);
  return (
    <>
      <SiteHeader />
      <PageLayout>
        <header>
          <h1 className="text-display font-bold tracking-tight">{t('title')}</h1>
          <p className="mt-1 text-label text-[var(--color-text-secondary)]">{t('subtitle')}</p>
        </header>
        {rows.length === 0 ? (
          <p className="text-body text-[var(--color-text-secondary)]" data-testid="mention-empty">
            {t('empty')}
          </p>
        ) : (
          <ul className="flex flex-col gap-4" data-testid="mention-list">
            {rows.map((row) => (
              <li key={row.id}>
                <MentionEntry row={row} />
              </li>
            ))}
          </ul>
        )}
      </PageLayout>
    </>
  );
}
