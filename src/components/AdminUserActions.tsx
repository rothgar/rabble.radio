'use client';

import { useCallback, useState } from 'react';
import type { FormEvent, ReactElement } from 'react';
import { Button } from '@/components/ui';
import { DEFAULT_MAX_LISTENERS, DEFAULT_MAX_SHOW_MINUTES } from '@/lib/show-limits';

export interface AdminUserActionsProps {
  did: string;
  bannedAt: string | null;
  /** Show-limit override (issue #476). Null fields mean "use the default". */
  maxListeners: number | null;
  maxShowMinutes: number | null;
  limitsUntil: string | null;
}

interface ActionResponse {
  ok?: boolean;
  error?: string;
  message?: string;
}

type Action = 'ban' | 'unban' | 'kick' | 'set-limits' | 'clear-limits';

const INPUT_CLASSES =
  'min-h-touch w-24 rounded-sm border border-[var(--color-border-strong)] bg-[var(--color-bg)] px-2 py-1 text-body text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none';

export function AdminUserActions({
  did,
  bannedAt,
  maxListeners,
  maxShowMinutes,
  limitsUntil,
}: AdminUserActionsProps): ReactElement {
  const [pending, setPending] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [giftOpen, setGiftOpen] = useState(false);
  const [listenersInput, setListenersInput] = useState(String(maxListeners ?? ''));
  const [minutesInput, setMinutesInput] = useState(String(maxShowMinutes ?? ''));
  const [untilInput, setUntilInput] = useState(limitsUntil ? limitsUntil.slice(0, 10) : '');
  const banned = bannedAt !== null;
  const hasOverride = maxListeners !== null || maxShowMinutes !== null || limitsUntil !== null;

  const act = useCallback(
    async (action: Action, body: Record<string, unknown> = {}) => {
      if (pending) return;
      if (action === 'ban' && !window.confirm('Ban this account from the platform?')) {
        return;
      }
      const reason = action === 'ban' ? (window.prompt('Reason (optional):') ?? undefined) : undefined;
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
        setError(err instanceof Error ? err.message : 'Action failed.');
      } finally {
        setPending(null);
      }
    },
    [did, pending]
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

  return (
    <div className="flex flex-col gap-2" data-testid={`admin-user-actions-${did}`}>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => void act('kick')}
          disabled={pending !== null}
          data-testid={`admin-kick-${did}`}
        >
          {pending === 'kick' ? 'Kicking…' : 'Kick'}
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
            {pending === 'unban' ? 'Unbanning…' : 'Unban'}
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
            {pending === 'ban' ? 'Banning…' : 'Ban'}
          </Button>
        )}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => setGiftOpen((open) => !open)}
          data-testid={`admin-gift-limits-toggle-${did}`}
        >
          {hasOverride ? 'Edit limits' : 'Gift limits'}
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
            {pending === 'clear-limits' ? 'Clearing…' : 'Clear gift'}
          </Button>
        ) : null}
      </div>
      {hasOverride ? (
        <p className="text-caption text-[var(--color-text-secondary)]" data-testid={`admin-limits-current-${did}`}>
          Gifted: {maxListeners ?? DEFAULT_MAX_LISTENERS} listeners, {maxShowMinutes ?? DEFAULT_MAX_SHOW_MINUTES} min
          {limitsUntil ? ` until ${limitsUntil.slice(0, 10)}` : ' (no expiry)'}
        </p>
      ) : null}
      {giftOpen ? (
        <form
          className="flex flex-wrap items-end gap-3 rounded-sm border border-[var(--color-border)] bg-[var(--color-surface)] p-3"
          onSubmit={submitGift}
          data-testid={`admin-gift-limits-form-${did}`}
        >
          <label className="flex flex-col gap-1 text-caption text-[var(--color-text-secondary)]">
            Listeners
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
            Minutes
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
            Until <span className="text-[var(--color-text-tertiary)]">(optional)</span>
            <input
              type="date"
              className={INPUT_CLASSES}
              value={untilInput}
              onChange={(e) => setUntilInput(e.target.value)}
              data-testid={`admin-gift-until-${did}`}
            />
          </label>
          <Button type="submit" variant="primary" size="sm" disabled={pending !== null} data-testid={`admin-gift-save-${did}`}>
            {pending === 'set-limits' ? 'Saving…' : 'Save'}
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
