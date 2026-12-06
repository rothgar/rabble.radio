'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { MagnifyingGlass, UserPlus } from '@phosphor-icons/react';
import { useTranslations } from 'next-intl';
import { PlanRing } from '@/components/ui';
import type { AudienceMember } from '@/components/AudienceBubbles';

export interface StageInviteEntryProps {
  audience: AudienceMember[];
  invitedSet: Set<string>;
  onInvite: (identity: string) => void;
}

function initialsFor(name: string): string {
  const trimmed = (name || '').trim();
  if (!trimmed) return '??';
  return trimmed.slice(0, 2).toUpperCase();
}

/**
 * Pseudo-host tile in the on-stage grid (issue #616): lets the host search
 * the audience and invite someone to the stage without scrolling down to
 * the Listening section. Hosts only; the caller hides it once the stage
 * reaches the plan's cap (the Listening section's own Invite buttons stay,
 * disabled, so this tile disappearing rather than disabling doesn't lose
 * any capability).
 *
 * A full-screen dialog rather than a tile-anchored popover: the on-stage
 * grid is two columns on a phone (speakers-grid, 360-430px), so a popover
 * wide enough for a search box would overflow the viewport from either
 * column (see TipHostButton for the same dialog shape).
 */
export function StageInviteEntry({
  audience,
  invitedSet,
  onInvite,
}: StageInviteEntryProps): ReactElement {
  const t = useTranslations('StageInviteEntry');
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  const close = (): void => setOpen(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
  }, [open]);

  const candidates = useMemo(
    () => audience.filter((m) => !invitedSet.has(m.identity)),
    [audience, invitedSet]
  );
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter(
      (m) => m.name.toLowerCase().includes(q) || (m.handle ?? '').toLowerCase().includes(q)
    );
  }, [candidates, query]);

  return (
    <div
      className="relative flex min-w-0 flex-col items-center gap-3 rounded-[var(--radius-md)] border border-dashed border-[var(--color-border)] bg-[var(--color-surface-translucent)] p-3 sm:p-4"
      data-testid="stage-invite-entry"
    >
      {/* The well the speakers beside it reserve (issue #585), holding no
          ring: the stage grid's tiles are columns, so what lines up is the
          top of each circle. This tile sat 4px above the speakers before
          the ring existed; reserving the same space squares it. */}
      <PlanRing badge={null} reserve={3}>
        <button
          type="button"
          onClick={() => {
            setQuery('');
            setOpen(true);
          }}
          aria-haspopup="dialog"
          aria-label={t('inviteToStage')}
          className="flex h-16 w-16 items-center justify-center rounded-full border border-dashed border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] sm:h-20 sm:w-20"
          data-testid="stage-invite-trigger"
        >
          <UserPlus size={24} weight="bold" />
        </button>
      </PlanRing>
      <span className="truncate text-sm font-medium text-[var(--color-text)]">{t('invite')}</span>
      {open
        ? createPortal(
            <div
              className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--color-scrim)] p-4 sm:items-center"
              role="presentation"
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) close();
              }}
              data-testid="stage-invite-dialog-backdrop"
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="stage-invite-title"
                className="flex w-full max-w-sm flex-col gap-3 rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-surface)] p-5 shadow-xl"
                data-testid="stage-invite-dialog"
              >
                <h2 id="stage-invite-title" className="text-title font-semibold text-[var(--color-text)]">
                  {t('inviteToStage')}
                </h2>
                <div className="relative">
                  <MagnifyingGlass
                    size={16}
                    aria-hidden
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-tertiary)]"
                  />
                  <input
                    ref={inputRef}
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={t('searchPlaceholder')}
                    aria-label={t('searchPlaceholder')}
                    className="h-11 w-full rounded-sm border border-[var(--color-border-strong)] bg-[var(--color-bg)] py-2 pl-10 pr-3 text-body text-[var(--color-text)] placeholder-[var(--color-text-tertiary)] focus:border-[var(--color-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--color-accent)]"
                    data-testid="stage-invite-search"
                  />
                </div>
                {matches.length === 0 ? (
                  <p
                    className="rounded-sm border border-dashed border-[var(--color-divider)] p-3 text-sm text-[var(--color-text-secondary)]"
                    data-testid="stage-invite-empty"
                  >
                    {audience.length === 0
                      ? t('noListeners')
                      : candidates.length === 0
                        ? t('allInvited')
                        : t('noMatches')}
                  </p>
                ) : (
                  <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto" role="none">
                    {matches.map((m) => (
                      <li key={m.identity} role="none">
                        <button
                          type="button"
                          onClick={() => {
                            onInvite(m.identity);
                            close();
                          }}
                          className="flex min-h-touch w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[var(--color-text)] hover:bg-[var(--color-ink-muted)]"
                          data-testid={`stage-invite-option-${m.identity}`}
                        >
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--color-ink)] text-xs font-medium text-[var(--color-text-on-ink)]">
                            {initialsFor(m.name)}
                          </span>
                          <span className="truncate">{m.name}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  );
}

export default StageInviteEntry;
