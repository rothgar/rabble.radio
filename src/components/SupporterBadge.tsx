// src/components/SupporterBadge.tsx
//
// Small pill shown beside a host's name once they've received at least one
// verified Stripe tip (PublicHost.isSupporter / TopHost.host.isSupporter,
// issue #260).

import type { ReactElement } from 'react';
import { useTranslations } from 'next-intl';

export function SupporterBadge(): ReactElement {
  const t = useTranslations('SupporterBadge');
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--color-success-muted)] px-2 py-0.5 text-caption font-medium text-[var(--color-success-text)]"
      title={t('title')}
      data-testid="supporter-badge"
    >
      {t('label')}
    </span>
  );
}

export default SupporterBadge;
