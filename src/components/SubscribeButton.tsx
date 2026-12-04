'use client';

// src/components/SubscribeButton.tsx
//
// "Subscribe" / "Switch plan" on the Plans page (issue #482). POSTs to
// /api/subscriptions/checkout; a brand new subscription redirects to the
// Stripe Checkout URL it returns, while an existing one is changed in place
// server-side ({ updated: true }) and this just refreshes the page to show
// the new plan — no redirect needed.

import { useCallback, useState, type ReactElement } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui';
import { postJson } from '@/lib/post-json';
import type { Plan } from '@/lib/plans';

export interface SubscribeButtonProps {
  plan: Extract<Plan, 'plus' | 'pro'>;
  label: string;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

export function SubscribeButton({ plan, label, size = 'md', className = '' }: SubscribeButtonProps): ReactElement {
  const t = useTranslations('SubscribeButton');
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onClick = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const body = await postJson<{ url?: string; updated?: boolean }>(
        '/api/subscriptions/checkout',
        { plan },
        t('couldNotStart')
      );
      if (body.url) {
        window.location.href = body.url;
        return;
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('couldNotStartPeriod'));
    } finally {
      setBusy(false);
    }
  }, [busy, plan, router, t]);

  return (
    <div className="flex flex-col gap-1">
      <Button
        type="button"
        size={size}
        className={className}
        disabled={busy}
        onClick={() => {
          void onClick();
        }}
        data-testid={`subscribe-${plan}`}
      >
        {busy ? t('starting') : label}
      </Button>
      {error ? (
        <p role="alert" className="text-caption text-[var(--color-error-text)]" data-testid={`subscribe-${plan}-error`}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

export default SubscribeButton;
