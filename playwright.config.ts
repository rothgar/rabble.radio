import { defineConfig, devices } from '@playwright/test';
import { execSync } from 'node:child_process';

const systemChromium = (() => {
  try {
    return execSync('which chromium', { encoding: 'utf8' }).trim() || undefined;
  } catch {
    return undefined;
  }
})();

export default defineConfig({
  testDir: './tests/e2e',
  use: {
    baseURL: 'http://localhost:3000',
    launchOptions: systemChromium ? { executablePath: systemChromium } : undefined,
  },
  projects: [
    { name: 'light', use: { ...devices['Pixel 7'], colorScheme: 'light' } },
    // room.spec.ts drives two signed-in demo identities through the shared
    // local LiveKit room; running it again from this project at the same
    // time would reuse those same identities concurrently and the two
    // runs' participants would replace each other mid-test. Its
    // assertions don't depend on colour scheme, so it only runs once.
    { name: 'dark', use: { ...devices['Pixel 7'], colorScheme: 'dark' }, testIgnore: '**/room.spec.ts' },
  ],
  webServer: {
    command: 'pnpm dev --port 3000',
    url: 'http://localhost:3000/',
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
