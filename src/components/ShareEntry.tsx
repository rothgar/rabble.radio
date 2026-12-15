'use client';

import { useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { ShareNetwork } from '@phosphor-icons/react';
import { useTranslations } from 'next-intl';
import { Avatar } from '@/components/ui';
import { beaconShare, buildBlueskyShareHref } from '@/lib/share';

export interface ShareEntryProps {
  spaceId: string;
  shareableUrl: string;
  title: string;
  variant: 'bubble' | 'row' | 'stage';
}

/**
 * A share entry with a share icon instead of an avatar, that opens a
 * popover to copy the room link or share it on Bluesky. `bubble`/`row` are
 * the "first listener" in the Listening section, styled like the other
 * bubbles/rows; `stage` is a pseudo-host tile in the on-stage grid, styled
 * like SpeakerCard/MusicCard, so sharing is discoverable without scrolling
 * to the Listening section.
 */
export function ShareEntry({
  spaceId,
  shareableUrl,
  title,
  variant,
}: ShareEntryProps): ReactElement {
  const t = useTranslations('ShareEntry');
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent): void => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  const onCopy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(shareableUrl);
      setCopied(true);
      window.setTimeout(() => {
        setCopied(false);
        setOpen(false);
      }, 1500);
    } catch {
      // Best-effort: clipboard may not be available in all environments.
    }
  };

  const bskyHref = buildBlueskyShareHref(shareableUrl, title);

  // `stage` sits in a 2-column grid on a phone (speakers-grid): a menu
  // anchored to the tile's left edge overflows the viewport from either
  // column, so it's centered under the tile instead, same as SpeakerCard's
  // own action menu. `row`/`bubble` keep the left anchor: their containers
  // are already full-width or isolated, so centering would gain nothing.
  const menuPositionClass =
    variant === 'stage'
      ? 'absolute left-1/2 top-full z-20 mt-2 w-48 max-w-[calc(100vw-1rem)] -translate-x-1/2 rounded-[var(--radius-md)] border border-[var(--color-divider)] bg-[var(--color-surface)] p-2 text-sm shadow-lg'
      : 'absolute left-0 top-full z-20 mt-2 w-48 max-w-[calc(100vw-1rem)] rounded-[var(--radius-md)] border border-[var(--color-divider)] bg-[var(--color-surface)] p-2 text-sm shadow-lg';

  const menu = open ? (
    <div
      role="menu"
      className={menuPositionClass}
      data-testid="share-entry-menu"
    >
      <a
        href={bskyHref}
        target="_blank"
        rel="noreferrer noopener"
        role="menuitem"
        onClick={() => {
          setOpen(false);
          beaconShare(spaceId, 'intent');
        }}
        className="block rounded-md px-2 py-1.5 text-[var(--color-text)] hover:bg-[var(--color-ink-muted)]"
        data-testid="share-entry-bluesky"
      >
        {t('shareOnBluesky')}
      </a>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          void onCopy();
          beaconShare(spaceId, 'copy_link');
        }}
        className="block w-full rounded-md px-2 py-1.5 text-left text-[var(--color-text)] hover:bg-[var(--color-ink-muted)]"
        data-testid="share-entry-copy"
      >
        {copied ? t('copied') : t('copyLink')}
      </button>
    </div>
  ) : null;

  if (variant === 'row') {
    return (
      <div className="relative" ref={containerRef} data-testid="share-entry-row">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={open}
          className="flex min-h-touch w-full items-center gap-3 rounded-[var(--radius-md)] border border-[var(--color-divider)] bg-[var(--color-surface)] p-3 text-left transition-colors hover:bg-[var(--color-ink-muted)]"
          data-testid="share-entry-trigger"
        >
          {/* The well (no visible ring) keeps this tile's left edge and
              baseline aligned with the avatars beside it in the list. */}
          <Avatar
            size={36}
            name={t('shareThisShow')}
            tone="accent"
            ring="none"
            maxRing="quiet"
            className="shrink-0"
          >
            <ShareNetwork size={16} weight="bold" />
          </Avatar>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm font-medium text-[var(--color-text)]">
              {t('shareThisShow')}
            </span>
            <span className="truncate text-xs text-[var(--color-text-secondary)]">
              {t('copyLinkOrShareOnBluesky')}
            </span>
          </span>
        </button>
        {menu}
      </div>
    );
  }

  if (variant === 'stage') {
    return (
      <div
        className="relative flex min-w-0 flex-col items-center gap-3 rounded-[var(--radius-md)] border border-[var(--color-divider)] bg-[var(--color-surface)] p-3 sm:p-4"
        ref={containerRef}
        data-testid="share-entry-stage"
      >
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={t('shareThisShow')}
          className="cursor-pointer rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent-2)]"
          data-testid="share-entry-trigger-stage"
        >
          <Avatar
            size="h-16 w-16 sm:h-20 sm:w-20"
            name={t('shareThisShow')}
            tone="accent"
            ring="quiet"
            maxRing="speaking"
          >
            <ShareNetwork size={24} weight="bold" />
          </Avatar>
        </button>
        <span className="truncate text-sm font-medium text-[var(--color-text)]">{t('share')}</span>
        {menu}
      </div>
    );
  }

  return (
    <div
      className="relative flex flex-col items-center gap-1 text-center"
      ref={containerRef}
      data-testid="share-entry-bubble"
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('shareThisShow')}
        className="cursor-pointer rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent-2)]"
        data-testid="share-entry-trigger"
      >
        <Avatar
          size={52}
          name={t('shareThisShow')}
          tone="accent"
          ring="quiet"
          maxRing="you"
        >
          <ShareNetwork size={20} weight="bold" />
        </Avatar>
      </button>
      <span className="max-w-[60px] truncate text-[10px] text-[var(--color-text-tertiary)]">
        {t('share')}
      </span>
      {menu}
    </div>
  );
}

export default ShareEntry;
