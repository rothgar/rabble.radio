// src/app/plans/page.tsx
//
// Compare Free, Plus and Pro (issue #482) and subscribe through Stripe
// Checkout. A signed-in viewer sees their current plan highlighted and,
// once Stripe is configured (subscriptionsEnabled), a Subscribe button for
// every other plan plus "Manage subscription" once they've ever
// subscribed. Upgrade links from the limit messages elsewhere on the site
// (CreateSpaceForm, AudiencePicker) land here.

import type { ReactElement } from 'react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { getCurrentUser } from '@/lib/session';
import {
  activeSubscriptionFor,
  limitsFor,
  PLAN_DISPLAY_NAMES,
  PLAN_LIMITS,
  PLAN_PRICE_CENTS,
  type Plan,
} from '@/lib/plans';
import { subscriptionsEnabled, stripeCustomerIdFor } from '@/lib/subscriptions';
import { SiteHeader } from '@/components/SiteHeaderServer';
import { SubscribeButton } from '@/components/SubscribeButton';
import { ManageSubscriptionButton } from '@/components/ManageSubscriptionButton';
import { Button, Card, PageLayout } from '@/components/ui';

export const dynamic = 'force-dynamic';

const DISPLAY_PLANS: Plan[] = ['free', 'plus', 'pro'];

// The one action a paid card offers, evaluated top to bottom in this order:
// the current plan is marked (not bought), a plan managed outside the web is
// pointed at its home, a closed shop shows a disabled button, a signed-out
// visitor is sent to sign in, and everyone else gets the live button.
function planAction(
  plan: Plan,
  opts: {
    t: (key: string, values?: Record<string, string | number | Date>) => string;
    isCurrent: boolean;
    provider: string | null;
    enabled: boolean;
    hasUser: boolean;
    alreadyOnPaidPlan: boolean;
  }
): ReactElement | null {
  const { t, isCurrent, provider, enabled, hasUser, alreadyOnPaidPlan } = opts;
  const label = alreadyOnPaidPlan
    ? t('switchTo', { plan: PLAN_DISPLAY_NAMES[plan] })
    : t('subscribeTo', { plan: PLAN_DISPLAY_NAMES[plan] });

  if (isCurrent) return null;
  if (provider === 'app_store')
    return <p className="text-body text-[var(--color-text-secondary)]">{t('managedAppStore')}</p>;
  if (provider === 'play')
    return <p className="text-body text-[var(--color-text-secondary)]">{t('managedPlay')}</p>;
  if (!enabled)
    return (
      <>
        <Button disabled fullWidth>
          {label}
        </Button>
        <p className="text-label text-[var(--color-text-secondary)]">{t('subscriptionsSoon')}</p>
      </>
    );
  if (!hasUser)
    return (
      <Button fullWidth href={`/login?next=${encodeURIComponent('/plans')}`}>
        {t('signInToSubscribe')}
      </Button>
    );
  return <SubscribeButton plan={plan as 'plus' | 'pro'} label={label} className="w-full" />;
}

