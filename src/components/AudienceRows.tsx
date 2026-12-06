'use client';

import { useState } from 'react';
import type { ReactElement } from 'react';
import { Hand, MusicNotes, Plus } from '@phosphor-icons/react';
import { useTranslations } from 'next-intl';
import type { AudienceMember } from '@/components/AudienceBubbles';
import { ShareEntry } from '@/components/ShareEntry';
import { PlanRing } from '@/components/ui';

export interface AudienceRowsProps {
  audience: AudienceMember[];
  invitedSet: Set<string>;
  onInvite: (identity: string) => void;
  spaceId: string;
  shareableUrl: string;
  title: string;
  /** Music removed from stage while live (issue #111); null when there is none to invite back. */
  musicGuest?: { onInvite: () => void } | null;
  /**
   * The host's plan's stage cap is reached (issue #485): disables every
   * Invite button (accepting a raised hand is the same action) and
   * explains why, with an upgrade hint only when the host is on Free —
   * Plus and Pro share the same cap.
   */
  stageCap?: { limit: number; isFreeHost: boolean } | null;
}

function initialsFor(name: string): string {
  const trimmed = (name || '').trim();
  if (!trimmed) return '??';
  return trimmed.slice(0, 2).toUpperCase();
}

function Row({
  member,
  invited,
  onInvite,
  disabled = false,
}: {
  member: AudienceMember;
  invited: boolean;
  onInvite: () => void;
  disabled?: boolean;
}): ReactElement {
  const t = useTranslations('AudienceRows');
  const [broken, setBroken] = useState(false);
  return (
    // scroll-mb-32: NocturneShell's footer is a sticky, in-flow element, so a
    // continuous scroll never covers this row — but a jump scroll (e.g.
    // scrollIntoView) measures against the raw viewport and can land a row
    // right where the stuck footer paints over it.
    <div
      className="scroll-mb-32 flex items-center gap-3 rounded-[var(--radius-md)] border border-[var(--color-divider)] bg-[var(--color-surface)] p-3"
      data-testid={`audience-row-${member.identity}`}
    >
      <PlanRing badge={member.planBadge ?? null} inset={1} className="shrink-0">
        <div
          className="scroll-mb-32 flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--color-ink)] ring-1 ring-[var(--color-border)]"
          data-testid={`audience-row-avatar-${member.identity}`}
        >
          {member.avatarUrl && !broken ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={member.avatarUrl}
              alt=""
              className="h-full w-full object-cover"
              onError={() => setBroken(true)}
            />
          ) : (
            <span className="text-[11px] font-medium text-[var(--color-text-on-ink)]">
              {initialsFor(member.name)}
            </span>
          )}
        </div>
      </PlanRing>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-1.5 truncate text-sm font-medium text-[var(--color-text)]">
          {member.handRaised ? (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--color-highlight)] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--color-highlight-text)]"
              data-testid={`audience-hand-${member.identity}`}
            >
              <Hand size={11} weight="bold" aria-hidden />
              {t('handUp')}
            </span>
          ) : null}
          <span className="truncate">{member.name}</span>
        </span>
        {member.handle ? (
          <span className="truncate text-xs text-[var(--color-accent-2-700)]">
            @{member.handle}
          </span>
        ) : null}
      </div>
      {invited ? (
        <span
          className="inline-flex items-center rounded-full bg-[var(--color-ink)] px-3 py-1 text-xs font-medium text-[var(--color-text-on-ink)]"
          data-testid={`audience-invited-${member.identity}`}
        >
          {t('invited')}
        </span>
      ) : (
        <button
          type="button"
          onClick={onInvite}
          disabled={disabled}
          className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--color-accent)] px-3 py-1 text-xs font-medium text-white pressable hover:bg-[var(--color-accent-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent-200)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-[var(--color-accent)]"
          data-testid={`audience-invite-${member.identity}`}
        >
          <Plus size={12} weight="bold" />
          {t('invite')}
        </button>
      )}
    </div>
  );
}

