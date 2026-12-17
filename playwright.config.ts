import { defineConfig, devices } from '@playwright/test';
import { execSync } from 'node:child_process';

const systemChromium = (() => {
  try {
    return execSync('which chromium', { encoding: 'utf8' }).trim() || undefined;
  } catch {
    return undefined;
  }
})();

// The system Chromium binary (when present) is pinned for the Chromium
// projects only. WebKit and Firefox must launch Playwright's own builds, so
// the executablePath is applied per-project rather than globally.
//
// The sandbox has no real audio device, so the host's mic access in the room
// tests intermittently fails with "Requested device not found"; that error
// banner pushes the room layout down and flaked the reaction-placement tests.
// A fake media device makes getUserMedia succeed (silence) so the room renders
// the way it does for a real user with a working mic. These are Chromium
// launch flags, so they only apply to the Chromium projects (light/dark); the
// WebKit project (iphone-webkit) has no equivalent flag and does not exhibit
// the flake.
const chromiumLaunch = {
  ...(systemChromium ? { executablePath: systemChromium } : {}),
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
};

export default defineConfig({
  testDir: './tests/e2e',
  // Playwright schedules tests from different projects across its worker pool
  // in parallel, so the two projects that run room.spec.ts (light and
  // iphone-webkit) could otherwise execute it at the same time. They share one
  // local LiveKit room and a fixed set of demo identities, so concurrent runs
  // let their participants replace each other mid-test (observed as flaky
  // light-project room tests when run with workers > 1). One worker keeps
  // every project's room.spec.ts exclusive.
  workers: 1,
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
  },
  projects: [
    { name: 'light', use: { ...devices['Pixel 7'], colorScheme: 'light', launchOptions: chromiumLaunch } },
    // room.spec.ts drives two signed-in demo identities through the shared
    // local LiveKit room; running it again from this project at the same
    // time would reuse those same identities concurrently and the two
    // runs' participants would replace each other mid-test. Its
    // assertions don't depend on colour scheme, so it only runs once.
    { name: 'dark', use: { ...devices['Pixel 7'], colorScheme: 'dark', launchOptions: chromiumLaunch }, testIgnore: '**/room.spec.ts' },
    // WebKit (the Safari engine) on an iPhone, light scheme: the real
    // mobile-Safari target. Runs the full suite, including room.spec.ts.
    { name: 'iphone-webkit', use: { ...devices['iPhone 15'], browserName: 'webkit', colorScheme: 'light' } },
    // Desktop Firefox: a second engine to catch cross-browser regressions the
    // Chromium/WebKit pair would not surface. room.spec.ts is skipped here: in
    // this offline sandbox the LiveKit server advertises only Docker-bridge
    // host candidates (e.g. 172.22.0.7) and its STUN servers are unreachable,
    // so with no TURN fallback Firefox's ICE finds no usable candidate pair
    // ("WebRTC: ICE failed, add a TURN server") and the PeerConnection/data
    // channel never open. Chromium and WebKit connect fine with the same
    // candidates, so this is a Firefox-specific ICE limitation of this
    // environment, not an app bug (#824); the browser-agnostic home.spec.ts
    // still runs.
    { name: 'firefox-desktop', use: { ...devices['Desktop Firefox'], browserName: 'firefox' }, testIgnore: '**/room.spec.ts' },
    // Dark-appearance counterparts of the two new engine projects, so a
    // Safari- or Firefox-specific dark-mode regression is caught too (dark is
    // a first-class appearance, not just a Chromium concern). They run only the
    // browser-agnostic home.spec.ts: room.spec.ts is colour-agnostic and is
    // already covered by the light projects above, so re-running it here would
    // only add time.
    { name: 'iphone-webkit-dark', use: { ...devices['iPhone 15'], browserName: 'webkit', colorScheme: 'dark' }, testIgnore: '**/room.spec.ts' },
    { name: 'firefox-desktop-dark', use: { ...devices['Desktop Firefox'], browserName: 'firefox', colorScheme: 'dark' }, testIgnore: '**/room.spec.ts' },
  ],
  webServer: {
    command: 'pnpm dev --port 3000',
    url: 'http://localhost:3000/',
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
