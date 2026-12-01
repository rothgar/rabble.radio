// tests/lib/apps.test.ts

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANDROID_APK_PATH, TESTFLIGHT_URL, appLinkFor, detectMobilePlatform } from '@/lib/apps';

const PLAY_OPT_IN_URL = 'https://play.google.com/apps/testing/radio.rabble.android';

afterEach(() => vi.unstubAllEnvs());

/** The two URLs are module-level constants, so a configured env needs a fresh import. */
async function importApps(): Promise<typeof import('@/lib/apps')> {
  vi.resetModules();
  return import('@/lib/apps');
}

describe('detectMobilePlatform', () => {
  it('spots iPhones, iPads, touch Macs (iPadOS) and Android phones', () => {
    expect(detectMobilePlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('ios');
    expect(detectMobilePlatform('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)')).toBe('ios');
    expect(detectMobilePlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe('ios');
    expect(detectMobilePlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBeNull();
    expect(detectMobilePlatform('Mozilla/5.0 (Linux; Android 15; SM-F956U)')).toBe('android');
    expect(detectMobilePlatform('Mozilla/5.0 (X11; Linux x86_64)')).toBeNull();
    expect(detectMobilePlatform('')).toBeNull();
  });

  it('links each platform to its install path', () => {
    expect(appLinkFor('ios')).toBe(TESTFLIGHT_URL);
    expect(TESTFLIGHT_URL).toMatch(/^https:\/\/testflight\.apple\.com\/join\//);
    expect(appLinkFor('android')).toBe(ANDROID_APK_PATH);
  });
});

describe('the Android install link', () => {
  it('goes to the Play track when one is configured', async () => {
    vi.stubEnv('NEXT_PUBLIC_ANDROID_PLAY_URL', PLAY_OPT_IN_URL);
    const apps = await importApps();
    expect(apps.appLinkFor('android')).toBe(PLAY_OPT_IN_URL);
    expect(apps.appLinkFor('ios')).toBe(TESTFLIGHT_URL);
  });

  it('still goes to the APK when no Play track is configured', async () => {
    vi.stubEnv('NEXT_PUBLIC_ANDROID_PLAY_URL', '');
    const apps = await importApps();
    expect(apps.appLinkFor('android')).toBe(ANDROID_APK_PATH);
  });
});
