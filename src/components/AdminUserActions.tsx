'use client';

import { useCallback, useState } from 'react';
import type { FormEvent, ReactElement } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui';
import { DEFAULT_MAX_LISTENERS, DEFAULT_MAX_SHOW_MINUTES } from '@/lib/show-limits';
import { GIFTABLE_PLANS, PLAN_DISPLAY_NAMES, type Plan } from '@/lib/plans';

export interface AdminUserActionsProps {
  did: string;
  bannedAt: string | null;
  /** Show-limit override (issue #476). Null fields mean "use the default". */
  maxListeners: number | null;
  maxShowMinutes: number | null;
  limitsUntil: string | null;
  /** What's actually enforced once the override is merged with the plan's
   * own limits (issue #478, src/lib/show-limits.ts#effectiveShowLimits) —
   * can differ from the raw override above when it's below the plan's
   * baseline, since an override only ever raises a limit, never lowers one. */
  effectiveMaxListeners: number | null;
  effectiveMaxShowMinutes: number | null;
  /** Gifted plan (issue #478). Null means no gift. */
  giftPlan: string | null;
  giftPlanUntil: string | null;
  /** True for an admin viewer; false for a moderator (issue #459), who gets
   * no show-limit or plan gifting — commerce, not moderation. Defaults to
   * true so every existing (admin-only) caller is unaffected. */
  isAdminView?: boolean;
  /** False when the viewer is a moderator and this row is an admin or
   * another moderator: the route itself enforces this (issue #459's
   * design), so this only hides the buttons rather than being the only
   * guard. Defaults to true. */
  canAct?: boolean;
}

interface ActionResponse {
  ok?: boolean;
  error?: string;
  message?: string;
}

type Action = 'ban' | 'unban' | 'kick' | 'set-limits' | 'clear-limits' | 'gift-plan' | 'clear-plan';

const INPUT_CLASSES =
  'min-h-touch w-24 rounded-sm border border-[var(--color-border-strong)] bg-[var(--color-bg)] px-2 py-1 text-body text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none';

