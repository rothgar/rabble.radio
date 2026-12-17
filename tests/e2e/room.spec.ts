import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { sealData } from 'iron-session';
import {
  test,
  expect,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
  type TestInfo,
} from '@playwright/test';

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
let hostUser: { did: string; handle: string };

test.beforeAll(() => {
  const [show] = d1("select id, hostId from Space where status='live' limit 1");
  liveShowId = show.id;

  const demoUsers = d1(
    "select did, handle from User where did like 'did:plc:demo%' order by did"
  ) as { did: string; handle: string }[];
  const [a, b] = demoUsers.filter((u) => u.did !== show.hostId);
  listenerA = a;
  listenerB = b;
  [hostUser] = demoUsers.filter((u) => u.did === show.hostId);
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
  // "space-room" mounts before room.connect() resolves, and the listener
  // count can't tell a live connection from a dead one: a healthy solo
  // listener and one whose PeerConnection never opened both read
  // "0 listening". The room's own connection state can.
  await expect(page.getByTestId('space-room')).toHaveAttribute(
    'data-connection-state',
    'connected',
    { timeout: 15_000 },
  );
}

interface ReactionSpawn {
  /** Where the chip pops in, read from its own inline left/top — float-up
   * only ever translates it further up from here — in viewport pixels. */
  x: number;
  y: number;
  /** The sender's avatar tile, the point the design brief says it comes from,
   * in the same viewport coordinates, or null when it isn't rendered. */
  avatar: { x: number; y: number; width: number; height: number } | null;
  /** The fixed room footer, which the fallback currently rises out of. */
  footer: { x: number; y: number; width: number; height: number } | null;
  viewport: { width: number; height: number };
}

/**
 * Tap `emoji` on `tapPage` and read where the chip popped in on `page` (the
 * same page for your own reaction, another screen for one you received),
 * against the sender's avatar tile there and that page's room footer.
 * `scrollToAvatar` brings the tile on screen first; without it the page stays
 * where the room left it, which is how the reaction bar is actually tapped.
 */
async function measureReactionSpawn({
  tapPage,
  page,
  avatar,
  emoji,
  testInfo,
  scrollToAvatar = true,
}: {
  tapPage: Page;
  page: Page;
  avatar: Locator;
  emoji: string;
  testInfo: TestInfo;
  scrollToAvatar?: boolean;
}): Promise<ReactionSpawn> {
  if (scrollToAvatar) await avatar.scrollIntoViewIfNeeded();
  const avatarBox = await avatar
    .first()
    .evaluate((el) => {
      const r = (el as HTMLElement).getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    })
    .catch(() => null);
  const footer = page.getByTestId('bottom-control-bar');
  const footerBox = (await footer.count()) > 0 ? await footer.boundingBox() : null;

  await tapPage.getByTestId(`reaction-${emoji}`).click();
  const chip = page.getByTestId('floating-reaction-emoji').first();
  await expect(chip, 'the reaction reached this screen').toBeVisible({ timeout: 8_000 });
  const spawn = await chip.evaluate((el) => {
    const holder = (el as HTMLElement).closest('.animate-float-up') as HTMLElement;
    return { x: Number.parseFloat(holder.style.left), y: Number.parseFloat(holder.style.top) };
  });

  const reading: ReactionSpawn = {
    ...spawn,
    avatar: avatarBox,
    footer: footerBox,
    viewport: { width: page.viewportSize()!.width, height: page.viewportSize()!.height },
  };
  await testInfo.attach('reaction spawn versus avatar', {
    body: JSON.stringify(reading),
    contentType: 'application/json',
  });
  return reading;
}

/** The chip comes out of the sender's avatar: centred on it horizontally and
 * popping in at its top. When the avatar sits behind the sticky footer the
 * chip is lifted to just above the bar, still in the avatar's column, so it
 * reads as rising from that column rather than from behind the control bar;
 * when the avatar is already clear of the footer the chip simply rises from
 * it. Either way, when the avatar is above the footer the chip must clear it. */
function expectSpawnedFromAvatar(spawn: ReactionSpawn): void {
  expect(spawn.avatar, 'the sender avatar tile is rendered').not.toBeNull();
  const avatar = spawn.avatar!;
  expect(Math.abs(spawn.x - (avatar.x + avatar.width / 2))).toBeLessThanOrEqual(28);
  expect(Math.abs(spawn.y - avatar.y)).toBeLessThanOrEqual(40);
  // Only demand clearance of the footer when the avatar is actually above it;
  // when the avatar is behind the footer the chip is meant to rise from there.
  if (spawn.footer && avatar.y < spawn.footer.y) {
    expect(spawn.y).toBeLessThan(spawn.footer.y - 8);
  }
}

/** The avatar tile is off screen (or near the top), so the chip cannot start
 * at it — but it still belongs to that sender: it rises in the avatar's
 * column, above the footer, never out of the footer itself. */
function expectSpawnedInTheSenderColumn(spawn: ReactionSpawn): void {
  expect(spawn.avatar, 'the sender avatar tile is rendered').not.toBeNull();
  const avatar = spawn.avatar!;
  expect(Math.abs(spawn.x - (avatar.x + avatar.width / 2))).toBeLessThanOrEqual(28);
  if (spawn.footer) expect(spawn.y).toBeLessThan(spawn.footer.y - 8);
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

test("a listener's own reaction floats up from their own avatar", async ({ browser }, testInfo) => {
  const context = await signedInContext(browser, listenerA);
  const page = await context.newPage();
  await joinRoom(page);

  const avatar = page.locator('[data-local-avatar="true"]');
  const spawn = await measureReactionSpawn({
    tapPage: page,
    page,
    avatar,
    emoji: '🎉',
    testInfo,
    scrollToAvatar: false,
  });
  expectSpawnedFromAvatar(spawn);

  await context.close();
});

test("the host's own reaction floats up from their stage avatar", async ({ browser }, testInfo) => {
  const context = await signedInContext(browser, hostUser);
  const page = await context.newPage();
  await joinRoom(page);

  const avatar = page.locator('[data-local-avatar="true"]');
  const spawn = await measureReactionSpawn({
    tapPage: page,
    page,
    avatar,
    emoji: '❤️',
    testInfo,
    scrollToAvatar: false,
  });
  expectSpawnedFromAvatar(spawn);

  await context.close();
});

test('a reaction tapped from the room footer still rises in the sender\'s avatar column', async ({
  browser,
}, testInfo) => {
  const contextA = await signedInContext(browser, listenerA);
  const contextB = await signedInContext(browser, listenerB);
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();

  await joinRoom(pageA);
  await joinRoom(pageB);

  const avatar = pageB.getByTestId(`audience-bubble-avatar-${listenerA.did}`);
  const spawn = await measureReactionSpawn({
    tapPage: pageA,
    page: pageB,
    avatar,
    emoji: '🎉',
    testInfo,
    scrollToAvatar: false,
  });
  expectSpawnedFromAvatar(spawn);

  await contextA.close();
  await contextB.close();
});

test("a listener's reaction rises from their avatar on the host's screen", async ({ browser }, testInfo) => {
  const hostContext = await signedInContext(browser, hostUser);
  const listenerContext = await signedInContext(browser, listenerB);
  const hostPage = await hostContext.newPage();
  const listenerPage = await listenerContext.newPage();
  await joinRoom(hostPage);
  await joinRoom(listenerPage);

  // The host's "Listening" section is a list of rows (AudienceRows), and the
  // room finds a remote sender's tile by its avatar test id — the one thing
  // that row did not have, so the reaction landed in the footer instead.
  const row = hostPage.getByTestId(`audience-row-${listenerB.did}`);
  await expect(row, 'the listener is listed in the host Listening section').toBeVisible({
    timeout: 15_000,
  });
  // Measure the same element the room itself spawns from — it looks the
  // sender up by `[data-testid$="-avatar-<did>"]` — rather than the row's
  // first child. The avatar is no longer that child: issue #585 wraps it in
  // a `PlanRing` span, so `> div` silently became the name column and this
  // read the spawn as 145px off a tile it was actually centred on.
  const avatar = row.getByTestId(`audience-row-avatar-${listenerB.did}`);

  const spawn = await measureReactionSpawn({
    tapPage: listenerPage,
    page: hostPage,
    avatar,
    emoji: '❤️',
    testInfo,
  });
  expectSpawnedInTheSenderColumn(spawn);

  await hostContext.close();
  await listenerContext.close();
});
