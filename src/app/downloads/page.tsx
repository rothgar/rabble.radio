// src/app/downloads/page.tsx
//
// Get the apps. iOS installs through TestFlight's public link; Android goes
// to its Google Play opt-in link once one is configured, falling back to a
// direct APK download until then. Linked from the home page and the phone
// banner.

import type { Metadata } from 'next';
import type { ReactElement } from 'react';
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
  return (
    <>
      <SiteHeader />
      <PageLayout className="max-w-xl">
        <header className="flex flex-col gap-2">
          <h1 className="text-display">Get the Rabble app</h1>
          <p className="text-body text-[var(--color-text-secondary)]">
            Listen, react, and take the stage from anywhere. Both apps are test
            builds right now, updated often.
          </p>
        </header>

        <Card data-testid="download-ios">
          <div className="flex flex-col gap-3">
            <h2 className="text-heading">iPhone & iPad</h2>
            <ol className="list-decimal space-y-1 pl-5 text-body text-[var(--color-text-secondary)]">
              <li>Install Apple&apos;s free TestFlight app from the App Store.</li>
              <li>Open the link below on your iPhone or iPad and tap Install.</li>
              <li>TestFlight updates the app whenever a new build lands.</li>
            </ol>
            <Button href={TESTFLIGHT_URL} size="lg" data-testid="download-ios-link">
              Join on TestFlight
            </Button>
          </div>
        </Card>

        <Card data-testid="download-android">
          <div className="flex flex-col gap-3">
            <h2 className="text-heading">Android</h2>
            {ANDROID_PLAY_URL ? (
              <ol className="list-decimal space-y-1 pl-5 text-body text-[var(--color-text-secondary)]">
                <li>Request access below, then open the link on the device you&apos;ll listen on once approved.</li>
                <li>Google Play installs the app and keeps it updated.</li>
              </ol>
            ) : (
              <ol className="list-decimal space-y-1 pl-5 text-body text-[var(--color-text-secondary)]">
                <li>Download the APK below onto the Android device you&apos;ll listen on.</li>
                <li>Open it and allow installs from your browser if asked.</li>
                <li>Download again to update; it installs over the old build.</li>
              </ol>
            )}
            <Button href={appLinkFor('android')} size="lg" variant="accent" data-testid="download-android-link">
              {ANDROID_PLAY_URL ? 'Join on Google Play' : 'Download the APK'}
            </Button>
            {ANDROID_PLAY_URL ? (
              <Button href={ANDROID_APK_PATH} size="md" variant="secondary" data-testid="download-android-apk-link">
                Or sideload the APK
              </Button>
            ) : null}
          </div>
        </Card>

        <Card data-testid="download-android-beta">
          <div className="flex flex-col gap-3">
            <h2 className="text-heading">Android on Google Play</h2>
            <p className="text-body text-[var(--color-text-secondary)]">
              {ANDROID_PLAY_URL
                ? "Android is live on Google Play as a closed test. Leave your email and we'll add you once your request is reviewed — no automatic enrollment."
                : "We're setting up a closed beta on Google Play. Leave your email and we'll add you once it opens — no automatic enrollment, a person reviews every request."}
            </p>
            <AndroidBetaSignup />
          </div>
        </Card>
      </PageLayout>
    </>
  );
}
