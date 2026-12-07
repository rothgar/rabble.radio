'use client';

// src/components/TipHostButton.tsx
//
// "Tip this host" (issue #260). Opens a small dialog to pick an amount,
// then POSTs to /api/hosts/[did]/tip and redirects the browser to the
// Stripe Checkout URL it returns — Apple Pay/Google Pay ride along
// automatically, no bespoke wallet code. Works signed in or anonymous.
// Callers gate rendering on tipsEnabled() (src/lib/payments.ts) so this
// never mounts while Stripe isn't configured (issue #416); the route's own
// 503 stays as defence in depth.

import { useCallback, useState, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui';
import { postJson } from '@/lib/post-json';

export interface TipHostButtonProps {
  hostDid: string;
  hostName: string;
  /** The current page's path, so Checkout can send the listener back here. */
  returnPath: string;
  spaceId?: string | null;
  size?: 'sm' | 'md' | 'lg';
  /** Full radius, matching the show page's round join/follow row (issue #678). */
  pill?: boolean;
  className?: string;
}

/** Preset amounts a listener can tap, in whole dollars. */
const PRESET_DOLLARS = [3, 5, 10, 25];

export function TipHostButton({
  hostDid,
  hostName,
  returnPath,
  spaceId = null,
  size = 'md',
  pill = false,
  className = '',
}: TipHostButtonProps): ReactElement {
  const t = useTranslations('TipHostButton');
  const [open, setOpen] = useState(false);
  const [dollars, setDollars] = useState<number>(PRESET_DOLLARS[1]);
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = useCallback(() => {
    setOpen(false);
    setError(null);
  }, []);

  const amountDollars = custom.trim() ? Number(custom) : dollars;
  const amountCents = Math.round(amountDollars * 100);
  const validAmount = Number.isFinite(amountDollars) && amountCents >= 100 && amountCents <= 50_000;

  const send = useCallback(async () => {
    if (busy || !validAmount) return;
    setBusy(true);
    setError(null);
    try {
      const body = await postJson<{ url: string }>(
        `/api/hosts/${encodeURIComponent(hostDid)}/tip`,
        { amountCents, spaceId, returnPath },
        t('couldNotStartTip')
      );
      window.location.href = body.url;
    } catch (err) {
      setError(err instanceof Error ? err.message : t('couldNotStartTipPeriod'));
    } finally {
      setBusy(false);
    }
  }, [amountCents, busy, hostDid, returnPath, spaceId, t, validAmount]);

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        size={size}
        pill={pill}
        className={className}
        onClick={() => setOpen(true)}
        data-testid="tip-host-button"
      >
        {t('tipHost', { name: hostName })}
      </Button>

      {open
        ? createPortal(
            <div
              className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--color-scrim)] p-4 sm:items-center"
              role="presentation"
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) close();
              }}
              data-testid="tip-dialog-backdrop"
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="tip-title"
                className="flex w-full max-w-md flex-col gap-4 rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-surface)] p-5 shadow-xl"
                data-testid="tip-dialog"
              >
                <h2 id="tip-title" className="text-title font-semibold text-[var(--color-text)]">
                  {t('tipHost', { name: hostName })}
                </h2>
                <div className="flex flex-wrap gap-2" data-testid="tip-amount-presets">
                  {PRESET_DOLLARS.map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => {
                        setDollars(d);
                        setCustom('');
                      }}
                      aria-pressed={!custom.trim() && dollars === d}
                      className={`min-h-touch rounded-[var(--radius-md)] border px-4 text-sm font-semibold ${
                        !custom.trim() && dollars === d
                          ? 'border-[var(--color-border)] bg-[var(--color-accent)] text-white'
                          : 'border-[var(--color-border-strong)] text-[var(--color-text)] hover:bg-[var(--color-surface-raised)]'
                      }`}
                      data-testid={`tip-preset-${d}`}
                    >
                      ${d}
                    </button>
                  ))}
                </div>
                <label className="flex flex-col gap-1 text-caption text-[var(--color-text-secondary)]">
                  {t('customAmountLabel')}
                  <input
                    type="number"
                    min="1"
                    max="500"
                    step="1"
                    inputMode="decimal"
                    value={custom}
                    onChange={(e) => setCustom(e.target.value)}
                    placeholder={`${dollars}`}
                    className="h-11 rounded-sm border border-[var(--color-border-strong)] bg-[var(--color-bg)] px-3 text-body text-[var(--color-text)]"
                    data-testid="tip-amount-custom"
                  />
                </label>
                {error ? (
                  <p
                    role="alert"
                    className="rounded-sm border border-[var(--color-live-border)] bg-[var(--color-live-muted)] px-3 py-2 text-label text-[var(--color-live-text)]"
                    data-testid="tip-error"
                  >
                    {error}
                  </p>
                ) : null}
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="ghost" size="md" onClick={close}>
                    {t('cancel')}
                  </Button>
                  <Button
                    type="button"
                    size="md"
                    disabled={busy || !validAmount}
                    onClick={() => {
                      void send();
                    }}
                    data-testid="tip-send"
                  >
                    {busy ? t('starting') : t('tipAmount', { amount: String(amountDollars || 0) })}
                  </Button>
                </div>
              </div>
            </div>,
            document.body
          )
        : null}
    </>
  );
}

export default TipHostButton;
