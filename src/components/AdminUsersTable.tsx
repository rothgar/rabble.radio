'use client';

import { useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { useTranslations } from 'next-intl';
import { Card } from '@/components/ui';
import { AdminUserActions } from '@/components/AdminUserActions';
import { formatUtcDateTime } from '@/lib/format';
import { PLAN_DISPLAY_NAMES, type EffectivePlan, type PlanSource } from '@/lib/plans';

export interface AdminUserStatsView {
  did: string;
  handle: string;
  displayName: string | null;
  createdAt: string;
  bannedAt: string | null;
  banReason: string | null;
  hoursHosted: number;
  hoursGuested: number;
  hoursListened: number;
  showsHosted: number;
  lastActiveAt: string | null;
  /** Show-limit override (issue #476). Null fields mean "use the default". */
  maxListeners: number | null;
  maxShowMinutes: number | null;
  limitsUntil: string | null;
  /** Gifted plan (issue #478). Null fields mean no gift. */
  giftPlan: string | null;
  giftPlanUntil: string | null;
  /** This user's resolved plan and where it comes from (issue #478). */
  plan: EffectivePlan;
  planSource: PlanSource;
  /** The plan's limits merged with the #476 override — what's actually
   * enforced, which can differ from the raw `maxListeners`/`maxShowMinutes`
   * above when the override is below the plan's own baseline. */
  effectiveMaxListeners: number | null;
  effectiveMaxShowMinutes: number | null;
  /** False when the viewer is a moderator and this row is an admin or
   * another moderator (issue #459) — hides the kick/ban/unban buttons; the
   * route enforces the same rule independently. */
  canAct: boolean;
}

type SortKey = 'createdAt' | 'hoursHosted' | 'hoursGuested' | 'hoursListened' | 'showsHosted' | 'lastActiveAt';

const COLUMNS: { key: SortKey; labelKey: string }[] = [
  { key: 'hoursHosted', labelKey: 'hoursHosted' },
  { key: 'hoursGuested', labelKey: 'hoursGuested' },
  { key: 'hoursListened', labelKey: 'hoursListened' },
  { key: 'showsHosted', labelKey: 'showsHosted' },
  { key: 'lastActiveAt', labelKey: 'lastActiveCol' },
  { key: 'createdAt', labelKey: 'joinedCol' },
];

function hours(n: number): string {
  return `${n.toLocaleString(undefined, { maximumFractionDigits: 1 })}h`;
}

function planLabel(plan: EffectivePlan, source: PlanSource): string {
  const name = PLAN_DISPLAY_NAMES[plan];
  if (plan === 'admin' || plan === 'free') return name;
  return `${name} (${source})`;
}

function sortValue(u: AdminUserStatsView, key: SortKey): number {
  if (key === 'createdAt') return new Date(u.createdAt).getTime();
  if (key === 'lastActiveAt') return u.lastActiveAt ? new Date(u.lastActiveAt).getTime() : -Infinity;
  return u[key];
}

export interface AdminUsersTableProps {
  users: AdminUserStatsView[];
  /** True for an admin viewer; false for a moderator (issue #459), who sees
   * no Plan column and no show-limit/plan gifting. Defaults to true. */
  isAdminView?: boolean;
}

export function AdminUsersTable({ users, isAdminView = true }: AdminUsersTableProps): ReactElement {
  const t = useTranslations('AdminUsersTable');
  const [sortKey, setSortKey] = useState<SortKey>('createdAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const sorted = useMemo(() => {
    const copy = [...users];
    copy.sort((a, b) => {
      const diff = sortValue(a, sortKey) - sortValue(b, sortKey);
      return sortDir === 'asc' ? diff : -diff;
    });
    return copy;
  }, [users, sortKey, sortDir]);

  const onSort = (key: SortKey) => {
    if (key === sortKey) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir('desc');
    }
  };

  return (
    <div data-testid="admin-users-table-section">
      <div className="hidden overflow-x-auto sm:block">
        <table className="w-full text-left text-body" data-testid="admin-users-table">
          <thead>
            <tr className="border-b border-[var(--color-divider)] text-caption text-[var(--color-text-secondary)]">
              <th className="py-2 pr-2 font-semibold">{t('user')}</th>
              {isAdminView ? <th className="py-2 pr-2 font-semibold">{t('plan')}</th> : null}
              {COLUMNS.map((col) => (
                <th
                  key={col.key}
                  className="py-2 pr-2 font-semibold"
                  aria-sort={sortKey === col.key ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}
                >
                  <button
                    type="button"
                    className="min-h-touch inline-flex items-center gap-1 pressable"
                    onClick={() => onSort(col.key)}
                    data-testid={`admin-users-sort-${col.key}`}
                  >
                    {t(col.labelKey)}
                    {sortKey === col.key ? <span aria-hidden>{sortDir === 'asc' ? ' ↑' : ' ↓'}</span> : null}
                  </button>
                </th>
              ))}
              <th className="py-2 font-semibold">{t('actions')}</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((u) => (
              <tr
                key={u.did}
                className="border-b border-[var(--color-divider)] last:border-0"
                data-testid={`admin-user-row-${u.did}`}
              >
                <td className="py-2 pr-2">
                  <div className="flex flex-col">
                    <span className="font-semibold text-[var(--color-text)]">
                      {u.handle ? `@${u.handle}` : u.did}
                    </span>
                    {u.bannedAt ? (
                      <span className="w-fit rounded-full bg-[var(--color-error-muted)] px-2 py-0.5 text-caption font-semibold text-[var(--color-error-text)]">
                        {t('banned')}
                      </span>
                    ) : null}
                  </div>
                </td>
                {isAdminView ? (
                  <td className="py-2 pr-2" data-testid={`admin-user-plan-${u.did}`}>
                    {planLabel(u.plan, u.planSource)}
                  </td>
                ) : null}
                <td className="py-2 pr-2">{hours(u.hoursHosted)}</td>
                <td className="py-2 pr-2">{hours(u.hoursGuested)}</td>
                <td className="py-2 pr-2">{hours(u.hoursListened)}</td>
                <td className="py-2 pr-2">{u.showsHosted}</td>
                <td className="py-2 pr-2">{u.lastActiveAt ? formatUtcDateTime(new Date(u.lastActiveAt)) : t('never')}</td>
                <td className="py-2 pr-2">{formatUtcDateTime(new Date(u.createdAt))}</td>
                <td className="py-2">
                  <AdminUserActions
                    did={u.did}
                    bannedAt={u.bannedAt}
                    maxListeners={u.maxListeners}
                    maxShowMinutes={u.maxShowMinutes}
                    limitsUntil={u.limitsUntil}
                    effectiveMaxListeners={u.effectiveMaxListeners}
                    effectiveMaxShowMinutes={u.effectiveMaxShowMinutes}
                    giftPlan={u.giftPlan}
                    giftPlanUntil={u.giftPlanUntil}
                    isAdminView={isAdminView}
                    canAct={u.canAct}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="flex flex-col gap-3 sm:hidden" data-testid="admin-users-list">
        {sorted.map((u) => (
          <li key={u.did}>
            <Card
              className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
              data-testid={`admin-user-${u.did}`}
            >
              <div className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-[var(--color-text)]">
                    {u.handle ? `@${u.handle}` : u.did}
                  </span>
                  {u.bannedAt ? (
                    <span className="rounded-full bg-[var(--color-error-muted)] px-2 py-0.5 text-caption font-semibold text-[var(--color-error-text)]">
                      {t('banned')}
                    </span>
                  ) : null}
                </div>
                <span className="break-all text-caption text-[var(--color-text-tertiary)]">{u.did}</span>
                {isAdminView ? (
                  <span className="text-caption text-[var(--color-text-secondary)]" data-testid={`admin-user-plan-${u.did}`}>
                    {planLabel(u.plan, u.planSource)}
                  </span>
                ) : null}
                <span className="text-caption text-[var(--color-text-secondary)]">
                  {t('joinedDate', { date: formatUtcDateTime(new Date(u.createdAt)) })}
                </span>
                {u.bannedAt && u.banReason ? (
                  <span className="text-caption text-[var(--color-text-secondary)]">
                    {t('banReasonLabel', { reason: u.banReason })}
                  </span>
                ) : null}
                <dl className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-caption text-[var(--color-text-secondary)]">
                  <div className="flex justify-between gap-2">
                    <dt>{t('hosted')}</dt>
                    <dd>{hours(u.hoursHosted)}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt>{t('onStage')}</dt>
                    <dd>{hours(u.hoursGuested)}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt>{t('listened')}</dt>
                    <dd>{hours(u.hoursListened)}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt>{t('showsHosted')}</dt>
                    <dd>{u.showsHosted}</dd>
                  </div>
                </dl>
                <span className="text-caption text-[var(--color-text-tertiary)]">
                  {t('lastActiveValue', {
                    value: u.lastActiveAt ? formatUtcDateTime(new Date(u.lastActiveAt)) : t('never'),
                  })}
                </span>
              </div>
              <AdminUserActions
                did={u.did}
                bannedAt={u.bannedAt}
                maxListeners={u.maxListeners}
                maxShowMinutes={u.maxShowMinutes}
                limitsUntil={u.limitsUntil}
                effectiveMaxListeners={u.effectiveMaxListeners}
                effectiveMaxShowMinutes={u.effectiveMaxShowMinutes}
                giftPlan={u.giftPlan}
                giftPlanUntil={u.giftPlanUntil}
                isAdminView={isAdminView}
                canAct={u.canAct}
              />
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default AdminUsersTable;
