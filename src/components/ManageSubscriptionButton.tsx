'use client';

// src/components/ManageSubscriptionButton.tsx
//
// "Manage subscription" on the Plans page (issue #482): opens the Stripe
// Customer Portal (cancel, change plan, card, invoices) via
// POST /api/subscriptions/portal and redirects there.

import { useCallback, useState, type ReactElement } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui';
import { postJson } from '@/lib/post-json';

export interface ManageSubscriptionButtonProps {
  label: string;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

export function ManageSubscriptionButton({
  label,
  size = 'md',
  className = '',
}: ManageSubscriptionButtonProps): ReactElement {
  const t = useTranslations('ManageSubscriptionButton');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onClick = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const body = await postJson<{ url: string }>('/api/subscriptions/portal', undefined, t('couldNotOpen'));
      window.location.href = body.url;
    } catch (err) {
      setError(err instanceof Error ? err.message : t('couldNotOpenPeriod'));
      setBusy(false);
    }
  }, [busy, t]);

  return (
    <div className="flex flex-col gap-1">
      <Button
        type="button"
        variant="secondary"
        size={size}
        className={className}
        disabled={busy}
        onClick={() => {
          void onClick();
        }}
        data-testid="manage-subscription-button"
      >
        {busy ? t('opening') : label}
      </Button>
      {error ? (
        <p role="alert" className="text-caption text-[var(--color-error-text)]" data-testid="manage-subscription-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export default ManageSubscriptionButton;