export function AdminUserActions({
  did,
  bannedAt,
  maxListeners,
  maxShowMinutes,
  limitsUntil,
  effectiveMaxListeners,
  effectiveMaxShowMinutes,
  giftPlan,
  giftPlanUntil,
  isAdminView = true,
  canAct = true,
}: AdminUserActionsProps): ReactElement {
  const t = useTranslations('AdminUserActions');
  const [pending, setPending] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [giftOpen, setGiftOpen] = useState(false);
  const [listenersInput, setListenersInput] = useState(String(maxListeners ?? ''));
  const [minutesInput, setMinutesInput] = useState(String(maxShowMinutes ?? ''));
  const [untilInput, setUntilInput] = useState(limitsUntil ? limitsUntil.slice(0, 10) : '');
  const [planOpen, setPlanOpen] = useState(false);
  const [planInput, setPlanInput] = useState<Plan>((giftPlan as Plan | null) ?? GIFTABLE_PLANS[0]);
  const [planUntilInput, setPlanUntilInput] = useState(giftPlanUntil ? giftPlanUntil.slice(0, 10) : '');
  const banned = bannedAt !== null;
  const hasOverride = maxListeners !== null || maxShowMinutes !== null || limitsUntil !== null;
  const hasGiftPlan = giftPlan !== null;
  const belowPlanBaseline =
    (maxListeners !== null && effectiveMaxListeners !== maxListeners) ||
    (maxShowMinutes !== null && effectiveMaxShowMinutes !== maxShowMinutes);

  const act = useCallback(
    async (action: Action, body: Record<string, unknown> = {}) => {
      if (pending) return;
      if (action === 'ban' && !window.confirm(t('banConfirm'))) {
        return;
      }
      const reason = action === 'ban' ? (window.prompt(t('banReasonPrompt')) ?? undefined) : undefined;
      setPending(action);
      setError(null);
      try {
        const res = await fetch('/api/admin/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ did, action, reason, ...body }),
        });
        if (res.ok) {
          window.location.reload();
          return;
        }
        const resBody = (await res.json().catch(() => ({}))) as ActionResponse;
        setError(resBody.message || resBody.error || `HTTP ${res.status}`);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('actionFailed'));
      } finally {
        setPending(null);
      }
    },
    [did, pending, t]
  );

  const submitGift = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      const maxListenersValue = listenersInput.trim() ? Number(listenersInput) : null;
      const maxShowMinutesValue = minutesInput.trim() ? Number(minutesInput) : null;
      const limitsUntilValue = untilInput ? new Date(`${untilInput}T00:00:00.000Z`).toISOString() : null;
      void act('set-limits', {
        maxListeners: maxListenersValue,
        maxShowMinutes: maxShowMinutesValue,
        limitsUntil: limitsUntilValue,
      });
    },
    [act, listenersInput, minutesInput, untilInput]
  );

  const submitPlanGift = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      const giftPlanUntilValue = planUntilInput ? new Date(`${planUntilInput}T00:00:00.000Z`).toISOString() : null;
      void act('gift-plan', { plan: planInput, giftPlanUntil: giftPlanUntilValue });
    },
    [act, planInput, planUntilInput]
  );

  return (
    <div className="flex flex-col gap-2" data-testid={`admin-user-actions-${did}`}>
      <div className="flex flex-wrap gap-2">
        {canAct ? (
          <>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void act('kick')}
              disabled={pending !== null}
              data-testid={`admin-kick-${did}`}
            >
              {pending === 'kick' ? t('kicking') : t('kick')}
            </Button>
            {banned ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void act('unban')}
                disabled={pending !== null}
                data-testid={`admin-unban-${did}`}
              >
                {pending === 'unban' ? t('unbanning') : t('unban')}
              </Button>
            ) : (
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={() => void act('ban')}
                disabled={pending !== null}
                data-testid={`admin-ban-${did}`}
              >
                {pending === 'ban' ? t('banning') : t('ban')}
              </Button>
            )}
          </>
        ) : null}
        {isAdminView ? (
          <>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setGiftOpen((open) => !open)}
              data-testid={`admin-gift-limits-toggle-${did}`}
            >
              {hasOverride ? t('editLimits') : t('giftLimitsCta')}
            </Button>
            {hasOverride ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void act('clear-limits')}
                disabled={pending !== null}
                data-testid={`admin-clear-limits-${did}`}
              >
                {pending === 'clear-limits' ? t('clearing') : t('clearGift')}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setPlanOpen((open) => !open)}
              data-testid={`admin-gift-plan-toggle-${did}`}
            >
              {hasGiftPlan ? t('editPlanGift') : t('giftPlanCta')}
            </Button>
            {hasGiftPlan ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void act('clear-plan')}
                disabled={pending !== null}
                data-testid={`admin-clear-plan-${did}`}
              >
                {pending === 'clear-plan' ? t('clearing') : t('clearPlan')}
              </Button>
            ) : null}
          </>
        ) : null}
      </div>
      {isAdminView && hasOverride ? (
        <p className="text-caption text-[var(--color-text-secondary)]" data-testid={`admin-limits-current-${did}`}>
          {t('giftedLimits', {
            listeners: maxListeners ?? DEFAULT_MAX_LISTENERS,
            minutes: maxShowMinutes ?? DEFAULT_MAX_SHOW_MINUTES,
          })}{' '}
          {limitsUntil ? t('untilDate', { date: limitsUntil.slice(0, 10) }) : t('noExpiry')}
          {belowPlanBaseline ? (
            <>
              {' — '}
              <strong>
                {t('enforcedLimits', {
                  listeners: effectiveMaxListeners ?? DEFAULT_MAX_LISTENERS,
                  minutes: effectiveMaxShowMinutes ?? DEFAULT_MAX_SHOW_MINUTES,
                })}
              </strong>{' '}
              {t('enforcedNote')}
            </>
          ) : null}
        </p>
      ) : null}
      {isAdminView && hasGiftPlan ? (
        <p className="text-caption text-[var(--color-text-secondary)]" data-testid={`admin-plan-current-${did}`}>
          {t('giftedPlan', { plan: PLAN_DISPLAY_NAMES[giftPlan as Plan] })}{' '}
          {giftPlanUntil ? t('untilDate', { date: giftPlanUntil.slice(0, 10) }) : t('noExpiry')}
        </p>
      ) : null}
      {giftOpen ? (
        <form
          className="flex flex-wrap items-end gap-3 rounded-sm border border-[var(--color-border)] bg-[var(--color-surface)] p-3"
          onSubmit={submitGift}
          data-testid={`admin-gift-limits-form-${did}`}
        >
          <label className="flex flex-col gap-1 text-caption text-[var(--color-text-secondary)]">
            {t('listenersLabel')}
            <input
              type="number"
              min={1}
              className={INPUT_CLASSES}
              value={listenersInput}
              placeholder={String(DEFAULT_MAX_LISTENERS)}
              onChange={(e) => setListenersInput(e.target.value)}
              data-testid={`admin-gift-listeners-${did}`}
            />
          </label>
          <label className="flex flex-col gap-1 text-caption text-[var(--color-text-secondary)]">
            {t('minutesLabel')}
            <input
              type="number"
              min={1}
              className={INPUT_CLASSES}
              value={minutesInput}
              placeholder={String(DEFAULT_MAX_SHOW_MINUTES)}
              onChange={(e) => setMinutesInput(e.target.value)}
              data-testid={`admin-gift-minutes-${did}`}
            />
          </label>
          <label className="flex flex-col gap-1 text-caption text-[var(--color-text-secondary)]">
            {t('untilLabel')} <span className="text-[var(--color-text-tertiary)]">{t('optional')}</span>
            <input
              type="date"
              className={INPUT_CLASSES}
              value={untilInput}
              onChange={(e) => setUntilInput(e.target.value)}
              data-testid={`admin-gift-until-${did}`}
            />
          </label>
          <Button type="submit" variant="primary" size="sm" disabled={pending !== null} data-testid={`admin-gift-save-${did}`}>
            {pending === 'set-limits' ? t('saving') : t('save')}
          </Button>
        </form>
      ) : null}
      {planOpen ? (
        <form
          className="flex flex-wrap items-end gap-3 rounded-sm border border-[var(--color-border)] bg-[var(--color-surface)] p-3"
          onSubmit={submitPlanGift}
          data-testid={`admin-gift-plan-form-${did}`}
        >
          <label className="flex flex-col gap-1 text-caption text-[var(--color-text-secondary)]">
            {t('planLabel')}
            <select
              className={INPUT_CLASSES}
              value={planInput}
              onChange={(e) => setPlanInput(e.target.value as Plan)}
              data-testid={`admin-gift-plan-select-${did}`}
            >
              {GIFTABLE_PLANS.map((plan) => (
                <option key={plan} value={plan}>
                  {PLAN_DISPLAY_NAMES[plan]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-caption text-[var(--color-text-secondary)]">
            {t('untilLabel')} <span className="text-[var(--color-text-tertiary)]">{t('optional')}</span>
            <input
              type="date"
              className={INPUT_CLASSES}
              value={planUntilInput}
              onChange={(e) => setPlanUntilInput(e.target.value)}
              data-testid={`admin-gift-plan-until-${did}`}
            />
          </label>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={pending !== null}
            data-testid={`admin-gift-plan-save-${did}`}
          >
            {pending === 'gift-plan' ? t('saving') : t('save')}
          </Button>
        </form>
      ) : null}
      {error ? (
        <p
          role="alert"
          className="text-caption text-[var(--color-error-text)]"
          data-testid={`admin-user-error-${did}`}
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}

export default AdminUserActions;
