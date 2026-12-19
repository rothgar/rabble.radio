// src/app/admin/page.tsx
//
// Platform overview and user moderation. Admins (ADMIN_DIDS) and moderators
// (MODERATOR_DIDS, issue #459) can see it; everyone else gets a 404 so the
// page's existence is not leaked. A moderator sees the user list, the
// moderation log and the Reports link only — the platform counts, activity,
// leaderboards, locale stats and build SHA are admin-only, same as the
// Feedback link.

import { notFound } from 'next/navigation';
import type { ReactElement } from 'react';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { getCurrentUser } from '@/lib/session';
import {
  canModerate,
  getHostingLeaderboard,
  getListeningLeaderboard,
  getLocaleStats,
  getPlatformActivity,
  getPlatformOverview,
  getPlatformStatsTotals,
  getUserStatsForAdmin,
  isAdmin,
  isProtectedTarget,
  listModerationActions,
  listUsersForAdmin,
  STATS_WINDOWS,
  type LocaleStatsRow,
  type ModerationActionRow,
  type ModerationActionType,
  type PlatformActivity,
  type StatsWindow,
} from '@/lib/admin';
import { isFeedbackAdmin } from '@/lib/feedback';
import { isReportAdmin } from '@/lib/reports';
import { LIVEKIT_PLANS, estimateMonthlyCosts } from '@/lib/cost-estimate';
import { resolvePlan, subscriptionPlanFor, type EffectivePlan, type PlanSource } from '@/lib/plans';
import { effectiveShowLimits } from '@/lib/show-limits';
import { formatHours, formatUtcDateTime } from '@/lib/format';
import { SiteHeader } from '@/components/SiteHeaderServer';
import { AdminStatsPanel, type WindowedStats } from '@/components/AdminStatsPanel';
import { AdminUsersTable, type AdminUserStatsView } from '@/components/AdminUsersTable';
import { Button, Card, PageLayout } from '@/components/ui';

export const dynamic = 'force-dynamic';

function usd(n: number): string {
  return n.toLocaleString(undefined, { style: 'currency', currency: 'USD' });
}

function OverviewStat({
  id,
  label,
  value,
  trend,
}: {
  id: string;
  label: string;
  value: string | number;
  trend?: string;
}): ReactElement {
  return (
    <Card className="flex flex-col gap-1" data-testid={`admin-stat-${id}`}>
      <span className="text-caption text-[var(--color-text-secondary)]">{label}</span>
      <span className="text-heading font-display font-bold">{value}</span>
      {trend ? <span className="text-caption text-[var(--color-text-tertiary)]">{trend}</span> : null}
    </Card>
  );
}

function ActivityStat({
  id,
  label,
  current,
  previous,
}: {
  id: string;
  label: string;
  current: number;
  previous: number;
}): ReactElement {
  const t = useTranslations('AdminPage');
  return <OverviewStat id={id} label={label} value={current} trend={t('weekBefore', { previous })} />;
}

