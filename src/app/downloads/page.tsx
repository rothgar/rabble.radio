// src/app/downloads/page.tsx
//
// Get the apps. iOS installs through TestFlight's public link; Android goes
// to its Google Play opt-in link once one is configured, falling back to a
// direct APK download until then. Linked from the home page and the phone
// banner.

import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import { useTranslations } from 'next-intl';
import { SiteHeader } from '@/components/SiteHeaderServer';
import { AndroidBetaSignup } from '@/components/AndroidBetaSignup';
import { Button, Card, PageLayout } from '@/components/ui';
import { ANDROID_APK_PATH, ANDROID_PLAY_URL, TESTFLIGHT_URL, appLinkFor } from '@/lib/apps';

export const metadata: Metadata = {
  title: 'Get the Rabble app',
  description: ANDROID_PLAY_URL
    ? 'Rabble Radio for iPhone and iPad (TestFlight) and Android (Google Play).'
    : 'Rabble Radio for iPhone and iPad (TestFlight) and Android (APK).',
};

export default function DownloadsPage(): ReactElement {
  const t = useTranslations('DownloadsPage');
  return (
    <>
      <SiteHeader />
      <PageLayout className="max-w-xl">
        <header className="flex flex-col gap-2">
          <h1 className="text-display">{t('title')}</h1>
          <p className="text-body text-[var(--color-text-secondary)]">{t('intro')}</p>
        </header>

        <Card data-testid="download-ios">
          <div className="flex flex-col gap-3">
            <h2 className="text-heading">{t('iosTitle')}</h2>
            <ol className="list-decimal space-y-1 pl-5 text-body text-[var(--color-text-secondary)]">
              <li>{t('iosStep1')}</li>
              <li>{t('iosStep2')}</li>
              <li>{t('iosStep3')}</li>
            </ol>
            <Button href={TESTFLIGHT_URL} size="lg" data-testid="download-ios-link">
              {t('iosCta')}
            </Button>
          </div>
        </Card>

        <Card data-testid="download-android">
          <div className="flex flex-col gap-3">
            <h2 className="text-heading">{t('androidTitle')}</h2>
            {ANDROID_PLAY_URL ? (
              <ol className="list-decimal space-y-1 pl-5 text-body text-[var(--color-text-secondary)]">
                <li>{t('playStep1')}</li>
                <li>{t('playStep2')}</li>
              </ol>
            ) : (
              <ol className="list-decimal space-y-1 pl-5 text-body text-[var(--color-text-secondary)]">
                <li>{t('apkStep1')}</li>
                <li>{t('apkStep2')}</li>
                <li>{t('apkStep3')}</li>
              </ol>
            )}
            <Button href={appLinkFor('android')} size="lg" variant="accent" data-testid="download-android-link">
              {ANDROID_PLAY_URL ? t('playCta') : t('apkCta')}
            </Button>
            {ANDROID_PLAY_URL ? (
              <Button href={ANDROID_APK_PATH} size="md" variant="secondary" data-testid="download-android-apk-link">
                {t('apkSideload')}
              </Button>
            ) : null}
          </div>
        </Card>

        <Card data-testid="download-android-beta">
          <div className="flex flex-col gap-3">
            <h2 className="text-heading">{t('betaTitle')}</h2>
            <p className="text-body text-[var(--color-text-secondary)]">
              {ANDROID_PLAY_URL ? t('betaPlayCopy') : t('betaSetupCopy')}
            </p>
            <AndroidBetaSignup />
          </div>
        </Card>
      </PageLayout>
    </>
  );
}
