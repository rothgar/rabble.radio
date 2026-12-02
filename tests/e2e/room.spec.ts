import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { sealData } from 'iron-session';
import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

// The live room is signed-in-only for reactions and raised hands: an
// anonymous listener gets "Sign in to speak" instead of the raise-hand
// button, and POST /api/spaces/:id/reactions 401s without a session
// (see the #357 triage comment). Both demo listeners here are seeded,
// signed-in Bluesky sessions sealed the same way the real OAuth callback
// would, per the verify-recipes skill.
const SESSION_COOKIE = 'bs_spaces_session';

interface D1Row {
  results: Record<string, string>[];
}

function d1(sql: string): Record<string, string>[] {
  const out = execFileSync(
    'pnpm',
    ['exec', 'wrangler', 'd1', 'execute', 'rabble-dev', '--local', '--json', '--command', sql],
    { encoding: 'utf8' }
  );
  const [row] = JSON.parse(out) as D1Row[];
  return row.results;
}

function sessionSecret(): string {
  const line = readFileSync('.env.local', 'utf8')
    .split('\n')
    .find((l) => l.startsWith('SESSION_SECRET='));
  if (!line) throw new Error('SESSION_SECRET not found in .env.local');
  return line.slice('SESSION_SECRET='.length).trim();
}

let liveShowId: string;
let listenerA: { did: string; handle: string };
let listenerB: { did: string; handle: string };

test.beforeAll(() => {
  const [show] = d1("select id, hostId from Space where status='live' limit 1");
  liveShowId = show.id;

  const demoUsers = d1(
    "select did, handle from User where did like 'did:plc:demo%' order by did"
  ) as { did: string; handle: string }[];
  const [a, b] = demoUsers.filter((u) => u.did !== show.hostId);
  listenerA = a;
  listenerB = b;
});

async function signedInContext(browser: Browser, user: { did: string; handle: string }): Promise<BrowserContext> {
  const context = await browser.newContext();
  const sealed = await sealData(
    { bluesky: { did: user.did, handle: user.handle } },
    { password: sessionSecret() }
  );
  await context.addCookies([
    { name: SESSION_COOKIE, value: sealed, url: 'http://localhost:3000' },
  ]);
  return context;
}

/** Joins the room and waits past the "Connecting…" round trip. */
async function joinRoom(page: Page): Promise<void> {
  await page.goto(`/show/${liveShowId}`);
  await page.getByTestId('join-button').click();
  await expect(page.getByTestId('space-room')).toBeVisible();
  // "space-room" mounts before room.connect() resolves (#357 triage); the
  // listener count is the DOM-visible signal that the LiveKit connection,
  // not just the join API call, actually completed.
  await expect(page.getByTestId('room-listener-count')).toHaveText(/\d+ listening/, {
    timeout: 15_000,
  });
}

test('a signed-in listener reaches a connected room', async ({ browser }) => {
  const context = await signedInContext(browser, listenerA);
  const page = await context.newPage();
  await joinRoom(page);
  await expect(page.getByTestId('live-tag')).toBeVisible();
  await context.close();
});

test('a listener is never prompted for microphone access', async ({ browser }) => {
  const context = await signedInContext(browser, listenerA);
  await context.addInitScript(() => {
    (window as unknown as { __getUserMediaCalls: number }).__getUserMediaCalls = 0;
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (constraints) => {
      (window as unknown as { __getUserMediaCalls: number }).__getUserMediaCalls += 1;
      return original(constraints);
    };
  });
  const page = await context.newPage();
  await joinRoom(page);
  // Give the room a moment to settle (attribute sync, profile fetch) before
  // asserting the negative.
  await page.waitForTimeout(1000);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __getUserMediaCalls: number }).__getUserMediaCalls))
    .toBe(0);
  await context.close();
});

test('a reaction and a raised hand propagate between two signed-in listeners', async ({ browser }) => {
  const contextA = await signedInContext(browser, listenerA);
  const contextB = await signedInContext(browser, listenerB);
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();

  await joinRoom(pageA);
  await joinRoom(pageB);

  // A reacts; B (never the sender, see SpaceRoom's handleRemoteReaction)
  // sees the server-broadcast LiveKit data message float from A's avatar.
  await pageA.getByTestId('reaction-🎉').click();
  await expect(pageB.getByTestId('floating-reaction-emoji')).toHaveText('🎉', {
    timeout: 5_000,
  });

  // A raises a hand; the hand is a LiveKit participant attribute, so B's
  // audience bubble for A picks it up without a reload.
  await pageA.getByTestId('bottom-bar-raise-hand').click();
  await expect(pageB.getByTestId(`audience-bubble-hand-${listenerA.did}`)).toBeVisible({
    timeout: 10_000,
  });

  await contextA.close();
  await contextB.close();
});
