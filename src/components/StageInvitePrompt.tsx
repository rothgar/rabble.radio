'use client';

// src/components/StageInvitePrompt.tsx
//
// Shown to a listener the host has invited to the stage. Accepting or
// declining posts to /api/spaces/[id]/stage (SpaceRoom owns the fetch);
// this component is just the prompt. Follows the same scrim-dialog recipe
// as ShowEndedFollowPopup rather than a toast, so it doesn't collide with
// the room's own sticky header/bottom bar.

import { createPortal } from 'react-dom';
import type { ReactElement } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/Button';

export interface StageInvitePromptProps {
  hostName: string;
  /**
   * True when the host opted this show into also saving its recordings to
   * their own PDS (issue #923). Shown so a guest knows their audio will be
   * copied publicly before they accept the stage.
   */
  saveToPds?: boolean;
  onAccept: () => void;
  onDecline: () => void;
}

export function StageInvitePrompt({
  hostName,
  saveToPds = false,
  onAccept,
  onDecline,
}: StageInvitePromptProps): ReactElement {
  const t = useTranslations('StageInvitePrompt');
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--color-scrim)] p-4 sm:items-center"
      role="presentation"
      data-testid="stage-invite-backdrop"
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="stage-invite-title"
        className="flex w-full max-w-md flex-col gap-4 rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-surface)] p-5 shadow-xl"
        data-testid="stage-invite-prompt"
      >
        <div>
          <p id="stage-invite-title" className="text-title font-semibold text-[var(--color-text)]">
            {t('title', { hostName })}
          </p>
          <p className="mt-1 text-caption text-[var(--color-text-secondary)]">
            {t('body')}
          </p>
          {saveToPds ? (
            <p
              className="mt-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-translucent)] px-3 py-2 text-caption text-[var(--color-text-secondary)]"
              data-testid="stage-invite-pds-notice"
            >
              {t('pdsNotice')}
            </p>
          ) : null}
        </div>
        <div className="flex gap-2">
          <Button
            variant="primary"
            size="sm"
            onClick={onAccept}
            data-testid="stage-invite-accept"
          >
            {t('accept')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={onDecline}
            data-testid="stage-invite-decline"
          >
            {t('decline')}
          </Button>
        </div>
      </div>
    </div>,
    document.body
  );
}

export default StageInvitePrompt;
