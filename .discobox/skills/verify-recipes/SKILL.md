---
name: verify-recipes
description: How to verify a rabble.radio change at runtime inside a discobox — the web app on :3000 against the local D1 with demo shows, the LiveKit dev server for the live room, headless Chromium screenshots in light and dark mode at phone width, anonymous listener joins through the API, the Android app in the emulator, the iOS app on the Mac mini's simulator over MCP, and what cannot run in a box (Bluesky login, deploys). The generic `verify` skill reads this first. Use when verifying a change, reproducing a reported bug, or taking the screenshots a PR needs.
---

# Verifying rabble.radio in a box

The product is the web app (Next.js on Cloudflare Workers; in a box it runs
under `next dev` against a local D1). A change is verified when the running
app, driven through its pages or API routes, shows the new behaviour.

## What the box already has

`.discobox/scripts/pre-harness` ran before you started: dependencies, the
Prisma client, the local D1 migrated and seeded with demo hosts and shows,
and `.env.local` with a dev session secret and LiveKit dev credentials.
Two services start at boot (`discobox admin service ls` to check, `logs` to read):

| Service | What | Check |
|---|---|---|
| `web` | `pnpm dev --port 3000` | `curl -s localhost:3000/api/health` |
| `livekit` | LiveKit server in dev mode on `:7880` (`devkey` / `secret`) | `curl -s -o /dev/null -w '%{http_code}\n' localhost:7880` |

If `web` is not up, `pnpm dev --port 3000` in a terminal does the same thing.
It hot-reloads, so edits are live without a restart.

`discobox admin service ls`/`logs` may refuse with a 403 (`discoboxApi` not
set on the box). The server's own structured logs (`src/lib/logger.ts`) are
still readable straight from disk: Next.js writes them to
`.next/dev/logs/next-development.log` (each line a `{timestamp, source,
level, message}` wrapper; `message` is the logger's own JSON string for a
`logger.*` call). `tail`/`grep` it directly instead of trying a second
`pnpm dev` on another port — Next refuses to run two dev servers against the
same project and just points you at the existing one's log file.