export default async function PlansPage(): Promise<ReactElement> {
  const t = await getTranslations('PlansPage');
  const user = await getCurrentUser();
  const [current, stripeCustomerId, activeSub] = user
    ? await Promise.all([limitsFor(user.did), stripeCustomerIdFor(user.did), activeSubscriptionFor(user.did)])
    : [null, null, null];
  const enabled = subscriptionsEnabled();
  // Which provider granted the viewer's current plan, when it came from a
  // subscription — used to point a Play/App-Store subscriber at where their
  // subscription actually lives instead of offering a second purchase.
  const provider = current?.source === 'subscription' ? (activeSub?.provider ?? null) : null;
  const alreadyOnPaidPlan = current?.plan === 'plus' || current?.plan === 'pro';

  return (
    <>
      <SiteHeader />
      <PageLayout>
        <header className="flex flex-col gap-2" data-testid="plans-header">
          <h1 className="text-display font-bold tracking-tight">{t('title')}</h1>
          <p className="text-body text-[var(--color-text-secondary)]">{t('description')}</p>
        </header>

        {current?.plan === 'admin' ? (
          <p className="text-body text-[var(--color-text-secondary)]" data-testid="plans-admin-note">
            {t('adminNote')}
          </p>
        ) : null}

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3" data-testid="plans-grid">
          {DISPLAY_PLANS.map((plan) => {
            const limits = PLAN_LIMITS[plan];
            const isCurrent = current?.plan === plan;
            const priceCents = PLAN_PRICE_CENTS[plan];
            const isPaid = plan !== 'free';
            const action = isPaid
              ? planAction(plan, {
                  t,
                  isCurrent,
                  provider,
                  enabled,
                  hasUser: user !== null,
                  alreadyOnPaidPlan,
                })
              : null;

            return (
              <Card
                key={plan}
                emphasis={isCurrent}
                className="flex h-full flex-col gap-5"
                data-testid={`plan-card-${plan}`}
              >
                <div className="flex items-baseline justify-between gap-2">
                  <h2 className="text-heading font-semibold">{PLAN_DISPLAY_NAMES[plan]}</h2>
                  {isCurrent ? (
                    <span
                      className="text-label font-semibold text-[var(--color-accent-2-700)]"
                      data-testid="plan-current-badge"
                    >
                      {t('currentPlan')}
                    </span>
                  ) : null}
                </div>
                <p className="text-display-lg font-display font-bold text-[var(--color-text)]">
                  {priceCents === 0 ? t('free') : t('priceMonthly', { amount: (priceCents / 100).toFixed(2) })}
                </p>
                <ul className="flex flex-col gap-4 text-title text-[var(--color-text)]">
                  <li>
                    {limits.maxListeners === null
                      ? t('noListenerCap')
                      : t('listenersCount', { count: limits.maxListeners })}
                  </li>
                  <li>
                    {limits.maxStageSize === null
                      ? t('noStageSizeCap')
                      : t('onStageCount', { count: limits.maxStageSize })}
                  </li>
                  <li>
                    {limits.maxShowMinutes === null
                      ? t('unlimitedShowLength')
                      : t('minShows', { minutes: limits.maxShowMinutes })}
                  </li>
                  <li>
                    {limits.maxShowsPerWeek === null
                      ? t('unlimitedShows')
                      : t('showsPerWeek', { count: limits.maxShowsPerWeek })}
                  </li>
                  <li>
                    {limits.maxListenSecondsPerWeek === null
                      ? t('unlimitedListening')
                      : t('listenHours', { hours: Math.round(limits.maxListenSecondsPerWeek / 3600) })}
                  </li>
                  {limits.canRecord ? <li>{t('recording')}</li> : null}
                  {limits.hasPodcastFeed ? <li>{t('podcastFeed')}</li> : null}
                  {isPaid ? <li>{t('paidFeatures')}</li> : null}
                </ul>
                {action ? <div className="mt-auto flex flex-col gap-2">{action}</div> : null}
              </Card>
            );
          })}
        </div>

        <div className="flex flex-col gap-1" data-testid="plans-support">
          <p className="text-caption text-[var(--color-text-secondary)]">{t('supportNote')}</p>
          <a
            href="https://ko-fi.com/jgarr"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-touch w-fit items-center text-[var(--color-accent-2-700)] hover:underline"
            data-testid="plans-kofi-link"
          >
            {t('kofiLink')}
          </a>
        </div>

        {user && stripeCustomerId ? (
          <Card className="flex flex-col gap-2" data-testid="manage-subscription-card">
            <p className="text-label font-semibold text-[var(--color-text)]">{t('manageSubscriptionTitle')}</p>
            <ManageSubscriptionButton label={t('manageSubscription')} />
          </Card>
        ) : null}

        <p className="text-caption text-[var(--color-text-secondary)]" data-testid="plans-terms-note">
          {t('termsNote')}{' '}
          <Link
            href="/terms#cancelling"
            className="inline-flex min-h-touch items-center text-[var(--color-accent-2-700)] hover:underline"
            data-testid="plans-terms-link"
          >
            {t('termsLink')}
          </Link>
        </p>
      </PageLayout>
    </>
  );
}
