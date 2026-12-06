// src/app/terms/page.tsx
//
// Terms of service, including the cancellation and refund policy that
// Stripe, the App Store and Google Play expect a paid service to publish
// before it takes payments. Owner decisions (2026-12-06): cancel any time,
// the plan runs to the end of the paid period, no refunds for partial
// periods except mistaken charges or where the law requires one, the
// operator is named as Rabble Radio with the support address, and no
// governing-law clause yet. Keep it at `/terms` and keep the section test
// ids: the plans page, the footer and the store listings link here.

import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { SiteHeader } from '@/components/SiteHeaderServer';
import { Footer } from '@/components/Footer';
import { Card, PageLayout } from '@/components/ui';

const TERMS_TITLE = 'Terms of service — Rabble';
const TERMS_DESCRIPTION =
  'The rules for using Rabble Radio, and how paid plans are billed, cancelled and refunded.';
const LAST_UPDATED = 'December 6, 2026';
const CONTACT_EMAIL = 'admin@rabble.radio';

export const metadata: Metadata = {
  title: TERMS_TITLE,
  description: TERMS_DESCRIPTION,
};

const SECTIONS = [
  { id: 'using', title: 'usingTitle', body: 'usingBody' },
  { id: 'plans', title: 'plansTitle', body: 'plansBody' },
  { id: 'cancelling', title: 'cancellingTitle', body: 'cancellingBody' },
  { id: 'refunds', title: 'refundsTitle', body: 'refundsBody' },
  { id: 'changes', title: 'changesTitle', body: 'changesBody' },
  { id: 'warranty', title: 'warrantyTitle', body: 'warrantyBody' },
] as const;

export default function TermsPage(): ReactElement {
  const t = useTranslations('TermsPage');
  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader />
      <PageLayout className="max-w-xl">
        <header className="flex flex-col gap-2">
          <h1 className="text-display">{t('title')}</h1>
          <p className="text-body text-[var(--color-text-secondary)]">
            {t('intro', { date: LAST_UPDATED })}
          </p>
        </header>

        {SECTIONS.map(({ id, title, body }) => (
          <Card key={id} id={id} data-testid={`terms-${id}`}>
            <div className="flex flex-col gap-2">
              <h2 className="text-heading">{t(title)}</h2>
              <p className="text-body text-[var(--color-text-secondary)]">{t(body)}</p>
              {id === 'plans' || id === 'cancelling' ? (
                <Link
                  href="/plans"
                  className="inline-flex min-h-touch items-center text-body text-[var(--color-accent-2-700)] hover:underline"
                  data-testid={`terms-${id}-plans-link`}
                >
                  {t('plansLink')}
                </Link>
              ) : null}
            </div>
          </Card>
        ))}

        <Card id="contact" data-testid="terms-contact">
          <div className="flex flex-col gap-2">
            <h2 className="text-heading">{t('contactTitle')}</h2>
            <p className="text-body text-[var(--color-text-secondary)]">
              {t('contactLead')}
              <a
                href={`mailto:${CONTACT_EMAIL}`}
                className="text-[var(--color-accent-2-700)] hover:underline"
                data-testid="terms-contact-email"
              >
                {CONTACT_EMAIL}
              </a>
              {t('contactTail')}
            </p>
          </div>
        </Card>
      </PageLayout>
      <Footer />
    </div>
  );
}