To drive the Prisma/D1 layer itself outside the running app (e.g. to see
exactly what a real Prisma error looks like, or to check a client extension
hook fires for a call shape the running routes don't exercise), get a real
`D1Database` binding in a throwaway Node script with `wrangler`'s
`getPlatformProxy({ configPath: 'wrangler.jsonc' })` (`proxy.env.DB`), then
construct `new PrismaClient({ adapter: new PrismaD1(db) })` directly — no
need for `next dev` or a request context. Run the script from inside the
repo root (bare `import`s need its `node_modules`); delete it afterwards.

## Verifying custom-worker.ts (security headers, downloads)

`next dev` (the `web` boot service) never runs `custom-worker.ts` — that
file only wraps `.open-next/worker.js`'s `fetch`, which exists after an
OpenNext build. Anything added there (`withSecurityHeaders`, the R2
download fast path) is invisible on `:3000`; a `curl` against it there will
not show the header or behaviour you just added. Build and preview the real
Worker instead:

```bash
pnpm cf:build                                  # ~2-3 min; OpenNext + the Workers bundle
nohup pnpm exec opennextjs-cloudflare preview > /tmp/cf-preview.log 2>&1 &
sleep 8   # "Ready on http://localhost:8787"
curl -sD - -o /dev/null http://localhost:8787/ | grep -i content-security-policy
```

This runs under `wrangler dev` against the same local D1/LiveKit, on
`:8787`, alongside the `:3000` `next dev` service (different process, no
port clash). `logger.*` calls don't reliably land in `/tmp/cf-preview.log`
under wrangler's dev runtime; read them back from its local observability
API instead:

```bash
curl -s -X POST http://localhost:8787/cdn-cgi/local/explorer/api/local/observability/query \
  -H 'Content-Type: application/json' \
  -d '{"sql":"SELECT message, level FROM logs WHERE message LIKE '"'"'%your.event.name%'"'"' ORDER BY ts_ms DESC LIMIT 10"}'
```

`message` is a JSON-encoded array wrapping the logger's own JSON string.
Kill the preview (`pkill -f "opennextjs-cloudflare preview"`) and
`rm -rf .open-next` when done — neither belongs in the tree or left running.

## Data

The local D1 is SQLite under `.wrangler/state/`. Query it with wrangler:

```bash
pnpm exec wrangler d1 execute rabble-dev --local --command "select id, slug, title, status from Space order by createdAt desc limit 10"
pnpm exec wrangler d1 execute rabble-dev --local --command "select did, handle from User limit 10"
```

The seed (`node scripts/seed-demo.mjs --local`; `--remove` wipes it) creates
hosts `*.demo.rabble.rodeo` and shows with slugs starting `demo-`. Their rooms
are empty: joining shows an empty stage. Model names are in
`prisma/schema.prisma` (`Space` is a show, `ShowSession`, `ShowReaction`,
`StageInvite`, ...).

The seed's "live" demo spaces (`isLive=1`, e.g. `demo_space_1`) have **no
open `ShowSession`**: every row the seed gave them already has `endedAt`
set. Anything keyed off an open session (`getOpenSession`,
`removeListenLimitedListeners` → `getListenWindowUsage` via
`ShowParticipation`, the webhook's `recordJoin`/`recordLeave`) silently
no-ops against them. Going live for real through `POST .../live` needs a
genuine Bluesky `app.bsky.actor.status` publish, which this box can't
reach (`atproto_failed`), so open one directly instead, the shape
`live.ts`'s `start` would have:
`insert into ShowSession (id, spaceId, hostDid, startedAt, updatedAt)
values (...)` (both timestamps required — `updatedAt` has no default in
raw SQL despite `@updatedAt` in the schema). Delete it afterwards along
with anything written into it; it's not seed data.

Joining a room through the UI/API only mints a LiveKit token and connects
the real browser participant — it does **not** write `ShowParticipation`.
That only happens in `src/app/api/livekit/webhook/route.ts`'s
`participant_joined` handler, and the box's local LiveKit dev server never
calls it (no real event delivery). After joining for real, hand-sign that
webhook yourself (same recipe as "Driving the LiveKit webhook route"
below) with `{ event: 'participant_joined', room: { name: roomName },
participant: { identity } }` to get the row created, before trying to
read or mutate listen-limit/metrics state for that identity.

## Pages worth driving

| URL | Shows |
|---|---|
| `/` | Home: live and upcoming shows, hero, "Get the app" |
| `/shows`, `/stations`, `/hosts` | Listings |
| `/show/<id>` | A show page; "Join" enters the live room as an anonymous listener |
| `/downloads` | App downloads page |
| `/me` | Needs a Bluesky login (see below) |
| `/api/health` | `{status, checks: {db, livekit}}` |

The live room (`SpaceRoom`) is a client component that joins LiveKit; the
room UI, reactions, raised hands and stage controls are all in it.

## /sitemap.xml and /robots.txt (issue #502)

Both are Next.js `MetadataRoute` conventions (`src/app/sitemap.ts`,
`src/app/robots.ts`), so `curl -s localhost:3000/sitemap.xml` and
`curl -s localhost:3000/robots.txt` hit them directly — no build step, no
headless browser. The sitemap reflects live D1 state: it lists every
seeded demo show (`getSpacesForUser(null)`'s visibility rules apply, same
as `/stations`) and a station entry per tag in use, but the seed ships no
published podcast recordings, so its podcast-feed entries are empty by
default. To exercise those, flip a demo show's flag and give it a
published, `available` recording directly in D1 (`Recording.publishedAt`
and `updatedAt` need explicit values the same way `ShowSession` does, see
Data above):

```bash
pnpm exec wrangler d1 execute rabble-dev --local --command \
  "update Space set podcastFeedEnabled=1 where id='demo_space_1'"
pnpm exec wrangler d1 execute rabble-dev --local --command \
  "insert into Recording (id, spaceId, egressId, status, startedAt, endedAt, expiresAt, s3Key, s3Bucket, contentType, hostDid, published, publishedAt, createdAt, updatedAt) values ('verify-rec-1','demo_space_1','verify-egress-1','available','2026-12-01T10:00:00.000Z','2026-12-01T11:00:00.000Z','2026-12-31T10:00:00.000Z','recordings/verify.mp4','rabble-dev-recordings','audio/mpeg','did:plc:demo00000000000000000001',1,'2026-12-01T11:05:00.000Z','2026-12-01T10:00:00.000Z','2026-12-01T11:05:00.000Z')"
```

then re-`curl` the sitemap (both a `/podcast/<handle>/feed.xml` and a
`/podcast/<handle>/show/<id>/feed.xml` entry appear) and `curl -s
localhost:3000/show/demo_space_1 | grep -o '<link[^>]*rss[^>]*>'` for the
show page's RSS `<link rel="alternate">`. Setting that same show's
`audience` to anything but `'public'` drops both its own sitemap entry and
its podcast-feed entries, same invariant `visibleSpacesWhere` already
applies elsewhere. Delete the inserted row and reset the flags afterwards
— it's not seed data.

## Screenshots (headless Chromium)

For a flow `pnpm test:e2e` already covers (home, below), run that instead of
screenshotting by hand: `playwright.config.ts` drives the box's own
`chromium` against the `web` boot service and checks both light and dark in
one run. Reach for manual screenshots for everything the suite doesn't cover
yet. The WebKit and Firefox projects need system libraries that pre-harness
installs in the background on a new box: wait for
`~/.cache/rabble-browser-deps.done` (progress in
`/tmp/rabble-browser-deps.log`) before running them.

`chromium` is installed in the box (the `browser` feature; if it is not there
yet, wait a minute). Phone width first, then desktop; light and dark:

```bash
shot() { # shot OUT.png URL [extra chromium flags]
  local out=$1 url=$2; shift 2
  chromium --headless=new --no-sandbox --disable-gpu --hide-scrollbars \
    --window-size=390,844 --virtual-time-budget=8000 \
    --screenshot="$out" "$@" "$url" 2>/dev/null
}
shot /tmp/show.png "http://localhost:3000/show/$(pnpm exec wrangler d1 execute rabble-dev --local --json --command "select id from Space limit 1" | jq -r '.[0].results[0].id')"
```

The box has no CJK font installed by default, so a Japanese-locale screenshot
(`NEXT_LOCALE=ja`, issue #497) renders every kanji/kana glyph as a tofu box
even though the app's own font-stack fallback (`globals.css`) is correct —
`fc-list | grep -i noto` is empty until you `sudo apt-get install -y
fonts-noto-cjk` (one-time per box, ~60MB). Do this before judging any
Japanese-locale screenshot, or you'll flag a real page as broken glyphs when
it's really just the box missing a font Hiragino Sans/Yu Gothic/Noto Sans JP
real users have.

Then read the PNGs (your harness shows images) and check what the issue is
about, not just that something rendered. For desktop use `--window-size=1280,900`.
The theme toggle stores `rabble-theme` in `localStorage`; `--force-dark-mode`
exercises the system-default path, which is what most users see.

Keep screenshots out of the tree. Put the one frame that matters in the PR's
Evidence (upload it as a PR comment attachment or describe it), never under
`public/` or `docs/`.

## The live room

To verify a change in `ActiveRoomProvider` that depends on the room
surviving navigation (issue #418's join-while-hosting gate, PersistentShowBar,
the header's `connecting`/echo motion), a Playwright `page.goto()` between
two shows is a full page load — it remounts the root layout and loses the
provider's state, which masks exactly the bug you're trying to see. Click
through the app instead so Next.js's router does the navigation client-side:
join a show, click `[data-testid="nocturne-nav"] a` (the header logo, which
always links to `/stations`) or any other in-app `<Link>`, then drill into a
`/station/[tag]` page (`/stations`'s cards are genres, not shows — e.g.
`page.getByText('News & Politics').click()`) and `page.getByRole('link',
{ name: /<show title>/i })` to reach a second show's page without losing the
first room's connection.

Anonymous listeners join without a login:

```bash
ID=$(pnpm exec wrangler d1 execute rabble-dev --local --json --command "select id from Space where status='live' limit 1" | jq -r '.[0].results[0].id')
curl -s -X POST localhost:3000/api/spaces/$ID/join -H 'content-type: application/json' -d '{}' | jq '{role, anonymous, wsUrl}'
```

A `token` and `wsUrl: ws://localhost:7880` means the app and LiveKit agree.
To watch the room UI itself, screenshot `/show/<id>` after clicking Join, or
drive it with Chromium's DevTools protocol with fake media devices:
`--use-fake-ui-for-media-stream --use-fake-device-for-media-stream`.
Reactions, raised hands and stage changes travel as LiveKit data messages and
participant attributes (`hand=1`), so two headless pages in the same room
can see each other's state.

Audio itself (someone actually speaking) has no headless surface: say so in
the PR when a change is about audio quality or device handling.

### Page-lifecycle behaviour (pagehide/freeze/visibilitychange, Media Session)

A change to how the room reacts to the page backgrounding (issue #382) runs
for real in headless Chromium over raw CDP (`--remote-debugging-port`, then
`Runtime.evaluate` through its WebSocket — Node 22+'s global `WebSocket`
needs no package): navigate, click Listen, then
`window.dispatchEvent(new Event('pagehide'))` / `('freeze')` and read back
`document.querySelectorAll('audio').length` plus the console (`connection
state changed: connected -> disconnected` is unambiguous when a disconnect
really happened; its absence after the event is the proof it didn't). The
authoritative source is the LiveKit dev server's own logs, not the page:
`docker logs -f rabble-livekit | grep -iE
'RemoveParticipant|signal connection closed'` (it's the `rabble-livekit`
container the `livekit` boot service runs) — a real disconnect always shows
up there, a merely-reactive React state change might not.

To check Media Session wiring (lock-screen controls), inject a capture shim
before navigation (`Page.addScriptToEvaluateOnNewDocument`) that wraps
`navigator.mediaSession.setActionHandler` to stash each handler on
`window.__mediaHandlers`, then invoke the real handler the app registered
(`window.__mediaHandlers.pause()`) the same way the OS would — this calls
the app's actual code, not a mock. `navigator.mediaSession.playbackState`
reflects the result immediately. The demo seed rooms have no second,
actually-publishing participant, so a mute path that goes through
`RemoteTrackPublication.setEnabled` (a signal round trip, not a plain
`audio.muted`) can't be exercised end-to-end in a box; say so rather than
claiming it.

## Driving the LiveKit webhook route (src/app/api/livekit/webhook)

The box's local LiveKit server runs plain `livekit-server --dev --bind
0.0.0.0` (no config file), so it never calls the app's webhook route itself —
there's no real `participant_left` to observe. Hand-sign one instead; the
route's own signature check (`WebhookReceiver.receive`, HS256 JWT with an
`iss` matching `LIVEKIT_API_KEY` and a `sha256` claim of the body) verifies a
correctly-built request exactly the same as a real one from LiveKit:

```js
import { SignJWT } from 'jose';               // already a dependency
import { createHash } from 'node:crypto';
const body = JSON.stringify({ event: 'participant_left', room: { name: `space-${spaceId}` }, participant: { identity } });
const sha256 = createHash('sha256').update(body).digest('base64');
const token = await new SignJWT({ sha256 }).setProtectedHeader({ alg: 'HS256' })
  .setIssuer('devkey').setExpirationTime('5m').sign(new TextEncoder().encode('secret'));
await fetch('http://localhost:3000/api/livekit/webhook', {
  method: 'POST', headers: { 'content-type': 'application/webhook+json', authorization: token }, body,
});
```

Run this as a standalone script in the repo root (bare `import 'jose'` needs
its `node_modules`), not pasted into `node -e`. `getRoomParticipantSummary`
answers `{speakers: 0, listeners: 0}` for any room LiveKit has never created
(`src/lib/livekit.ts`), so a `Space` row with no real LiveKit room behind it
already exercises the "stage empty" path for real — no need to connect an
actual participant to prove the never-aired/off-air/on-air branches fire and
mutate the real local D1 (insert a throwaway `Space` row — and a
`ShowSession` row too for the on-air case, since `endLiveShow` closes the
open session — then read the row back after the ~10s confirmation window).
Delete the throwaway rows afterward; they're not seed data.

To drive the over-limit eviction (`listenLimitStatusFor`, issue #583), join
a live demo show for real (through the UI or `POST .../join`) so a genuine
LiveKit participant connects, then hand-sign `participant_joined` once to
get the `ShowParticipation` row created (needs an open `ShowSession`, as
above — a live demo space's own session is already closed, so open a
throwaway one first). Push that row over the free plan's weekly cap
directly in D1 (`update ShowParticipation set listenSeconds=20000,
listenSince=null where identity=...`; `20000` clears the 14400s/4h free cap
regardless of plan tuning) and hand-sign `participant_joined` again: the
response reads `{"evicted":"listen_limit"}`, and the real participant is
gone from `RoomServiceClient.listParticipants` and sees a `client leave
request` on its own connection. Delete the throwaway session/participation
rows afterward.

## Driving custom-worker.ts (the deployed Worker entrypoint)

`next dev` never runs `custom-worker.ts` — it only runs the Next.js app, so a
fix that depends on `custom-worker.ts` answering a path before Next.js sees it
(the content-length-stripping workaround `src/lib/downloads.ts` and
`src/lib/music.ts` share, issues #192/#194) can't be verified on :3000. The
unpatched behaviour (no `content-length`) will still reproduce there, which is
expected, not a regression.

To drive the real entrypoint, build and preview it locally:

```bash
pnpm cf:build                                            # opennextjs-cloudflare build
pnpm exec wrangler dev --local --port 8787 --config wrangler.jsonc &
```

This is the actual `.open-next/worker.js` + `custom-worker.ts`, under
`workerd`, with the same local D1/R2/LiveKit bindings `next dev` uses. The R2
buckets this builds against (`rabble-dev-recordings`) are empty of anything
under `music/` or `builds/`: upload a throwaway object first —

```bash
pnpm exec wrangler r2 object put rabble-dev-recordings/music/<file> --local --file=/path/to/some.mp3
curl -sI http://localhost:8787/music/<file>          # content-length now present
curl -sI -X HEAD http://localhost:8787/music/<file>
curl -sD - -o /dev/null -r 0-99 http://localhost:8787/music/<file>
pnpm exec wrangler r2 object delete rabble-dev-recordings/music/<file> --local   # clean up after
```

`rm -rf .open-next` afterwards; it's a build artifact, not meant to be
committed. `pkill -f "wrangler dev"` to stop the preview — it binds its own
port, so it doesn't conflict with the boot `web` service on :3000.

Gotcha found verifying #194: a bare `%` anywhere in the path 500s under this
local Worker runtime, on routes that don't touch R2 at all (`/station/%`,
`/show/%`) — the OpenNext/Workers runtime itself faults on the malformed
request before any route code runs, even one with its own decode guard. The
same path 400s cleanly under `next dev`. This is pre-existing and generic,
not something a single route's code can fix; Cloudflare's edge likely never
forwards a malformed percent-sequence this far in real traffic anyway, since
`wrangler dev --local` has no edge in front of `workerd`. Don't chase it as
part of an unrelated route fix.

## What needs a logged-in user

Login is Bluesky OAuth against a real account; a box has none. But a session
is just a sealed `bs_spaces_session` cookie (`src/lib/session.ts`, iron-session,
password = `SESSION_SECRET` from `.env.local`) — you can seal one yourself for
a seeded demo user (`did:plc:demo...`) and drive host-only API routes and
pages for real, with no app change:

```bash
node -e "
const { sealData } = require('./node_modules/.pnpm/iron-session@9.0.1/node_modules/iron-session/dist/index.js');
sealData({ bluesky: { did: 'did:plc:demo00000000000000000003', handle: 'priya.demo.rabble.rodeo' } },
  { password: process.argv[1] }).then(console.log);
" "$(grep '^SESSION_SECRET' .env.local | cut -d= -f2-)"
# -> Fe26.2*... ; then: curl -b "bs_spaces_session=$COOKIE" http://localhost:3000/api/me/shows
```

(adjust the `iron-session@9.0.1` path to whatever `pnpm list iron-session`
resolves). This is not a bypass — it's the same cookie the real OAuth
callback would set — so it's fine to use for verification; still don't add a
login bypass or dev-only auth route to the app itself.

**`/admin` and its API routes** additionally need that session's DID in
`ADMIN_DIDS`: append `ADMIN_DIDS=<did>` to `.env.local` (`next dev` restarts
itself on the change, ~2-3s; poll `/api/health` for the restart) and revert
the line afterwards. A seeded demo DID works fine for this.

For a **screenshot** of a logged-in page, plain `chromium --screenshot` can't
set cookies (there's no cookie flag), so drive it over CDP instead: launch
`chromium --headless=new --no-sandbox --disable-gpu --remote-debugging-port=9333 "--remote-allow-origins=*"`,
then use `Target.createTarget`/`Target.attachToTarget`, `Network.setCookie`
(`domain: 'localhost'`), `Emulation.setDeviceMetricsOverride` for phone width,
`Page.navigate`, and `Page.captureScreenshot` over the tab's WebSocket
(Node 22+ has a global `WebSocket` and `fetch`, no extra package needed).

A **real** signed-in session exists on the deployed dev site only: the QA
account `rabble-qa.bsky.social` on rabble.rodeo, delivered as
`RABBLE_QA_SESSION` by `eval "$(discobox-access env)"` (the `qa-live` skill,
"Signed in as rabble-qa"). Use it to confirm a merged change on rabble.rodeo
the same way; never against the local app (it is a stand-in the proxy only
swaps on requests to rabble.rodeo), and never to post to Bluesky.

Routes/pages this can't reach (LiveKit grants beyond listener, Bluesky
posting, anything needing a *real* Bluesky identity) are still verified by:

1. The route's tests under `tests/api/` and `tests/lib/` (they mock the
   session), extended for the change.
2. Reading the handler to confirm the session check and the call path.
3. Saying in the PR's Evidence which flow was not driven live and why.

## Driving a seeded host's LiveKit room from the Android emulator (issue #517)

The "Signing in without Bluesky login" WebView-cookie trick (Android section
below, "Out of reach in a box") isn't only for `/login`: the same CDP
`Network.setCookie` + `Page.navigate` lands a `GET /json/list` page's
WebView on any seeded host's own session — open the account's shows,
toggle on-air, trigger a 403 — not just the login screen. One WebView page
exists per app session, so re-sign-in (log out, tap Sign in) after
switching the sealed DID gets a fresh page to target.

LiveKit's join response carries `wsUrl: ws://localhost:7880`, a literal
`localhost`, not `127.0.0.1` — joining a room over the `127.0.0.1` fallback
(below) still throws `CLEARTEXT communication to localhost not permitted`
until `localhost` is *also* added to
`network_security_config.xml`'s cleartext domains. Same rule as the
`127.0.0.1` entry: verification-only, revert before finishing.

To put a seeded demo host "at the cap" for a plan limit (`maxShowsPerWeek`,
src/lib/plans.ts), insert `ShowAiring` rows directly — there's no UI path
to backdate a go-live:

```bash
pnpm exec wrangler d1 execute rabble-dev --local --command \
  "insert into ShowAiring (id, hostDid, spaceId, startedAt) values
   ('verify-airing-1','did:plc:demo00000000000000000003','demo_space_3','$(date -u +%Y-%m-%dT%H:%M:%S.000+00:00)')"
```

(`spaceId` just needs to belong to that host; `Space.hostId` is the DID
itself, not the `User.id`). Delete the rows afterwards — they're not seed
data — and if a demo show's `status` changed during the drive (e.g.
toggling it off air), set it back to what `select id, status from Space`
showed before you started.

## Checks (CI's job, not verification)

`pnpm typecheck && pnpm lint && pnpm test` must be green before a PR opens;
run them yourself (the hook declarations in `.discobox/hooks/` need a hook
runner this box may not have). `.github/workflows/ci.yml` runs these three on
every PR (`checks` job) plus, since issue #255, a conditional `android` job
(`./gradlew assembleDebug testDebugUnitTest`) gated on `android/**` changes —
a box can't dispatch GitHub Actions itself, so a PR editing `ci.yml` is
verified by running the exact job steps locally instead (the Android section
below says how `assembleDebug`/`testDebugUnitTest` run in a box;
breaking a file under `app/src/main` or `app/src/test` and re-running is how
to confirm the job would actually fail the way the workflow intends).

## Out of reach in a box

- **Deploying** (`pnpm cf:deploy`, `pnpm d1:migrate:remote`, R2 uploads,
  TestFlight): never from a box. The owner deploys after merging.
- **Android** (`android/`): builds, unit tests and the emulator all work in a
  box. `.discobox/scripts/pre-harness` points every Gradle JVM at the box's
  egress proxy and at a trust store holding the proxy's CA
  (`~/.gradle/gradle.properties`, `~/.gradle/box-truststore.p12`), so
  `cd android && nix-shell --run './gradlew testDebugUnitTest'` and
  `./gradlew assembleDebug` download what they need (a first run takes about
  a minute and a half). `/dev/kvm` is there: the emulator recipe in
  `android/README.md` boots an API 35 AVD in about half a minute; install the
  debug APK, drive it with `adb shell input`, and take screenshots with
  `adb exec-out screencap -p`. If Gradle still answers PKIX or "Could not
  resolve" for a plugin, check `~/.gradle/gradle.properties` exists (pre-harness
  writes it) before anything else. That file also turns the Gradle daemon
  and Kotlin's compile daemon off for box builds, so a build leaves no
  `GradleDaemon`/`KotlinCompileDaemon` process running once it exits.

  **`10.0.2.2` can be refused** (`Failed to connect to /10.0.2.2:3000`, even
  though `adb shell ping 10.0.2.2` succeeds) in some boxes' networking: TCP to
  the host loopback through the emulator's user-mode gateway doesn't reach the
  `web`/`livekit` boot services, while `adb reverse tcp:3000 tcp:3000` (and
  `tcp:7880 tcp:7880` for LiveKit) does. That needs the app pointed at
  `http://127.0.0.1:3000` (`-PrabbleBaseUrl=http://127.0.0.1:3000`) and
  `127.0.0.1` added to `network_security_config.xml`'s cleartext domains —
  **a verification-only edit**: revert it (`git checkout --
  android/app/src/main/res/xml/network_security_config.xml`) before finishing,
  never commit it alongside a product change.

  **Signing in without Bluesky login**: `LoginScreen.kt` shares its session
  cookie through the WebView's `CookieManager`, and its WebView is
  remote-debuggable over CDP with no extra setup — the app never calls
  `WebView.setWebContentsDebuggingEnabled`, but that call is only needed for a
  non-debuggable build; `android.debuggable` is true by default for Gradle's
  `debug` build type (this `app/build.gradle.kts` doesn't override it), and a
  debuggable app's WebViews are debuggable automatically. Forward the right
  `webview_devtools_remote_<pid>` socket (`adb shell pidof radio.rabble.android`
  first — other apps' WebViews show up on the same `adb shell cat
  /proc/net/unix | grep webview_devtools` listing and answer on `/json/list`
  with their own package name, not `radio.rabble.android`): `adb forward
  tcp:9333 localabstract:webview_devtools_remote_<pid>`, open the login screen
  so the WebView exists, read its page id from `curl -s
  http://127.0.0.1:9333/json/list`, then over that page's `webSocketDebuggerUrl`
  send `Network.setCookie` with the seal from this file's "What needs a
  logged-in user" section (`name: bs_spaces_session`, `domain: 127.0.0.1`,
  `httpOnly: true` — CDP sets it regardless of `document.cookie`'s own
  restriction) and `Page.navigate` to any non-`/login` URL on the same origin;
  `LoginScreen`'s `finishIfSignedIn` detects the cookie and returns to the
  signed-in app for real, no code change needed.

  A release
  build needs a throwaway keystore to exercise `signingConfigs.release`:
  `keytool -genkeypair -v -keystore /tmp/t.keystore -alias t -keyalg RSA
  -keysize 2048 -validity 1 -storepass x -keypass x -dname 'CN=Test'`, then
  `ANDROID_RELEASE_KEYSTORE_PATH=/tmp/t.keystore
  ANDROID_RELEASE_KEYSTORE_PASSWORD=x ANDROID_RELEASE_KEY_ALIAS=t
  ANDROID_RELEASE_KEY_PASSWORD=x gradle --no-daemon bundleRelease
  -PrabbleBaseUrl=https://rabble.radio`; check the result with `jarsigner
  -verify app/build/outputs/bundle/release/app-release.aab` (expect "jar
  verified", ignore the self-signed/no-timestamp warnings — that's the
  throwaway key). Clean up `android/build` and `android/app/build`
  afterwards; they're large. Say what was and was not built. If an earlier
  `gradle` run in the same tree failed partway (plugin resolution, a
  dropped proxy connection) the next `assembleDebug` can fail at
  `:app:packageDebug` with `FileNotFoundException: ...app-debug.apk (No
  such file or directory)` or a Kotlin incremental-cache "Storage is
  already registered" error, even though the APK was actually written:
  `rm -rf android/app/build android/build android/.gradle` and rebuild
  clean rather than trusting that failure.
- **iOS** (`ios/`): macOS only, so not in the box, but the Mac mini is
  reachable over MCP: the `ios-checkout` and `ios-xcode` servers build a
  pushed branch and run it on a simulator there, with screenshots and taps
  (`scripts/ios-mcp/README.md`, `mobile-apps`). Without them, say iOS was not
  verified.
- **Push notifications, recordings to R2, Bluesky posting**: external
  services with no dev-mode stand-in. Covered by tests only.

## CI scripts (scripts/*.mjs)

`scripts/log-triage.mjs`, `scripts/latency-triage.mjs` and similar don't run
as part of `next dev`; drive them directly with `node scripts/<name>.mjs`.
Each takes `--input=<file>` to read a fixture instead of querying the real
Cloudflare/GitHub APIs, and `--dry-run --json` (add `--bodies` for the issue
body text) to observe the report without filing anything — the credentials
these scripts need (`CLOUDFLARE_API_TOKEN`, a `GH_TOKEN` scoped to file
issues) aren't available in a box, so this `--input`/`--dry-run` path is as
far as a box can verify; the real telemetry wire format and actual issue
filing are unverified here.

`scripts/box-watch.mjs` has no `--input`: it calls the `discobox` CLI
directly (`liveBoxes`/`screen`/`modelOf`), which a worker box can't reach
(`discoboxApi` not set, see above). Point `DISCOBOX` at a tiny shim script
instead — the env var the real script already reads for the binary name —
that answers `ls -o json` with one fake sandbox (`{"sandboxes": [...]}`,
not a bare array: the real `jq` filter does `.sandboxes // .` and errors on
a bare array rather than falling through), `capture <id> ...` with a fake
screen (a real limit banner, e.g. "You've hit your weekly limit · resets
Dec 7, 5pm (UTC)" — note the regex `kind` group is `[A-Za-z0-9 ]` only, no
hyphen, so "5-hour limit" won't match the main regex path, only the LLM
one), and `admin harness ls -o json` with `{"harnessConfigs":[]}`. Also set
`BOXWATCH_STATE` to a scratch dir so a real run's state file is untouched.
Then `node scripts/box-watch.mjs --dry-run --no-llm --verbose` runs the
real script end to end and its `would report: …` line shows the exact
`resetsAt` instant it computed — this is how issue #668 (a date-bearing
reset parsed a day early) was verified, including reproducing the bug
first by stashing the fix and re-running the same shim.

## Stripe tips (src/lib/payments.ts, issue #260)

No real Stripe test key exists in a box, but the whole pipeline except the
outbound Checkout-session-creation call is verifiable without one:

- **503 without a key**: `curl -X POST localhost:3000/api/hosts/<did>/tip -d
  '{"amountCents":500}'` → `tips_disabled`, confirming the feature is off by
  default.
- **Webhook, fully, with a fake secret**: put any `STRIPE_SECRET_KEY` and
  `STRIPE_WEBHOOK_SECRET` in `.env.local` (restart `next dev` to pick them
  up — it doesn't hot-reload env vars), insert a `pending` `Tip` row with
  `wrangler d1 execute rabble-dev --local --command "INSERT INTO Tip (...)
  VALUES (...)"`, then hand-sign a `checkout.session.completed` body
  yourself (Stripe's scheme is just HMAC-SHA256, no network needed):
  `sig = hex(hmac_sha256(secret, "${timestamp}.${rawBody}"))`, header
  `stripe-signature: t=${timestamp},v1=${sig}`. POST that to
  `/api/tips/webhook` and read the `Tip`/`User.firstTipAt` rows back from D1
  to confirm it flipped. A bad signature 401s; redelivering the same event
  leaves `paidAt` unchanged (idempotent). Delete the test `Tip` row and null
  the `User.firstTipAt` you set afterwards — they're shared seed data.
- **Checkout-session creation itself can't be driven in a box with a proxy
  configured** (`HTTP_PROXY`/`HTTPS_PROXY` set, printed as "Proxy
  environment variables detected" when `next dev` starts): `next dev`'s own
  fetch instrumentation combined with `Stripe.createFetchHttpClient()`'s
  manual `content-length` header produces `UND_ERR_INVALID_ARG: invalid
  content-length header` purely as an artifact of that combination — the
  identical `new Stripe(key, {httpClient:
  Stripe.createFetchHttpClient()}).checkout.sessions.create(...)` call made
  from a plain `node -e` script (same shell, same proxy) reaches Stripe
  fine and gets a clean `StripeAuthenticationError`. Unsetting the proxy
  vars for the `next dev` process instead gets `ENETUNREACH` (the box has
  no direct route out), confirming the proxy is required and the
  Next-dev-plus-proxy combination is the actual culprit, not the library
  code. Cloudflare Workers' production fetch has neither Next's dev
  instrumentation nor this box's proxy, so this is a box-only artifact —
  don't chase it in the route/lib code. The dialog's own error path (a 500
  with a body) is still verifiable and renders a legible "Could not start
  the tip (HTTP 500)." message.

## Stripe subscriptions sync (src/lib/subscriptions.ts, issue #482/#563)

Same hand-signing pattern as the tips webhook, its own secret
(`STRIPE_SUBSCRIPTIONS_WEBHOOK_SECRET`) and endpoint
(`/api/subscriptions/webhook`). Seed/clean up the `Subscription` row through
the Prisma/D1 proxy script pattern above (a plain `wrangler d1 execute
INSERT` works too, but matching Prisma's own `Date` handling on
`lastEventAt`/`currentPeriodEnd` is easier through Prisma itself), not an
ad hoc insert. A `customer.subscription.updated` event body only needs `id`,
`status`, `cancel_at_period_end`, `customer`, `metadata.did` and one
`items.data[].price.id`/`current_period_end` — build it directly rather than
reaching for a real Stripe fixture.

Unlike Checkout-session creation (above), a **bodyless** Stripe call —
`stripe.subscriptions.retrieve(id)`, the same-second tie-break's re-fetch —
is not hit by the content-length artifact (that's specific to a request with
a body) and reaches the real Stripe API through the box's proxy: a fake
`STRIPE_SECRET_KEY` gets back a genuine `401` from `api.stripe.com` itself
(`server: nginx`, `www-authenticate: Bearer realm="Stripe"` in the thrown
error), not a local network failure. That makes the tie-break's fail-closed
path verifiable for real: seed a row, deliver a same-second event whose
plan/status disagrees with it, and the route 500s on the real Stripe 401
while the row stays exactly as it was (Stripe's own retry handles
redelivery). A same-second event that *agrees* with the row, or one in a
genuinely later second, never reaches `retrieve` at all and 200s normally —
confirming the tie-break only fires on an actual conflict, not on every
redelivery.

## Gotchas

- `.env.local` is gitignored and dev-only. Never commit it, and never put a
  real credential in it; the box's credentials come through `discobox-access`.
- `next dev` prints an "agent rules" block into `AGENTS.md` on start. Do not
  commit that change unless it was already committed.
- Tailwind `bg-[var(--x)]/50` compiles to nothing. A missing background in a
  screenshot is usually this (`.claude/skills/rabble-design-system`).
- `pkill -f "next dev"` also matches your own shell; kill by pid.
- D1 is SQLite: dates are text, booleans are 0/1 in raw queries.
- Two CDP targets in the same headless Chromium instance share one cookie
  jar by default (`Target.createTarget` alone), even from separate Node
  scripts: a `Network.setCookie`'d session on one tab leaks into a second
  tab's "anonymous" join and silently re-authenticates it as that session
  (issue #579 verification: a second "anon" join actually reconnected as
  the host, undoing a just-applied mute). Give each simulated identity its
  own `Target.createBrowserContext` first, then `Target.createTarget` with
  that `browserContextId`, for a real separate cookie jar.
