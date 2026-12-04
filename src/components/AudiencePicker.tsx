'use client';

// src/components/AudiencePicker.tsx
//
// Who can join a show (issue #331): a 4-way choice mirroring Bluesky's own
// reply-gating options, plus the named allowlist for "People you invite".
// Used by CreateSpaceForm at creation time and ShowAudienceForm in the
// studio. Anonymous listeners are never admitted to a restricted show, and
// a restricted show cannot be scheduled (enforced server-side; this
// component just reflects the choice).
//
// Restricting a show needs a paid plan (src/lib/paid-features.ts). With
// `locked`, the restricted options still show, tagged "Paid"; picking one
// explains that instead of selecting it.

import { useCallback, useState, type ReactElement } from 'react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { HandleInput } from '@/components/HandleInput';
import { PaidTag } from '@/components/PaidTag';
import type { ActorSuggestion } from '@/lib/bluesky-typeahead';

export interface AudienceInvitee {
  did: string;
  handle: string | null;
}

export interface AudiencePickerProps {
  audience: string;
  onAudienceChange: (audience: string) => void;
  invitees: AudienceInvitee[];
  onInviteesChange: (invitees: AudienceInvitee[]) => void;
  disabled?: boolean;
  /** The host has no paid plan: only "Everyone" can be picked. */
  locked?: boolean;
}

export function AudiencePicker({
  audience,
  onAudienceChange,
  invitees,
  onInviteesChange,
  disabled = false,
  locked = false,
}: AudiencePickerProps): ReactElement {
  const t = useTranslations('AudiencePicker');
  const [inviteInput, setInviteInput] = useState('');
  const [lockedNote, setLockedNote] = useState(false);

  const OPTIONS: Array<{ value: string; label: string; hint: string }> = [
    { value: 'public', label: t('everyone'), hint: t('everyoneHint') },
    { value: 'followers', label: t('followers'), hint: t('followersHint') },
    { value: 'following', label: t('following'), hint: t('followingHint') },
    { value: 'invited', label: t('invited'), hint: t('invitedHint') },
  ];

  const addInvitee = useCallback(
    (suggestion: ActorSuggestion) => {
      setInviteInput('');
      if (invitees.some((i) => i.did === suggestion.did)) return;
      onInviteesChange([...invitees, { did: suggestion.did, handle: suggestion.handle }]);
    },
    [invitees, onInviteesChange]
  );

  const removeInvitee = useCallback(
    (did: string) => {
      onInviteesChange(invitees.filter((i) => i.did !== did));
    },
    [invitees, onInviteesChange]
  );

  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-medium text-[var(--color-text)]">{t('whoCanJoin')}</span>
      <div
        className="flex flex-col gap-2"
        role="radiogroup"
        aria-label={t('whoCanJoin')}
        data-testid="audience-picker"
      >
        {OPTIONS.map((opt) => {
          const selected = audience === opt.value;
          const optionLocked = locked && opt.value !== 'public';
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-disabled={optionLocked || undefined}
              disabled={disabled}
              onClick={() => {
                if (optionLocked) {
                  setLockedNote(true);
                  return;
                }
                setLockedNote(false);
                onAudienceChange(opt.value);
              }}
              className={
                'flex min-h-touch min-w-touch flex-col items-start rounded-md border px-3 py-2 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] disabled:opacity-40 ' +
                (selected
                  ? 'border-[var(--color-accent)] bg-[var(--color-accent-muted)]'
                  : 'border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-ink-muted)]')
              }
              data-testid={`audience-option-${opt.value}`}
            >
              <span className="flex items-center gap-2 text-sm font-medium text-[var(--color-text)]">
                {opt.label}
                {optionLocked ? <PaidTag /> : null}
              </span>
              <span className="text-xs text-[var(--color-text-tertiary)]">{opt.hint}</span>
            </button>
          );
        })}
      </div>
      {lockedNote ? (
        <p role="status" className="text-xs text-[var(--color-text-secondary)]" data-testid="audience-locked-note">
          {t('lockedMessage')}{' '}
          <Link href="/plans" className="underline" data-testid="audience-locked-note-plans">
            {t('seePlans')}
          </Link>
        </p>
      ) : null}
      {audience === 'invited' ? (
        <div className="flex flex-col gap-2 pt-1" data-testid="audience-invite-editor">
          <label htmlFor="audience-invite-input" className="text-xs text-[var(--color-text-secondary)]">
            {t('inviteSomeone')}
          </label>
          <HandleInput
            id="audience-invite-input"
            value={inviteInput}
            onChange={setInviteInput}
            onPick={addInvitee}
            disabled={disabled}
            required={false}
            placeholder={t('searchHandle')}
          />
          {invitees.length > 0 ? (
            <ul className="flex flex-wrap gap-2" data-testid="audience-invitee-list">
              {invitees.map((invitee) => (
                <li
                  key={invitee.did}
                  className="flex items-center gap-1 rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] py-1 pl-3 pr-1 text-xs text-[var(--color-text)]"
                  data-testid="audience-invitee"
                >
                  <span>{invitee.handle ? `@${invitee.handle}` : invitee.did}</span>
                  <button
                    type="button"
                    onClick={() => removeInvitee(invitee.did)}
                    aria-label={t('removeInvitee', { name: invitee.handle ?? invitee.did })}
                    className="flex min-h-touch min-w-touch items-center justify-center rounded-full text-[var(--color-text-tertiary)] hover:text-[var(--color-text)]"
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-[var(--color-text-tertiary)]">
              {t('nobodyInvitedYet')}
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}

export default AudiencePicker;