function WeeklyActivityTable({ series }: { series: PlatformActivity['weeklySeries'] }): ReactElement {
  const t = useTranslations('AdminPage');
  return (
    <Card className="overflow-x-auto" data-testid="admin-activity-weekly">
      <table className="w-full text-left text-body">
        <thead>
          <tr className="border-b border-[var(--color-divider)] text-caption text-[var(--color-text-secondary)]">
            <th className="py-2 pr-2 font-semibold">{t('weekOf')}</th>
            <th className="py-2 pr-2 font-semibold">{t('signups')}</th>
            <th className="py-2 pr-2 font-semibold">{t('showsColumn')}</th>
            <th className="py-2 font-semibold">{t('joins')}</th>
          </tr>
        </thead>
        <tbody>
          {series.map((week) => (
            <tr key={week.weekStart} className="border-b border-[var(--color-divider)] last:border-0">
              <td className="py-2 pr-2 text-[var(--color-text-secondary)]">{week.weekStart}</td>
              <td className="py-2 pr-2">{week.signUps}</td>
              <td className="py-2 pr-2">{week.showsHosted}</td>
              <td className="py-2">{week.listenerJoins}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function LocaleStatsTable({ rows }: { rows: LocaleStatsRow[] }): ReactElement {
  const t = useTranslations('AdminPage');
  const tLang = useTranslations('LanguageSwitcher');
  const LOCALE_LABEL: Record<string, string> = { en: tLang('english'), ja: tLang('japanese') };
  return (
    <Card className="overflow-x-auto" data-testid="admin-locale-stats">
      <table className="w-full text-left text-body">
        <thead>
          <tr className="border-b border-[var(--color-divider)] text-caption text-[var(--color-text-secondary)]">
            <th className="py-2 pr-2 font-semibold">{t('localeColumn')}</th>
            <th className="py-2 pr-2 font-semibold">{t('localeUsersColumn')}</th>
            <th className="py-2 font-semibold">{t('localeHoursColumn')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.locale}
              className="border-b border-[var(--color-divider)] last:border-0"
              data-testid={`admin-locale-stats-row-${row.locale}`}
            >
              <td className="py-2 pr-2 text-[var(--color-text-secondary)]">{LOCALE_LABEL[row.locale] ?? row.locale}</td>
              <td className="py-2 pr-2">{row.users}</td>
              <td className="py-2">{formatHours(row.hoursListened)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function ModerationLogTable({ rows, filtered }: { rows: ModerationActionRow[]; filtered: boolean }): ReactElement {
  const t = useTranslations('AdminPage');
  const actionLabel = (action: string): string => {
    if (action === 'ban') return t('modActionBan');
    if (action === 'unban') return t('modActionUnban');
    if (action === 'kick') return t('modActionKick');
    return action;
  };
  if (rows.length === 0) {
    return (
      <p className="text-body text-[var(--color-text-secondary)]" data-testid="admin-moderation-log-empty">
        {filtered ? t('moderationLogEmptyFiltered') : t('moderationLogEmpty')}
      </p>
    );
  }
  return (
    <Card className="overflow-x-auto" data-testid="admin-moderation-log">
      <table className="w-full text-left text-body">
        <thead>
          <tr className="border-b border-[var(--color-divider)] text-caption text-[var(--color-text-secondary)]">
            <th className="py-2 pr-2 font-semibold">{t('modLogTimeCol')}</th>
            <th className="py-2 pr-2 font-semibold">{t('modLogActorCol')}</th>
            <th className="py-2 pr-2 font-semibold">{t('modLogActionCol')}</th>
            <th className="py-2 pr-2 font-semibold">{t('modLogTargetCol')}</th>
            <th className="py-2 font-semibold">{t('modLogReasonCol')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.id}
              className="border-b border-[var(--color-divider)] last:border-0"
              data-testid={`admin-moderation-row-${row.id}`}
            >
              <td className="py-2 pr-2 text-[var(--color-text-secondary)]">{formatUtcDateTime(row.createdAt)}</td>
              <td className="py-2 pr-2">{row.actorHandle ? `@${row.actorHandle}` : row.actorDid}</td>
              <td className="py-2 pr-2">{actionLabel(row.action)}</td>
              <td className="py-2 pr-2">{row.targetHandle ? `@${row.targetHandle}` : row.targetDid}</td>
              <td className="py-2">{row.reason ?? t('modLogNoReason')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

const MODERATION_ACTIONS: readonly ModerationActionType[] = ['ban', 'unban', 'kick'];

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[]; modAction?: string | string[] }>;
}): Promise<ReactElement> {
  const t = await getTranslations('AdminPage');
  const user = await getCurrentUser();
  if (!canModerate(user)) notFound();
  const admin = isAdmin(user);
  const params = await searchParams;
  const rawQ = params.q;
  const q = (Array.isArray(rawQ) ? rawQ[0] : rawQ)?.trim() ?? '';
  const rawModAction = (Array.isArray(params.modAction) ? params.modAction[0] : params.modAction)?.trim();
  const modAction = MODERATION_ACTIONS.includes(rawModAction as ModerationActionType)
    ? (rawModAction as ModerationActionType)
    : undefined;
  const now = new Date();

  const userStatsByDidPromise = getUserStatsForAdmin(now);
  // A query searches every account (up to listUsersForAdmin's own 500-row
  // cap), not just the 100-row default list — it would otherwise miss an
  // account past the 100th newest match (issue #556 review).
  const usersPromise = listUsersForAdmin(q ? 500 : 100, q || undefined);
  const moderationLogPromise = listModerationActions(100, modAction);
  const adminDataPromise = admin
    ? Promise.all([
        getPlatformOverview(),
        getPlatformActivity(),
        Promise.all(
          STATS_WINDOWS.map(async (w) => {
            const [hosting, listening, totals] = await Promise.all([
              getHostingLeaderboard(w, now),
              getListeningLeaderboard(w, now),
              getPlatformStatsTotals(w, now),
            ]);
            return [w, { hosting, listening, totals }] as const;
          })
        ),
        userStatsByDidPromise.then((statsByDid) => getLocaleStats(statsByDid)),
        estimateMonthlyCosts(now),
      ])
    : Promise.resolve(null);

  const [users, userStatsByDid, moderationLog, adminData] = await Promise.all([
    usersPromise,
    userStatsByDidPromise,
    moderationLogPromise,
    adminDataPromise,
  ]);
  const [overview, activity, windowStats, localeStats, costEstimate] = adminData ?? [null, null, null, null, null];
  const statsByWindow = windowStats
    ? (Object.fromEntries(
        windowStats.map(([w, stats]) => [
          w,
          {
            hosting: stats.hosting.map((r) => ({ ...r, bannedAt: r.bannedAt ? r.bannedAt.toISOString() : null })),
            listening: stats.listening.map((r) => ({ ...r, bannedAt: r.bannedAt ? r.bannedAt.toISOString() : null })),
            totals: stats.totals,
          },
        ])
      ) as unknown as Record<StatsWindow, WindowedStats>)
    : null;

  const userStatsRows: AdminUserStatsView[] = await Promise.all(
    users.map(async (row) => {
      const stats = userStatsByDid.get(row.did);
      let plan: EffectivePlan = 'free';
      let planSource: PlanSource = 'free';
      // Gift/limits are commerce data withheld from a moderator (issue #459)
      // — these stay null in that render rather than reaching the browser.
      let maxListeners: number | null = null;
      let maxShowMinutes: number | null = null;
      let limitsUntil: string | null = null;
      let giftPlan: string | null = null;
      let giftPlanUntil: string | null = null;
      let effectiveMaxListeners: number | null = null;
      let effectiveMaxShowMinutes: number | null = null;
      // Plan resolution is admin-only data (it drives the gift/limits
      // controls below) — skip the subscription lookup for a moderator's
      // render rather than pay for it on every row with nothing to show.
      if (admin) {
        maxListeners = row.maxListeners;
        maxShowMinutes = row.maxShowMinutes;
        limitsUntil = row.limitsUntil ? row.limitsUntil.toISOString() : null;
        giftPlan = row.giftPlan;
        giftPlanUntil = row.giftPlanUntil ? row.giftPlanUntil.toISOString() : null;
        const subscriptionPlan = await subscriptionPlanFor(row.did);
        const resolved = resolvePlan(
          row.did,
          { handle: row.handle, giftPlan: row.giftPlan, giftPlanUntil: row.giftPlanUntil },
          subscriptionPlan,
          now
        );
        plan = resolved.plan;
        planSource = resolved.source;
        const effective = effectiveShowLimits(
          resolved.plan,
          { maxListeners: row.maxListeners, maxShowMinutes: row.maxShowMinutes, limitsUntil: row.limitsUntil },
          now
        );
        effectiveMaxListeners = effective.maxListeners;
        effectiveMaxShowMinutes = effective.maxShowMinutes;
      }
      return {
        did: row.did,
        handle: row.handle,
        displayName: row.displayName,
        createdAt: row.createdAt.toISOString(),
        bannedAt: row.bannedAt ? row.bannedAt.toISOString() : null,
        banReason: row.banReason,
        hoursHosted: stats?.hoursHosted ?? 0,
        hoursGuested: stats?.hoursGuested ?? 0,
        hoursListened: stats?.hoursListened ?? 0,
        showsHosted: stats?.showsHosted ?? 0,
        lastActiveAt: stats?.lastActiveAt ? stats.lastActiveAt.toISOString() : null,
        maxListeners,
        maxShowMinutes,
        limitsUntil,
        giftPlan,
        giftPlanUntil,
        plan,
        planSource,
        effectiveMaxListeners,
        effectiveMaxShowMinutes,
        // A moderator cannot act on an admin or another moderator — the
        // route enforces this independently (src/app/api/admin/users/route.ts).
        canAct: admin || !isProtectedTarget(row.did),
      };
    })
  );
  // ADMIN_DIDS, FEEDBACK_ADMIN_DIDS and REPORT_ADMIN_DIDS are separate
  // allowlists (docs/DEPLOY.md says they're kept in sync, but nothing
  // enforces it) — link only to what this admin can actually open, so a
  // platform admin without feedback/report access never hits a 404.
  // Feedback is admin-only regardless (issue #459): it carries emails and
  // free-text written to the owner, not to a moderator. Reports widen to
  // any admin or moderator, since a moderator needs the queue to judge a ban.
  // Mentions is gated the same as Feedback (issue #672: it reuses
  // isFeedbackAdmin rather than its own allowlist). Usage (issue #727) is
  // admin-only, not a moderator: it's the same gift/plan data this page
  // withholds from a moderator's own row rendering above.
  const canSeeFeedback = admin && isFeedbackAdmin(user);
  const canSeeReports = isReportAdmin(user) || canModerate(user);
  const canSeeMentions = admin && isFeedbackAdmin(user);
  const canSeeUsage = admin;

  return (
    <>
      <SiteHeader />
      <PageLayout>
        <header>
          <h1 className="text-display font-bold tracking-tight">{t('dashboardTitle')}</h1>
          {overview ? (
            <p className="mt-1 text-label text-[var(--color-text-secondary)]">
              {t('runningBuild', { buildId: overview.buildId ?? 'unknown' })}
            </p>
          ) : null}
          {canSeeFeedback || canSeeReports || canSeeMentions || canSeeUsage ? (
            <nav className="mt-3 flex flex-wrap gap-3" data-testid="admin-nav">
              {canSeeFeedback ? (
                <Button href="/admin/feedback" variant="secondary" size="sm" data-testid="admin-nav-feedback">
                  {t('feedback')}
                </Button>
              ) : null}
              {canSeeReports ? (
                <Button href="/admin/reports" variant="secondary" size="sm" data-testid="admin-nav-reports">
                  {t('reports')}
                </Button>
              ) : null}
              {canSeeMentions ? (
                <Button href="/admin/mentions" variant="secondary" size="sm" data-testid="admin-nav-mentions">
                  {t('mentions')}
                </Button>
              ) : null}
              {canSeeUsage ? (
                <Button href="/admin/usage" variant="secondary" size="sm" data-testid="admin-nav-usage">
                  {t('usage')}
                </Button>
              ) : null}
            </nav>
          ) : null}
        </header>
        {overview ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5" data-testid="admin-overview">
            <OverviewStat id="users" label={t('statUsers')} value={overview.totalUsers} />
            <OverviewStat id="banned" label={t('statBanned')} value={overview.bannedUsers} />
            <OverviewStat id="shows" label={t('statShows')} value={overview.totalShows} />
            <OverviewStat id="live-now" label={t('statLiveNow')} value={overview.liveNow} />
            <OverviewStat id="live-shows-run" label={t('statLiveShowsRun')} value={overview.totalSessions} />
          </div>
        ) : null}
        {admin && costEstimate ? (
          <section className="flex flex-col gap-3" data-testid="admin-costs">
            <h2 className="text-title font-display font-bold">{t('costsHeading')}</h2>
            <Card className="overflow-x-auto" data-testid="admin-costs-card">
              <table className="w-full text-left text-body">
                <thead>
                  <tr className="border-b border-[var(--color-divider)] text-caption text-[var(--color-text-secondary)]">
                    <th className="py-2 pr-2 font-semibold">{t('costsItemCol')}</th>
                    <th className="py-2 pr-2 font-semibold">{t('costsMtdCol')}</th>
                    <th className="py-2 font-semibold">{t('costsProjectedCol')}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-[var(--color-divider)]" data-testid="admin-costs-row-livekit">
                    <td className="py-2 pr-2">
                      {t('costsLiveKit')}{' '}
                      <span className="text-caption text-[var(--color-text-secondary)]">
                        ({LIVEKIT_PLANS[costEstimate.liveKit.cheapestPlan].label})
                      </span>
                    </td>
                    <td className="py-2 pr-2">{usd(costEstimate.liveKit.cheapestUsd)}</td>
                    <td className="py-2">{usd(costEstimate.liveKit.projectedUsd)}</td>
                  </tr>
                  <tr className="border-b border-[var(--color-divider)]" data-testid="admin-costs-row-cloudflare">
                    <td className="py-2 pr-2">{t('costsCloudflare')}</td>
                    <td className="py-2 pr-2">{usd(costEstimate.cloudflare.totalUsd)}</td>
                    <td className="py-2">{usd(costEstimate.cloudflare.projectedUsd)}</td>
                  </tr>
                  <tr className="border-b border-[var(--color-divider)]" data-testid="admin-costs-row-revenue">
                    <td className="py-2 pr-2">{t('costsRevenue')}</td>
                    <td className="py-2 pr-2">{usd(costEstimate.revenueUsd)}</td>
                    <td className="py-2">—</td>
                  </tr>
                  <tr data-testid="admin-costs-row-listener-hours">
                    <td className="py-2 pr-2">{t('costsListenerHours')}</td>
                    <td className="py-2 pr-2">{formatHours(costEstimate.listenerHours)}</td>
                    <td className="py-2">—</td>
                  </tr>
                </tbody>
              </table>
              <p className="mt-2 text-caption text-[var(--color-text-secondary)]" data-testid="admin-costs-disclaimer">
                {t('costsDisclaimer')}
              </p>
            </Card>
          </section>
        ) : null}
        {activity ? (
          <section className="flex flex-col gap-3">
            <h2 className="text-title font-display font-bold">{t('activity')}</h2>
            <p className="text-caption text-[var(--color-text-secondary)]">
              {t('activitySubtitle')}
            </p>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4" data-testid="admin-activity-overview">
              <ActivityStat
                id="new-sign-ups"
                label={t('statNewSignUps')}
                current={activity.signUps.current}
                previous={activity.signUps.previous}
              />
              <ActivityStat
                id="shows-hosted"
                label={t('statShowsHosted')}
                current={activity.showsHosted.current}
                previous={activity.showsHosted.previous}
              />
              <ActivityStat
                id="hours-hosted"
                label={t('statHoursHosted')}
                current={activity.hoursHosted.current}
                previous={activity.hoursHosted.previous}
              />
              <ActivityStat
                id="listener-joins"
                label={t('statListenerJoins')}
                current={activity.listenerJoins.current}
                previous={activity.listenerJoins.previous}
              />
              <ActivityStat
                id="signed-in-listeners"
                label={t('statSignedInListeners')}
                current={activity.distinctListeners.current}
                previous={activity.distinctListeners.previous}
              />
              <ActivityStat
                id="peak-concurrent-listeners"
                label={t('statPeakConcurrentListeners')}
                current={activity.peakConcurrentListeners.current}
                previous={activity.peakConcurrentListeners.previous}
              />
              <ActivityStat
                id="reactions"
                label={t('statReactions')}
                current={activity.reactions.current}
                previous={activity.reactions.previous}
              />
              <ActivityStat id="likes" label={t('statLikes')} current={activity.likes.current} previous={activity.likes.previous} />
            </div>
            <WeeklyActivityTable series={activity.weeklySeries} />
          </section>
        ) : null}
        {statsByWindow ? <AdminStatsPanel windows={statsByWindow} /> : null}
        {localeStats ? (
          <section className="flex flex-col gap-3">
            <h2 className="text-title font-display font-bold">{t('localeHeading')}</h2>
            <LocaleStatsTable rows={localeStats} />
          </section>
        ) : null}
        <section className="flex flex-col gap-3">
          <h2 className="text-title font-display font-bold">{t('usersHeading')}</h2>
          <form action="/admin" method="GET" className="flex gap-2" data-testid="admin-users-search">
            {modAction ? <input type="hidden" name="modAction" value={modAction} /> : null}
            <input
              type="search"
              name="q"
              defaultValue={q}
              placeholder={t('searchPlaceholder')}
              aria-label={t('searchLabel')}
              data-testid="admin-users-search-input"
              className="h-11 min-h-touch w-full max-w-sm rounded-sm border border-[var(--color-border-strong)] bg-[var(--color-bg)] px-3 text-body text-[var(--color-text)] placeholder-[var(--color-text-tertiary)] focus:border-[var(--color-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--color-accent)]"
            />
            <Button type="submit" variant="secondary" size="md" data-testid="admin-users-search-submit">
              {t('searchButton')}
            </Button>
            {q ? (
              <Button href="/admin" variant="ghost" size="md" data-testid="admin-users-search-clear">
                {t('clearSearch')}
              </Button>
            ) : null}
          </form>
          {q ? (
            <p className="text-caption text-[var(--color-text-secondary)]" data-testid="admin-users-search-summary">
              {t('searchResultsCount', { count: users.length, query: q })}
            </p>
          ) : null}
          {users.length === 0 ? (
            <p className="text-body text-[var(--color-text-secondary)]" data-testid="admin-users-empty">
              {q ? t('noSearchResults', { query: q }) : t('noUsersYet')}
            </p>
          ) : (
            <AdminUsersTable users={userStatsRows} isAdminView={admin} />
          )}
        </section>
        <section className="flex flex-col gap-3">
          <h2 className="text-title font-display font-bold">{t('moderationLogHeading')}</h2>
          <form
            action="/admin"
            method="GET"
            className="flex flex-wrap items-center gap-2"
            data-testid="admin-moderation-filter"
          >
            {q ? <input type="hidden" name="q" value={q} /> : null}
            <label
              htmlFor="admin-moderation-filter-select"
              className="text-caption text-[var(--color-text-secondary)]"
            >
              {t('modLogFilterLabel')}
            </label>
            <select
              id="admin-moderation-filter-select"
              name="modAction"
              defaultValue={modAction ?? ''}
              data-testid="admin-moderation-filter-select"
              className="h-11 min-h-touch rounded-sm border border-[var(--color-border-strong)] bg-[var(--color-bg)] px-3 text-body text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--color-accent)]"
            >
              <option value="">{t('modLogFilterAll')}</option>
              <option value="ban">{t('modActionBan')}</option>
              <option value="unban">{t('modActionUnban')}</option>
              <option value="kick">{t('modActionKick')}</option>
            </select>
            <Button type="submit" variant="secondary" size="md" data-testid="admin-moderation-filter-submit">
              {t('modLogFilterSubmit')}
            </Button>
          </form>
          <ModerationLogTable rows={moderationLog} filtered={modAction !== undefined} />
        </section>
      </PageLayout>
    </>
  );
}
