// src/app/admin/usage/page.tsx
//
// Plan allowance usage (issue #727): who hit or went over a plan limit this
// week, and how often, so the owner can tune a limit or gift someone a
// higher tier. Admin-only (not a moderator, like Feedback and Mentions):
// this surfaces the same commerce-adjacent plan/gift data the main admin
// page withholds from a moderator.
//
// The user table's rows are exactly the DIDs with a PlanLimitEvent this
// week (planLimitUserRows, src/lib/plan-limit-events.ts) -- not every user
// scanned against their current usage -- sorted by refused attempts
// descending, the issue's own "sort by refused attempts". Filtering by plan
// happens after resolving each row's *current* plan, so gifting someone
// during the week moves them to their new plan's filter immediately; the
// per-limit summary below counts by the plan each event recorded at the
// time, which does not move.

import { notFound } from 'next/navigation';
import type { ReactElement } from 'react';
import { getTranslations } from 'next-intl/server';
import { getCurrentUser } from '@/lib/session';
import { isAdmin } from '@/lib/admin';
import {
  planLimitSummaryByPlan,
  planLimitUserRows,
  type PlanLimitKind,
} from '@/lib/plan-limit-events';
import { planFor, PLAN_DISPLAY_NAMES, type EffectivePlan } from '@/lib/plans';
import { isAnonymousIdentity } from '@/lib/anonymous';
import { weeklyShowUsage } from '@/lib/weekly-show-limit';
import { listenLimitStatusFor } from '@/lib/listen-limit';
import { prisma } from '@/lib/db';
import { SiteHeader } from '@/components/SiteHeaderServer';
import { Button, Card, PageLayout } from '@/components/ui';

export const dynamic = 'force-dynamic';

const PLAN_FILTERS: readonly EffectivePlan[] = ['free', 'plus', 'pro', 'admin'];
const KIND_ORDER: readonly PlanLimitKind[] = [
  'weekly_show',
  'listen',
  'listener_cap',
  'stage_cap',
  'show_length',
];

interface UsageRow {
  did: string;
  handle: string | null;
  plan: EffectivePlan;
  showsUsed: number;
  showsLimit: number | null;
  listenUsedSeconds: number;
  listenLimitSeconds: number | null;
  listenerCapCount: number;
  stageCapCount: number;
  showLengthCount: number;
  refusedCount: number;
}

function hours(seconds: number): string {
  return `${(seconds / 3600).toLocaleString(undefined, { maximumFractionDigits: 1 })}h`;
}

async function buildRows(now: Date): Promise<UsageRow[]> {
  const eventRows = await planLimitUserRows(now);
  if (eventRows.length === 0) return [];

  const dids = eventRows.map((r) => r.subjectDid);
  const users = await prisma.user.findMany({
    where: { did: { in: dids } },
    select: { did: true, handle: true },
  });
  const handleByDid = new Map(users.map((u) => [u.did, u.handle]));

  return Promise.all(
    eventRows.map(async (row) => {
      const [{ plan }, shows, listen] = await Promise.all([
        planFor(row.subjectDid, now),
        weeklyShowUsage(row.subjectDid, now),
        listenLimitStatusFor(row.subjectDid, now),
      ]);
      return {
        did: row.subjectDid,
        handle: handleByDid.get(row.subjectDid) ?? null,
        plan,
        showsUsed: shows.used,
        showsLimit: shows.limit,
        listenUsedSeconds: listen.secondsUsed,
        listenLimitSeconds: listen.limitSeconds,
        listenerCapCount: row.listenerCapCount,
        stageCapCount: row.stageCapCount,
        showLengthCount: row.showLengthCount,
        refusedCount: row.refusedCount,
      };
    })
  );
}

