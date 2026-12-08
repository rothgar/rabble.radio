'use client';

// src/components/ShowAudienceForm.tsx
//
// "Who can join" picker (issue #331), saving each choice on its own (PATCH
// /api/spaces/[id]) as soon as it's made. Audience is fixed at creation,
// collected by CreateSpaceForm, and no longer editable afterwards (issue
// #676), so nothing in the room renders this any more; it's unused pending
// a settled place to edit a show after the fact.

import { useCallback, useState, type ReactElement } from 'react';
import { useTranslations } from 'next-intl';
import { AudiencePicker, type AudienceInvitee } from '@/components/AudiencePicker';
import { audienceHasMode, SPACE_AUDIENCE } from '@/lib/audience';
import type { PublicSpace } from '@/types';

export interface ShowAudienceFormProps {
  spaceId: string;
  /** "public" (default) or a comma-joined, OR'd set of "followers",
   *  "following" and "invited" (issue #675). */
  audience?: string;
  /** The named allowlist, for an "invited" show. */
  inviteDids?: AudienceInvitee[];
  /** A scheduled show can't be restricted (the API refuses it). */
  scheduled?: boolean;
  /** No paid plan: restricted options show, tagged "Paid", but can't be picked. */
  locked?: boolean;
}

interface Saved {
  audience: string;
  invitees: AudienceInvitee[];
}

export function ShowAudienceForm({
  spaceId,
  audience: initialAudience = 'public',
  inviteDids: initialInvitees = [],
  scheduled = false,
  locked = false,
}: ShowAudienceFormProps): ReactElement {
  const t = useTranslations('ShowAudienceForm');
  // What the form shows, and what the server last accepted: a failed save
  // puts the form back to the latter so it never claims a restriction that
  // isn't in force.
  const [current, setCurrent] = useState<Saved>({ audience: initialAudience, invitees: initialInvitees });
  const [saved, setSaved] = useState<Saved>(current);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState(false);

  const save = useCallback(
    async (next: Saved) => {
      setCurrent(next);
      setSaving(true);
      setError(null);
      setSavedNote(false);
      const body: { audience: string; inviteDids?: AudienceInvitee[] } = { audience: next.audience };
      if (audienceHasMode(next.audience, SPACE_AUDIENCE.INVITED)) {
        body.inviteDids = next.invitees.map((i) => ({ did: i.did, handle: i.handle }));
      }
      try {
        const res = await fetch(`/api/spaces/${encodeURIComponent(spaceId)}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        const json = (await res.json().catch(() => ({}))) as {
          space?: PublicSpace;
          error?: string;
          message?: string;
        };
        if (!res.ok || !json.space) {
          setError(json.message || json.error || t('saveFailedHttp', { status: res.status }));
          setCurrent(saved);
          return;
        }
        const accepted = { audience: json.space.audience ?? next.audience, invitees: next.invitees };
        setSaved(accepted);
        setCurrent(accepted);
        setSavedNote(true);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('saveFailed'));
        setCurrent(saved);
      } finally {
        setSaving(false);
      }
    },
    [saved, spaceId, t]
  );

  if (scheduled) {
    return (
      <div
        className="flex flex-col gap-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] p-4"
        data-testid="show-audience-form"
      >
        <h3 className="text-sm font-semibold text-[var(--color-text)]">{t('title')}</h3>
        <p className="text-label text-[var(--color-text-tertiary)]" data-testid="show-audience-scheduled">
          {t('scheduledNote')}
        </p>
      </div>
    );
  }

  return (
    <div
      className="flex flex-col gap-3 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] p-4"
      data-testid="show-audience-form"
    >
      <AudiencePicker
        audience={current.audience}
        onAudienceChange={(audience) => {
          if (audience === current.audience) return;
          void save({ ...current, audience });
        }}
        invitees={current.invitees}
        onInviteesChange={(invitees) => void save({ ...current, invitees })}
        disabled={saving}
        locked={locked}
      />
      {error ? (
        <p
          role="alert"
          className="rounded-sm border border-[var(--color-live-border)] bg-[var(--color-live-muted)] px-3 py-2 text-label text-[var(--color-live-text)]"
          data-testid="show-audience-error"
        >
          {error}
        </p>
      ) : null}
      <span
        className={
          'text-label ' +
          (saving ? 'text-[var(--color-text-tertiary)]' : 'text-[var(--color-success-text)]')
        }
        data-testid="show-audience-saved"
        aria-live="polite"
      >
        {saving ? t('saving') : savedNote ? t('saved') : ''}
      </span>
    </div>
  );
}

export default ShowAudienceForm;
