// src/app/privacy/page.tsx
//
// Stable, linkable privacy policy (#95). Required before Play Console's
// Data safety form or an App Store Connect listing can be submitted, so
// this URL is referenced from both once they're set up — keep it at
// `/privacy` and don't remove the section anchors without checking those
// listings.

import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import { useTranslations } from 'next-intl';
import { SiteHeader } from '@/components/SiteHeaderServer';
import { Footer } from '@/components/Footer';
import { Card, PageLayout } from '@/components/ui';
import { RECORDING_TTL_DAYS } from '@/lib/recording';

const PRIVACY_TITLE = 'Privacy policy — Rabble';
const PRIVACY_DESCRIPTION = 'What Rabble Radio collects, why, and how long it is kept.';
const LAST_UPDATED = 'November 21, 2026';
const CONTACT_EMAIL = 'admin@rabble.radio';

export const metadata: Metadata = {
  title: PRIVACY_TITLE,
  description: PRIVACY_DESCRIPTION,
};

export default function PrivacyPage(): ReactElement {
  const t = useTranslations('PrivacyPage');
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

        <Card data-testid="privacy-account">
          <div className="flex flex-col gap-2">
            <h2 className="text-heading">{t('accountTitle')}</h2>
            <p className="text-body text-[var(--color-text-secondary)]">
              {t('accountBody')}
            </p>
          </div>
        </Card>

        <Card data-testid="privacy-audio">
          <div className="flex flex-col gap-2">
            <h2 className="text-heading">{t('audioTitle')}</h2>
            <p className="text-body text-[var(--color-text-secondary)]">
              {t('audioBody', { days: RECORDING_TTL_DAYS })}
            </p>
          </div>
        </Card>

        <Card data-testid="privacy-feedback">
          <div className="flex flex-col gap-2">
            <h2 className="text-heading">{t('feedbackTitle')}</h2>
            <p className="text-body text-[var(--color-text-secondary)]">
              {t('feedbackBody')}
            </p>
          </div>
        </Card>

        <Card data-testid="privacy-notifications">
          <div className="flex flex-col gap-2">
            <h2 className="text-heading">{t('notificationsTitle')}</h2>
            <p className="text-body text-[var(--color-text-secondary)]">
              {t('notificationsBody')}
            </p>
          </div>
        </Card>

        <Card data-testid="privacy-crashes">
          <div className="flex flex-col gap-2">
            <h2 className="text-heading">{t('crashesTitle')}</h2>
            <p className="text-body text-[var(--color-text-secondary)]">
              {t('crashesBody')}
            </p>
          </div>
        </Card>

        <Card data-testid="privacy-contact">
          <div className="flex flex-col gap-2">
            <h2 className="text-heading">{t('contactTitle')}</h2>
            <p className="text-body text-[var(--color-text-secondary)]">
              {t('contactLead')}
              <a
                href={`mailto:${CONTACT_EMAIL}`}
                className="text-[var(--color-accent-2-700)] hover:underline"
                data-testid="privacy-contact-email"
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