export default async function AdminUsagePage({
  searchParams,
}: {
  searchParams: Promise<{ plan?: string | string[] }>;
}): Promise<ReactElement> {
  const t = await getTranslations('AdminUsagePage');
  const user = await getCurrentUser();
  if (!isAdmin(user)) notFound();

  const params = await searchParams;
  const rawPlan = Array.isArray(params.plan) ? params.plan[0] : params.plan;
  const planFilter = PLAN_FILTERS.includes(rawPlan as EffectivePlan) ? (rawPlan as EffectivePlan) : undefined;

  const now = new Date();
  const [allRows, summary] = await Promise.all([buildRows(now), planLimitSummaryByPlan(now)]);
  const rows = planFilter ? allRows.filter((r) => r.plan === planFilter) : allRows;

  return (
    <>
      <SiteHeader />
      <PageLayout>
        <header>
          <h1 className="text-display font-bold tracking-tight">{t('title')}</h1>
          <p className="mt-1 text-label text-[var(--color-text-secondary)]">{t('subtitle')}</p>
        </header>

        <section className="flex flex-col gap-3">
          <form action="/admin/usage" method="GET" className="flex flex-wrap items-center gap-2" data-testid="admin-usage-filter">
            <label htmlFor="admin-usage-filter-select" className="text-caption text-[var(--color-text-secondary)]">
              {t('filterLabel')}
            </label>
            <select
              id="admin-usage-filter-select"
              name="plan"
              defaultValue={planFilter ?? ''}
              data-testid="admin-usage-filter-select"
              className="h-11 min-h-touch rounded-sm border border-[var(--color-border-strong)] bg-[var(--color-bg)] px-3 text-body text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--color-accent)]"
            >
              <option value="">{t('filterAll')}</option>
              {PLAN_FILTERS.map((plan) => (
                <option key={plan} value={plan}>
                  {PLAN_DISPLAY_NAMES[plan]}
                </option>
              ))}
            </select>
            <Button type="submit" variant="secondary" size="md" data-testid="admin-usage-filter-submit">
              {t('filterSubmit')}
            </Button>
            {planFilter ? (
              <Button href="/admin/usage" variant="ghost" size="md" data-testid="admin-usage-filter-clear">
                {t('filterClear')}
              </Button>
            ) : null}
          </form>

          {rows.length === 0 ? (
            <p className="text-body text-[var(--color-text-secondary)]" data-testid="admin-usage-empty">
              {t('empty')}
            </p>
          ) : (
            <Card className="overflow-x-auto" data-testid="admin-usage-table">
              <table className="w-full text-left text-body">
                <thead>
                  <tr className="border-b border-[var(--color-divider)] text-caption text-[var(--color-text-secondary)]">
                    <th className="py-2 pr-2 font-semibold">{t('userCol')}</th>
                    <th className="py-2 pr-2 font-semibold">{t('planCol')}</th>
                    <th className="py-2 pr-2 font-semibold">{t('showsCol')}</th>
                    <th className="py-2 pr-2 font-semibold">{t('listenCol')}</th>
                    <th className="py-2 pr-2 font-semibold">{t('listenerCapCol')}</th>
                    <th className="py-2 pr-2 font-semibold">{t('stageCapCol')}</th>
                    <th className="py-2 pr-2 font-semibold">{t('lengthCapCol')}</th>
                    <th className="py-2 pr-2 font-semibold">{t('refusedCol')}</th>
                    <th className="py-2 font-semibold">{t('actionsCol')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr
                      key={row.did}
                      className="border-b border-[var(--color-divider)] last:border-0"
                      data-testid={`admin-usage-row-${row.did}`}
                    >
                      <td className="py-2 pr-2 font-semibold text-[var(--color-text)]">
                        {row.handle ? `@${row.handle}` : row.did}
                      </td>
                      <td className="py-2 pr-2">{PLAN_DISPLAY_NAMES[row.plan]}</td>
                      <td className="py-2 pr-2">
                        {row.showsLimit === null ? t('unlimited') : `${row.showsUsed} / ${row.showsLimit}`}
                      </td>
                      <td className="py-2 pr-2">
                        {row.listenLimitSeconds === null
                          ? t('unlimited')
                          : `${hours(row.listenUsedSeconds)} / ${hours(row.listenLimitSeconds)}`}
                      </td>
                      <td className="py-2 pr-2">{row.listenerCapCount}</td>
                      <td className="py-2 pr-2">{row.stageCapCount}</td>
                      <td className="py-2 pr-2">{row.showLengthCount}</td>
                      <td className="py-2 pr-2 font-semibold">{row.refusedCount}</td>
                      <td className="py-2">
                        {row.handle && !isAnonymousIdentity(row.did) ? (
                          <Button
                            href={`/admin?q=${encodeURIComponent(row.handle)}`}
                            variant="secondary"
                            size="sm"
                            data-testid={`admin-usage-gift-${row.did}`}
                          >
                            {t('giftAction')}
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="text-title font-display font-bold">{t('summaryHeading')}</h2>
          {summary.length === 0 ? (
            <p className="text-body text-[var(--color-text-secondary)]" data-testid="admin-usage-summary-empty">
              {t('summaryEmpty')}
            </p>
          ) : (
            <Card className="overflow-x-auto" data-testid="admin-usage-summary-table">
              <table className="w-full text-left text-body">
                <thead>
                  <tr className="border-b border-[var(--color-divider)] text-caption text-[var(--color-text-secondary)]">
                    <th className="py-2 pr-2 font-semibold">{t('summaryLimitCol')}</th>
                    <th className="py-2 pr-2 font-semibold">{t('summaryPlanCol')}</th>
                    <th className="py-2 font-semibold">{t('summaryCountCol')}</th>
                  </tr>
                </thead>
                <tbody>
                  {[...summary]
                    .sort((a, b) => {
                      const diff = b.count - a.count;
                      if (diff !== 0) return diff;
                      return KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind);
                    })
                    .map((row) => (
                      <tr
                        key={`${row.kind}-${row.plan}`}
                        className="border-b border-[var(--color-divider)] last:border-0"
                        data-testid={`admin-usage-summary-row-${row.kind}-${row.plan}`}
                      >
                        <td className="py-2 pr-2">{t(`kind.${row.kind}`)}</td>
                        <td className="py-2 pr-2">{PLAN_DISPLAY_NAMES[row.plan as EffectivePlan] ?? row.plan}</td>
                        <td className="py-2">{row.count}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </Card>
          )}
        </section>
      </PageLayout>
    </>
  );
}
