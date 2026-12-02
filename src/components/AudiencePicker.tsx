'use client';

// src/components/AudiencePicker.tsx
//
// Who can join a show (issue #331): a 4-way choice mirroring Bluesky's own
// reply-gating options, plus the named allowlist for "People you invite".
// Used by CreateSpaceForm at creation time. Anonymous listeners are never
// admitted to a restricted show, and a restricted show cannot be scheduled
// (enforced server-side; this component just reflects the choice).

import { useCallback, useState, type ReactElement } from 'react';
import { HandleInput } from '@/components/HandleInput';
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
}

const OPTIONS: Array<{ value: string; label: string; hint: string }> = [
  { value: 'public', label: 'Everyone', hint: 'Anyone can join' },
  { value: 'followers', label: 'Your followers', hint: 'People who follow you on Bluesky' },
  { value: 'following', label: 'People you follow', hint: 'People you follow on Bluesky' },
  { value: 'invited', label: 'People you invite', hint: 'Only the people you name below' },
];

export function AudiencePicker({
  audience,
  onAudienceChange,
  invitees,
  onInviteesChange,
  disabled = false,
}: AudiencePickerProps): ReactElement {
  const [inviteInput, setInviteInput] = useState('');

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
      <span className="text-sm font-medium text-[var(--color-text)]">Who can join</span>
      <div
        className="flex flex-col gap-2"
        role="radiogroup"
        aria-label="Who can join"
        data-testid="audience-picker"
      >
        {OPTIONS.map((opt) => {
          const selected = audience === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              onClick={() => onAudienceChange(opt.value)}
              className={
                'flex min-h-touch min-w-touch flex-col items-start rounded-md border px-3 py-2 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] disabled:opacity-40 ' +
                (selected
                  ? 'border-[var(--color-accent)] bg-[var(--color-accent-muted)]'
                  : 'border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-ink-muted)]')
              }
              data-testid={`audience-option-${opt.value}`}
            >
              <span className="text-sm font-medium text-[var(--color-text)]">{opt.label}</span>
              <span className="text-xs text-[var(--color-text-tertiary)]">{opt.hint}</span>
            </button>
          );
        })}
      </div>
      {audience === 'invited' ? (
        <div className="flex flex-col gap-2 pt-1" data-testid="audience-invite-editor">
          <label htmlFor="audience-invite-input" className="text-xs text-[var(--color-text-secondary)]">
            Invite someone
          </label>
          <HandleInput
            id="audience-invite-input"
            value={inviteInput}
            onChange={setInviteInput}
            onPick={addInvitee}
            disabled={disabled}
            required={false}
            placeholder="Search a Bluesky handle"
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
                    aria-label={`Remove ${invitee.handle ?? invitee.did}`}
                    className="flex min-h-touch min-w-touch items-center justify-center rounded-full text-[var(--color-text-tertiary)] hover:text-[var(--color-text)]"
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-[var(--color-text-tertiary)]">
              Nobody invited yet — search for a Bluesky handle above.
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}

export default AudiencePicker;
