'use client';

// src/components/ShareLine.tsx
//
// A URL with a copy button; this is what hosts share. Lifted out of
// HostedShowCard so the podcast page can offer the same row for its feed
// URL (issue #885).

import { useCallback, useState, type ReactElement } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui';

export interface ShareLineProps {
  url: string;
  testId?: string;
  urlTestId?: string;
  copyTestId?: string;
}

export function ShareLine({
  url,
  testId = 'hosted-show-share',
  urlTestId = 'hosted-show-share-url',
  copyTestId = 'hosted-show-copy',
}: ShareLineProps): ReactElement {
  const t = useTranslations('HostedShowCard');
  const [copied, setCopied] = useState(false);
  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked: the URL is selectable text right there.
    }
  }, [url]);
  return (
    <div
      className="flex items-center gap-2 rounded-sm border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2"
      data-testid={testId}
    >
      <a
        href={url}
        className="min-w-0 flex-1 truncate text-caption text-[var(--color-accent-2-700)] hover:underline"
        data-testid={urlTestId}
      >
        {url}
      </a>
      <Button type="button" variant="ghost" size="sm" onClick={() => void copy()} data-testid={copyTestId}>
        {copied ? t('copied') : t('copyLink')}
      </Button>
    </div>
  );
}

export default ShareLine;
