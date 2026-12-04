'use client';

import { Suspense, useState, useSyncExternalStore, type FormEvent } from 'react';
import type { ReactElement } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { HandleInput } from '@/components/HandleInput';
import { recallHandle, rememberHandle } from '@/lib/bluesky-typeahead';
import { Button, Wordmark } from '@/components/ui';

const SIGNUP_PROVIDERS = [
  { name: 'Bluesky', href: 'https://bsky.app' },
  { name: 'Blacksky', href: 'https://blacksky.community' },
  { name: 'Eurosky', href: 'https://portal.eurosky.tech/create-account' },
] as const;

const subscribeNever = (): (() => void) => () => {};

function LoginForm(): ReactElement {
  const t = useTranslations('LoginPage');
  // Prefill from the last attempt on this browser; the server snapshot is
  // empty so hydration matches, then the client snapshot fills it in.
  const remembered = useSyncExternalStore(subscribeNever, () => recallHandle(), () => '');
  const [typed, setTyped] = useState<string | null>(null);
  const handle = typed ?? remembered;
  const [loading, setLoading] = useState(false);
  const searchParams = useSearchParams();
  const next = searchParams.get('next');

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = handle.trim().replace(/^@/, '');
    if (!trimmed) return;
    setLoading(true);
    rememberHandle(trimmed);
    const url = new URL('/api/auth/bluesky', window.location.origin);
    url.searchParams.set('handle', trimmed);
    if (next) url.searchParams.set('next', next);
    window.location.href = url.toString();
  };

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <div>
        <label htmlFor="handle" className="mb-1.5 block text-sm font-medium text-[var(--color-text-secondary)]">
          {t('handleLabel')}
        </label>
        <HandleInput id="handle" value={handle} onChange={setTyped} autoFocus disabled={loading} />
      </div>
      <button
        type="submit"
        disabled={loading}
        className="min-h-[44px] rounded-lg bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-white hover:bg-[var(--color-accent-hover)] disabled:opacity-50"
        data-testid="login-submit"
      >
        {loading ? t('redirecting') : t('signInWithBluesky')}
      </button>
    </form>
  );
}

export default function LoginPage(): ReactElement {
  const t = useTranslations('LoginPage');
  return (
    <main className="flex min-h-screen items-center justify-center bg-[var(--color-bg)] px-4">
      <div className="w-full max-w-sm rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-8 shadow-[var(--shadow-md)]">
        <div className="mb-6 flex items-center gap-2">
          <Wordmark />
        </div>

        <h1 className="mb-1 text-xl font-semibold text-[var(--color-text)]">{t('title')}</h1>
        <p className="mb-6 text-sm text-[var(--color-text-secondary)]">{t('subtitle')}</p>

        <Suspense fallback={<div className="h-24" />}>
          <LoginForm />
        </Suspense>

        <div className="mt-6">
          <p className="mb-3 text-sm text-[var(--color-text-secondary)]">{t('noAccount')}</p>
          <ul className="flex flex-col gap-2">
            {SIGNUP_PROVIDERS.map((provider) => (
              <li key={provider.name}>
                <Button
                  href={provider.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  variant="secondary"
                  size="sm"
                  fullWidth
                  data-testid={`signup-${provider.name.toLowerCase()}`}
                >
                  {t('createAccount', { provider: provider.name })}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </main>
  );
}
