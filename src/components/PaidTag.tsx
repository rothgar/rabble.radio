'use client';

// src/components/PaidTag.tsx
//
// Small "Paid" tag on an option a host can see but can't use without a paid
// plan (scheduling, choosing who can join). A secondary badge per DESIGN.md:
// mustard backing, teal text.

import type { ReactElement } from 'react';
import { useTranslations } from 'next-intl';
import { LockSimple } from '@phosphor-icons/react';

export function PaidTag(): ReactElement {
  const t = useTranslations('PaidTag');
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full bg-[var(--color-highlight)] px-2 py-0.5 text-caption font-semibold text-[var(--color-highlight-text)]"
      data-testid="paid-tag"
    >
      <LockSimple size={12} weight="bold" aria-hidden="true" />
      {t('label')}
    </span>
  );
}

export default PaidTag;
