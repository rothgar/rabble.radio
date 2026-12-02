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
  // The webServer below only waits on '/' before the suite starts: '/show/[id]'
  // and the join route are each still cold the first time a test hits them
  // (Next dev compiles per-route, and createRoom() in src/lib/livekit.ts pays
  // for its first round trip to LiveKit too — the same cost deploy.yml's
  // ios-tests job warms up explicitly before XCTest boots, issue #212). A CI
  // step could start `pnpm dev` itself and curl-warm those routes ahead of
  // time (reuseExistingServer below would let this webServer reuse it, no
  // port collision), but a retry is simpler: it hits the route already
  // compiled from the failed attempt, same as deploy.yml's own warm()
  // retries.
  retries: process.env.CI ? 2 : 0,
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
