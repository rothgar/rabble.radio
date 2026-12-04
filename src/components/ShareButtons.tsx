'use client';

import { useState } from 'react';
import type { ReactElement } from 'react';
import { LinkSimple, ShareNetwork } from '@phosphor-icons/react';
import { useTranslations } from 'next-intl';
import { beaconShare, buildBlueskyShareHref } from '@/lib/share';

export interface ShareButtonsProps {
  spaceId: string;
  shareableUrl: string;
  title: string;
}

export function ShareButtons({
  spaceId,
  shareableUrl,
  title,
}: ShareButtonsProps): ReactElement {
  const t = useTranslations('ShareButtons');
  const [copied, setCopied] = useState(false);

  const bskyHref = buildBlueskyShareHref(shareableUrl, title);

  const onCopy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(shareableUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Best-effort: clipboard may not be available in all environments.
    }
  };

  return (
    <div
      className="flex flex-wrap items-center gap-2"
      data-testid="share-buttons"
    >
      <a
        data-testid="share-bluesky-button"
        data-share-url={shareableUrl}
        data-share-title={title}
        href={bskyHref}
        target="_blank"
        rel="noreferrer noopener"
        onClick={() => beaconShare(spaceId, 'intent')}
        className="inline-flex items-center gap-1.5 rounded-full bg-[var(--color-accent)] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[var(--color-accent-hover)]"
      >
        <ShareNetwork size={14} weight="bold" />
        {t('share')}
      </a>
      <button
        type="button"
        onClick={() => {
          void onCopy();
          beaconShare(spaceId, 'copy_link');
        }}
        className="inline-flex items-center gap-1.5 rounded-full border border-[var(--color-divider)] bg-[var(--color-surface)] px-3 py-1.5 text-xs font-medium text-[var(--color-text)] transition-colors hover:bg-[var(--color-ink-muted)]"
        data-testid="share-copy-button"
        data-share-url={shareableUrl}
      >
        <LinkSimple size={14} weight="bold" />
        {copied ? t('copied') : t('copyLink')}
      </button>
    </div>
  );
}

export default ShareButtons;
