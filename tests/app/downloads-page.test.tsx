// tests/app/downloads-page.test.tsx

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import DownloadsPage from '@/app/downloads/page';

const PLAY_OPT_IN_URL = 'https://play.google.com/apps/testing/radio.rabble.android';

vi.mock('@/components/SiteHeaderServer', () => ({ SiteHeader: () => null }));

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

/** The page statically imports the Play/APK constants, so a configured env needs a fresh import. */
async function importDownloadsPage(): Promise<typeof DownloadsPage> {
  vi.resetModules();
  return (await import('@/app/downloads/page')).default;
}

describe('/downloads', () => {
  it('links the TestFlight public link and the APK', () => {
    render(<DownloadsPage />);
    expect(screen.getByTestId('download-ios-link').getAttribute('href')).toContain('testflight.apple.com/join/');
    expect(screen.getByTestId('download-android-link').getAttribute('href')).toBe('/downloads/rabble-android.apk');
  });

  it('describes hosting and installing without naming a device', () => {
    render(<DownloadsPage />);
    expect(screen.getByText(/^Listen, react, and take the stage from anywhere/)).toBeTruthy();
    expect(screen.getByText(/Download the APK below onto the Android device you'll listen on\./)).toBeTruthy();
  });

  it('offers the Android Play Store beta sign-up', () => {
    render(<DownloadsPage />);
    expect(screen.getByTestId('download-android-beta')).toBeTruthy();
    expect(screen.getByTestId('beta-signup-email')).toBeTruthy();
  });

  it('links the Play track and keeps the APK as a sideload fallback once configured', async () => {
    vi.stubEnv('NEXT_PUBLIC_ANDROID_PLAY_URL', PLAY_OPT_IN_URL);
    const Page = await importDownloadsPage();
    render(<Page />);
    expect(screen.getByTestId('download-android-link').getAttribute('href')).toBe(PLAY_OPT_IN_URL);
    expect(screen.getByTestId('download-android-apk-link').getAttribute('href')).toBe('/downloads/rabble-android.apk');
    expect(screen.getByText(/open the link on the device you'll listen on once approved\./)).toBeTruthy();
  });
});
