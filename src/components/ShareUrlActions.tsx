'use client';

// src/components/ShareUrlActions.tsx
//
// Share a URL with the Web Share API, falling back to the clipboard when the
// browser has no share sheet (most desktop browsers). Two shapes for the Me
// page: a compact icon button in the profile header, and a Share/Copy button
// pair for the following-feed card.

import { useCallback, useRef, useState, type ReactElement } from 'react';
import { Check, ShareNetwork } from '@phosphor-icons/react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui';

/**
 * Try the native share sheet first; when the browser has no share API (or the
 * call fails for anything but a user dismissal) fall back to copying the URL.
 * Returns which path was taken so the caller can give feedback.
 */
async function shareOrCopy(
  url: string,
  title: string,
  text?: string
): Promise<'shared' | 'copied' | 'unavailable'> {
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text, url });
      return 'shared';
    } catch (err) {
      // A dismissed share sheet is not an error worth a fallback.
      if (err instanceof DOMException && err.name === 'AbortError') return 'shared';
      // Anything else (e.g. NotAllowedError) falls through to the clipboard.
    }
  }
  // navigator.clipboard is undefined in an insecure context; nothing to fall back to.
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return 'unavailable';
  await navigator.clipboard.writeText(url);
  return 'copied';
}

/**
 * Compact share icon for the profile in the Me page header. Uses the Web
 * Share API when available, otherwise copies the profile URL and flashes a
 * check in its place.
 */
export function ProfileShareButton({
  url,
  title,
  text,
}: {
  url: string;
  title: string;
  text?: string;
}): ReactElement {
  const t = useTranslations('MePage');
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);

  const share = useCallback(async () => {
    const how = await shareOrCopy(url, title, text);
    if (how === 'copied') {
      setCopied(true);
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 2000);
    }
  }, [url, title, text]);

  return (
    <button
      type="button"
      onClick={() => {
        void share();
      }}
      aria-label={t('shareProfile')}
      title={t('shareProfile')}
      data-testid="me-profile-share"
      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--color-border)] text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-ink-muted)] hover:text-[var(--color-text)]"
    >
      {copied ? <Check size={18} weight="bold" /> : <ShareNetwork size={18} />}
    </button>
  );
}

/**
 * Share + Copy button pair that carries a URL without printing it (the
 * following-feed card, where the raw URL used to be shown as text).
 */
export function UrlShareActions({
  url,
  title,
  text,
  testIdPrefix,
}: {
  url: string;
  title: string;
  text?: string;
  testIdPrefix: string;
}): ReactElement {
  const t = useTranslations('MePage');
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);

  const flashCopied = useCallback(() => {
    setCopied(true);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 2000);
  }, []);

  const onShare = useCallback(async () => {
    const how = await shareOrCopy(url, title, text);
    if (how === 'copied') flashCopied();
  }, [url, title, text, flashCopied]);

  const onCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(url);
      flashCopied();
    } catch {
      // Clipboard blocked (permissions, insecure context): nothing to do.
    }
  }, [url, flashCopied]);

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid={`${testIdPrefix}-actions`}>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          void onShare();
        }}
        data-testid={`${testIdPrefix}-share`}
      >
        {t('share')}
      </Button>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          void onCopy();
        }}
        data-testid={`${testIdPrefix}-copy`}
      >
        {copied ? t('copied') : t('copyLink')}
      </Button>
    </div>
  );
}

export default UrlShareActions;