/** Music removed from the stage while live, shown like a listener with an Invite button. */
function MusicRow({ onInvite }: { onInvite: () => void }): ReactElement {
  const t = useTranslations('AudienceRows');
  return (
    <div
      className="flex items-center gap-3 rounded-[var(--radius-md)] border border-[var(--color-divider)] bg-[var(--color-surface)] p-3"
      data-testid="audience-row-music"
    >
      <PlanRing badge={null} inset={1} className="shrink-0">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--color-ink)] ring-1 ring-[var(--color-border)]">
          <MusicNotes size={16} weight="fill" className="text-[var(--color-text-on-ink)]" />
        </div>
      </PlanRing>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium text-[var(--color-text)]">{t('music')}</span>
      </div>
      <button
        type="button"
        onClick={onInvite}
        className="inline-flex min-h-touch min-w-touch shrink-0 items-center justify-center gap-1 rounded-full bg-[var(--color-accent)] px-3 py-1 text-xs font-medium text-white transition-colors hover:bg-[var(--color-accent-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent-200)]"
        data-testid="audience-invite-music"
      >
        <Plus size={12} weight="bold" />
        {t('invite')}
      </button>
    </div>
  );
}

/**
 * The host's listener list. People with their hand up come first in their
 * own "Raised hands" group so the host can bring them on stage without
 * scanning the whole room; everyone else follows. Music removed from the
 * stage while live (issue #111) comes last, with an Invite button that puts
 * it back on stage instead of a human identity.
 */
export function AudienceRows({
  audience,
  invitedSet,
  onInvite,
  spaceId,
  shareableUrl,
  title,
  musicGuest = null,
  stageCap = null,
}: AudienceRowsProps): ReactElement {
  const t = useTranslations('AudienceRows');
  const shareEntry = <ShareEntry variant="row" spaceId={spaceId} shareableUrl={shareableUrl} title={title} />;
  const musicRow = musicGuest ? <MusicRow onInvite={musicGuest.onInvite} /> : null;
  const stageCapBanner = stageCap ? (
    <div
      className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-translucent)] p-3 text-xs text-[var(--color-text-secondary)]"
      data-testid="stage-cap-banner"
    >
      {t('stageFull', { count: stageCap.limit })}
      {stageCap.isFreeHost ? ` ${t('stageFullUpgradeHint')}` : ''}
    </div>
  ) : null;
  if (audience.length === 0) {
    return (
      <div className="flex flex-col gap-3" data-testid="audience-rows" data-count={0}>
        {shareEntry}
        {stageCapBanner}
        {musicRow}
        {musicRow ? null : (
          <div
            className="rounded-[var(--radius-md)] border border-dashed border-[var(--color-divider)] bg-[var(--color-surface-translucent)] p-4 text-sm text-[var(--color-text-secondary)]"
            data-testid="audience-rows-empty"
          >
            {t('noListeners')}
          </div>
        )}
      </div>
    );
  }
  const raised = audience.filter((m) => m.handRaised);
  const rest = audience.filter((m) => !m.handRaised);
  const renderRows = (members: AudienceMember[]): ReactElement[] =>
    members.map((member) => (
      <Row
        key={member.identity}
        member={member}
        invited={invitedSet.has(member.identity)}
        onInvite={() => onInvite(member.identity)}
        disabled={Boolean(stageCap) && !invitedSet.has(member.identity)}
      />
    ));
  return (
    <div className="flex flex-col gap-4" data-testid="audience-rows" data-count={audience.length}>
      {shareEntry}
      {stageCapBanner}
      {raised.length > 0 ? (
        <section
          className="flex flex-col gap-2 rounded-[var(--radius-md)] border-2 border-[var(--color-border)] bg-[var(--color-highlight-muted)] p-3"
          data-testid="raised-hands"
          data-count={raised.length}
        >
          <h3 className="flex items-center gap-1.5 text-sm font-semibold uppercase tracking-wide text-[var(--color-text)]">
            <Hand size={14} weight="bold" aria-hidden />
            {t('raisedHands', { count: raised.length })}
          </h3>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">{renderRows(raised)}</div>
        </section>
      ) : null}
      {rest.length > 0 || musicRow ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2" data-testid="audience-rows-rest">
          {renderRows(rest)}
          {musicRow}
        </div>
      ) : null}
    </div>
  );
}

export default AudienceRows;
