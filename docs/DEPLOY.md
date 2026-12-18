# Deploying rabble.rodeo and rabble.radio

Two environments share one repository and one Cloudflare account:

| | Development | Production |
|---|---|---|
| Site | https://rabble.rodeo | https://rabble.radio |
| Worker | `rabble-dev` (top level of `wrangler.jsonc`) | `rabble-prod` (`env.production`) |
| D1 | `rabble-dev` | `rabble-prod` (`b3c5287f-9882-4ca7-b1ff-76641f3c1ce6`) |
| R2 | `rabble-dev-recordings` | `rabble-prod-recordings` |
| LiveKit | the dev LiveKit Cloud project | its own LiveKit Cloud project |
| Deployed by | every push to `main` (`deploy.yml`) | a `v*` tag or a manual run (`deploy-production.yml`) |
| By hand | `pnpm d1:migrate:remote`, `pnpm cf:deploy` | `pnpm d1:migrate:prod`, `pnpm cf:deploy:prod` |
| Secrets | `wrangler secret put NAME --name rabble-dev` | `wrangler secret put NAME --env production` |

Production setup is at the end of this file.

## Development: every push to main

Every push to `main` runs `.github/workflows/deploy.yml`, which deploys the
parts whose files changed:

| Part | Runs when | What it does |
|------|-----------|--------------|
| Web and API | anything outside `android/`, `ios/`, docs and agent config changed | typecheck, lint, test; `wrangler d1 migrations apply rabble-dev --remote`; `pnpm cf:deploy` (OpenNext build and `wrangler deploy` of the `rabble-dev` Worker); `GET https://rabble.rodeo/api/health` must answer |
| Android | `android/**` changed | `./gradlew assembleDebug -PandroidVersionCode=<n> -PandroidVersionName=<v>` (same `<n>` as the Play release; `<v>` the next patch after the newest `v*` tag, `scripts/lib/release-version.mjs`, so an installed build upgrades in place and never claims a released version), keeps the APK as a run artifact, uploads it to R2 `builds/rabble-android.apk`, served at https://rabble.rodeo/downloads/rabble-android.apk |
| iOS (`deploy-ios.yml`) | `ios/**` changed and the `IOS_TESTFLIGHT` variable is `true` | `ios/scripts/testflight.sh` with `MARKETING_VERSION` the next patch after the newest `v*` tag: archive, cloud-sign with the App Store Connect key, upload to TestFlight |
| Live-site checks | after a web deploy | `scripts/qa-live.mjs` against rabble.rodeo; a failure opens or updates the "QA: live-site checks failing after deploy" issue (`bug`, `qa`) and fails the run |

A change to the workflow file itself runs both web and Android. Actions, Run
workflow, runs either by hand. Runs on `main` queue behind each other and
never cancel one in progress. TestFlight is its own workflow,
`deploy-ios.yml`, with its own queue, so the Xcode archive (about 12
minutes) never holds up a web deploy; a newer push replaces a waiting
TestFlight run, since it builds the whole tree anyway.

Worker secrets (`SESSION_SECRET`, `JWKS_PRIVATE_KEY`, `LIVEKIT_*`, `S3_*`,
`VAPID_PRIVATE_KEY`, `FEEDBACK_READ_TOKEN`, `CRASH_REPORT_SECRET`,
`FIREBASE_SERVICE_ACCOUNT_JSON`, `LABELER_ADMIN_TOKEN`) are not touched by a
deploy; set them once with `wrangler secret put NAME --name rabble-dev`.

`LABELER_ADMIN_TOKEN` is deliberately **not** one of these. It is set on the
production Worker only (below): the labeler signs as Rabble's production
identity, so the development Worker must never hold it — otherwise rabble.rodeo
could sign labels and retractions as Rabble. See the production secrets table
and `docs/LABELER.md`.

`FIREBASE_SERVICE_ACCOUNT_JSON` is the JSON key of the `rabble-fcm` service
account in the `rabble-play` Cloud project (role **Firebase Cloud Messaging
API Admin**, nothing else), pasted whole; the Worker uses it to send push
notifications to the Android and iOS apps through FCM (#374). Like
`VAPID_PRIVATE_KEY`, its absence turns that transport off rather than
failing. The apps' own Firebase config is `GOOGLE_SERVICES_JSON` /
`GOOGLE_SERVICES_PLIST` below.

## One-time setup

Repository secrets (Settings, Secrets and variables, Actions):

| Secret | Used by | How to get it |
|--------|---------|---------------|
| `CLOUDFLARE_API_TOKEN` | web, android, log triage | Cloudflare dashboard, Manage Account, Account API Tokens, Create Token, Create Custom Token with: Account, Workers Scripts, Edit; Account, D1, Edit; Account, Workers R2 Storage, Edit; Account, Account Settings, Read; Account, Workers Observability, Edit (for `log-triage.yml`, which reads the Workers' error logs); Zone, Workers Routes, Edit; Zone, Zone, Read. Account resources: this account; zone resources: the `rabble.rodeo` and `rabble.radio` zones (add the second zone to the token once it exists, or the production deploy cannot attach its domain). |
| `CLOUDFLARE_ACCOUNT_ID` | web, android | The account id shown on the Workers overview page (`0f8fe574f3489eda5a599104efd24d26`). |
| `ANDROID_DEBUG_KEYSTORE_B64` | android, optional | `base64 -w0 ~/.android/debug.keystore` from the machine whose builds are already installed on phones. Without it each run signs with a fresh key and a phone must uninstall the app before it accepts the new APK. |
| `ANDROID_RELEASE_KEYSTORE_B64`, `ANDROID_RELEASE_KEY_ALIAS`, `ANDROID_RELEASE_KEYSTORE_PASSWORD`, `ANDROID_RELEASE_KEY_PASSWORD` | android-release (production only), optional | The upload key Play Console expects, generated once with `keytool -genkeypair -v -keystore release.keystore -alias rabble -keyalg RSA -keysize 2048 -validity 10000` and kept outside git; the base64 of that file plus the alias and the two passwords chosen at generation time. Until all four exist the `android-release` job's steps are skipped, not failed. |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` | android-release (production only), optional | The JSON key of a service account made in Google Cloud Console, not Play Console (its old **Setup → API access** page is gone): in a Cloud project owned by the Play account, enable the **Google Play Android Developer API**, create a service account under **IAM & Admin → Service Accounts** (no Cloud roles needed), then **Keys → Add key → JSON**. Link it once in Play Console under **Users and permissions → Invite new users** with the account's `…iam.gserviceaccount.com` email and **Release** permissions on the app. Pasted whole as the secret; nothing is ever written to disk on the runner. Until it exists the Play upload step is skipped, not failed, and the `.aab` stays a run artifact only. |
| `GOOGLE_SERVICES_JSON` | android and android-release, optional | The Firebase console's `google-services.json` for the Android app (Project settings → Your apps → radio.rabble.android), pasted whole. CI writes it to `android/app/google-services.json` before building; without it the build still succeeds and the Firebase SDKs stay inert. Locally the same file sits at that path, gitignored. |
| `GOOGLE_SERVICES_PLIST` | ios (TestFlight), optional | The Firebase console's `GoogleService-Info.plist` for the iOS app, pasted whole. CI writes it to `ios/Rabble/GoogleService-Info.plist` before archiving; locally the same file sits there, gitignored. The simulator jobs run without it. |
| `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_PRIVATE_KEY` | ios | The App Store Connect API key already used by `scripts/ios-testflight.sh`: the two ids from `~/.config/rabble/testflight.env` on the Mac mini and the contents of `AuthKey_<id>.p8`. The key must have the **Admin** role; App Manager keys fail cloud signing. |
| `IOS_SIGNING_CERT_P12`, `IOS_SIGNING_CERT_PASSWORD` | ios | The team's one persistent Apple Development certificate, so the throwaway CI keychain reuses it instead of `-allowProvisioningUpdates` minting a new "Created via API" certificate every run and hitting the account's certificate cap (issue #346). Export it once from a Mac that holds it (Keychain Access, the certificate plus its private key, **Export Items…** as a `.p12`); `openssl base64 -A -in cert.p12` is the secret (macOS `base64` has no `-w`), the export password is the other. Missing either fails the `ios` job with a clear message rather than minting a replacement. |

Repository variables:

| Variable | Meaning |
|----------|---------|
| `IOS_TESTFLIGHT` | `true` turns the iOS job on, in both `deploy-ios.yml` and `deploy-production.yml`. Leave unset until the three ASC secrets exist. |
| `IOS_RUNNER` | Runner label for the iOS jobs. Unset means `xcode-27`, GitHub's hosted Xcode 27 image (`macos-latest` still ships Xcode 26, and from April 2027 App Store Connect refuses builds made with an SDK older than iOS 27, ITMS-90725). Set it to `self-hosted` after registering the Mac mini as a runner to build with its Xcode and its warm SPM cache. |
| `GOOGLE_PLAY_PACKAGE_NAME` | Play application id for the upload. Unset means `radio.rabble.android`, the app's own `applicationId`. |
| `GOOGLE_PLAY_TRACK` | Play testing track the `.aab` is released to. Unset means `internal` — a personal Play Console account needs a 12-tester closed (internal or closed) track run before open testing unlocks (`#97`'s triage comment); move it to `closed`/`open` once that's cleared. |
| `ANDROID_VERSION_CODE_BASE` | Added to the workflow run number when picking the Play `versionCode`. Unset means 0. Only needed if the run number ever resets (a workflow file rename): set it above the last `versionCode` Play accepted. |

Setting the secrets from this machine:

```sh
gh secret set CLOUDFLARE_API_TOKEN            # paste the token
gh secret set CLOUDFLARE_ACCOUNT_ID --body 0f8fe574f3489eda5a599104efd24d26
gh secret set ANDROID_DEBUG_KEYSTORE_B64 --body "$(base64 -w0 ~/.android/debug.keystore)"
gh secret set ANDROID_RELEASE_KEYSTORE_B64 --body "$(base64 -w0 release.keystore)"
gh secret set ANDROID_RELEASE_KEY_ALIAS --body rabble
gh secret set ANDROID_RELEASE_KEYSTORE_PASSWORD   # paste the keystore password
gh secret set ANDROID_RELEASE_KEY_PASSWORD        # paste the key password
gh secret set GOOGLE_PLAY_SERVICE_ACCOUNT_JSON < service-account.json
gh secret set GOOGLE_SERVICES_JSON < google-services.json
gh secret set GOOGLE_SERVICES_PLIST < GoogleService-Info.plist
gh variable set GOOGLE_PLAY_PACKAGE_NAME --body radio.rabble.android
gh variable set GOOGLE_PLAY_TRACK --body internal
gh secret set ASC_KEY_ID --body "$ASC_KEY_ID"
gh secret set ASC_ISSUER_ID --body "$ASC_ISSUER_ID"
gh secret set ASC_PRIVATE_KEY < AuthKey_XXXXXXXXXX.p8
gh secret set IOS_SIGNING_CERT_P12 --body "$(openssl base64 -A -in cert.p12)"
gh secret set IOS_SIGNING_CERT_PASSWORD   # paste the .p12 export password
gh variable set IOS_TESTFLIGHT --body true
```

## Things to know

- Migrations run before the new code is deployed, so keep every D1 migration
  additive (new tables and columns; never a drop the old code still reads).
- A new value format written into a column the previous version still reads
  (a new enum-like value, a new comma-joined mode) needs that previous
  version's reader failing closed on a value it doesn't recognise, deployed
  first: a rollback (below) or a stuck mixed-version rollout then runs the
  old reader against the new value, and "unrecognised" must mean refused,
  not admitted (issue #740).
- The web job is also the repo's CI: a failing typecheck, lint or test stops
  the deploy and the run shows up red on the merge commit. Pull requests do
  not run it; workers verify in their box before opening one.
- The Android APK is a debug build pointed at `https://rabble.radio`, like
  every app build: both apps default to production and a build against the
  dev site is a deliberate one-off (`-PrabbleBaseUrl=https://rabble.rodeo`,
  or `RABBLE_BASE_URL` for iOS). `node scripts/upload-android-build.mjs`
  still uploads a local build by hand.
- GitHub-hosted macOS runners may lag the Xcode on the Mac mini. If the
  archive fails on a toolchain error, set `IOS_RUNNER` to a self-hosted
  runner on the Mac mini: Settings, Actions, Runners, New self-hosted runner,
  install it under the same user that owns `~/.appstoreconnect`, and it will
  pick up the job with `RABBLE_CI=1`, which uses a temporary keychain rather
  than the login keychain.
- iOS build numbers are UTC timestamps, so every upload is newer than the
  last; the marketing version is `MARKETING_VERSION`, passed by each deploy
  workflow (`scripts/lib/release-version.mjs`) — `ios/project.yml`'s
  `0.1.0` is only what a plain local archive falls back to.

## Monitoring and dashboards

Four consoles, already enabled, no code or cost:

| Console | Shows |
|---|---|
| [`rabble-dev` Worker observability](https://dash.cloudflare.com/?to=/:account/workers/services/view/rabble-dev/production/observability/metrics) | Development's request and error counts, and wall-time/CPU-time at P50/P90/P99, three months of history |
| [`rabble-prod` Worker observability](https://dash.cloudflare.com/?to=/:account/workers/services/view/rabble-prod/production/observability/metrics) | Production's request and error counts, and wall-time/CPU-time at P50/P90/P99, three months of history |
| [LiveKit Cloud console](https://cloud.livekit.io/), dev project | Session, participant, bandwidth and egress for the dev LiveKit Cloud project |
| [LiveKit Cloud console](https://cloud.livekit.io/), production project | Session, participant, bandwidth and egress for the production LiveKit Cloud project |

The LiveKit Cloud console has one login across both projects; pick the dev
or production project after signing in (there's no project-specific URL to
link to from here). `scripts/log-triage.mjs` and `scripts/latency-triage.mjs`
already turn `rabble-prod`'s error-level logs and elevated P95 wall time into
`logs`- and `latency`-labelled issues every six hours
(`.github/workflows/log-triage.yml`); these consoles are for looking at
either environment, not alerting — alerting is production only.

Each `logs` issue and each "still happening" comment carries the timeline of
up to three of the failing requests (every log line in order, with any
`db.query.start` that has no `done` flagged), so a hung-request issue already
names the D1 call that hung. For a window or request the issue did not
cover, `scripts/request-logs.mjs` prints the same timeline: `CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… node
scripts/request-logs.mjs --service rabble-dev --route /api/me/shows --from
<iso> --to <iso>` (or `--request <id>`). Its output is redacted and safe to
paste on the issue; Workers Logs keeps only a few days, so run it soon after
the triage comment.

## Rollback and uptime

Both deploy workflows record the live Worker version before deploying. The
smoke test requires `/api/health` to report `status: ok` — unlike
`uptime.yml` below, `degraded` (LiveKit unreachable) counts as a failure here
too, since a deploy that quietly broke the LiveKit credentials or URL is
exactly the thing this check exists to catch, and the fast fail-and-rollback
is cheap. If that, or the live-site checks (`scripts/qa-live.mjs`), fail, the
workflow runs `wrangler rollback` to the recorded version (`--env production`
for rabble.radio) and says so on the QA issue. The commit or tag stays where
it is: the factory fixes forward and the next deploy carries everything. D1
migrations are not rolled back, which is why they must stay additive (new
tables and columns, never drops or renames of something the previous version
reads).

By hand: `pnpm exec wrangler deployments list [--env production] --json`
shows the version ids; `pnpm exec wrangler rollback <id> -y [--env production]`
puts one back.

`.github/workflows/uptime.yml` probes `/api/health` on both sites every five
minutes (three tries, twenty seconds apart). A site that is not answering, or
reports `status: down`, gets an `ops` + `p0` issue the factory triages like
any bug; recovery closes it. `status: degraded` (LiveKit unreachable) does
not count as down there — an ongoing LiveKit blip unrelated to a deploy
shouldn't page as a p0.

Pull requests run `.github/workflows/ci.yml`: typecheck, lint and test
always; the Android build and unit tests when `android/**` changed; the web
E2E suite when web files changed; and the iOS UI tests (XCUITest, about 25
minutes on a hosted macOS runner) when `ios/**` changed. The iOS job seeds
a local D1 with demo data and starts `pnpm dev` and a LiveKit dev server
for `ios/scripts/run-ui-tests.sh` to join, and uploads the `.xcresult` as a
run artifact. The factory manager merges a worker's PR only when that
check is green on the head commit (`docs/discobox.md`).

## Production: rabble.radio

`deploy-production.yml` runs on a `v*` tag (`git tag v0.1.0 && git push
origin v0.1.0`) or from Actions, Run workflow. It runs the same checks as the
development deploy, applies migrations to `rabble-prod`, deploys the
`rabble-prod` Worker, builds the Android APK against `https://rabble.radio`
with the tag's own version (`-PandroidVersionCode`/`-PandroidVersionName`,
same helpers as the development deploy and the `.aab` below) and uploads it
to the production bucket (served at
https://rabble.radio/downloads/rabble-android.apk), then runs
`scripts/qa-live.mjs --base https://rabble.radio`; a failure opens or
updates the "QA: production checks failing after deploy" issue. Its `ios`
job (`IOS_TESTFLIGHT`, same as the development deploy) archives and uploads
to TestFlight too, already pointed at rabble.radio (`RABBLE_BASE_URL` in
`ios/project.yml`) — this is the build to promote to the App Store, since
`MARKETING_VERSION` is the tag's own version rather than the development
deploy's next patch.

It also deploys the atproto labeler Worker (`labeler.rabble.radio`,
`docs/LABELER.md`): it pushes the labeler's `LABELER_PRIVATE_KEY` and
`LABELER_ADMIN_TOKEN` to the Worker, deploys it from
`labeler/wrangler.jsonc`, then checks that
`https://labeler.rabble.radio/healthz` reports `ok`. The labeler is
production-only — a push to `main` never deploys it.

The same run's `android-release` job builds a signed `.aab` against
`https://rabble.radio` with `./gradlew bundleRelease -PandroidVersionCode=<n>
-PandroidVersionName=<v>` (`<n>` from `scripts/lib/android-version.mjs`: the
workflow run number times 100 plus the run attempt, so a later run or a
retry always outranks an earlier one — Play refuses a repeat `versionCode`
and warns when one jumps far above the last; if a workflow rename ever
resets GitHub's run number, set the `ANDROID_VERSION_CODE_BASE` repository
variable above the last accepted code; `<v>` is the tag's own version, same
as the iOS job, from `scripts/lib/release-version.mjs`, so Settings → Apps
shows `0.2.3 (1001)`) and keeps it as the `rabble-android-release-<sha>` run
artifact — Play Console accepts only `.aab` uploads. Both the build and the
upload are skipped, not failed, until the four `ANDROID_RELEASE_*` secrets
above exist; the upload step itself (`scripts/upload-android-release.mjs`,
the Play Developer API through a service account) additionally needs
`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`, and until then the `.aab` is a run
artifact only, to upload to Play Console by hand. Once it runs, the step logs
the track and the `versionCode` it uploaded.

`scripts/lib/release-version.mjs` is the one place both deploy workflows (and
the dev Android APK, above) get this: a `v*` tag push takes the tag's own
version; anything else (a push to `main`, or this workflow run by hand off a
branch) takes the next patch after the newest `v*` tag the remote has, since
App Store Connect refuses a second upload under a version it has already
approved. A pre-release tag (`v0.3.0-rc1`) never counts as "the newest".

The D1 database and R2 bucket exist and the environment deploys cleanly in a
dry run. Before the first real deploy:

1. **DNS.** Add `rabble.radio` to the Cloudflare account (Add a domain, Free
   plan, nothing to import) and set the two nameservers it shows at the
   registrar. Wait for the zone to show Active. Do not create an A or CNAME
   for the apex: the first deploy attaches the Worker custom domain and
   creates the records and certificate itself. Optional, in the zone: the
   "www to root" redirect rule. Mail: Email Routing is enabled on the zone
   with a catch-all rule forwarding every `*@rabble.radio` address to the
   owner's mailbox (it manages the MX and SPF records itself), plus
   `TXT _dmarc.rabble.radio "v=DMARC1; p=reject"` since nothing sends as
   the domain. The Worker's `workers_dev` is off, so production answers on
   rabble.radio only.
2. **CI token.** Edit the `CLOUDFLARE_API_TOKEN` token in the dashboard and
   add the `rabble.radio` zone to its zone resources (or create a new token
   with both zones and `gh secret set CLOUDFLARE_API_TOKEN` again).
3. **Secrets**, each `printf '%s' "$VALUE" | pnpm exec wrangler secret put
   NAME --env production` (file-valued ones with `< file`):

   | Secret | Value |
   |---|---|
   | `SESSION_SECRET` | `openssl rand -hex 32` |
   | `JWKS_PRIVATE_KEY`, `JWKS_PUBLIC_KEY` | `pnpm gen:jwks /tmp/prod-jwks`, then `private-key.pem` and the whole `jwks.json` respectively (the kid is read from the JSON; `JWKS_KID` is not needed). Delete the directory afterwards. |
   | `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | A new LiveKit Cloud project for production (so a dev test can never land in a production room): its `wss://` URL and an API key pair. |
   | `S3_ACCESS_KEY`, `S3_SECRET_KEY` | An R2 API token, Object Read & Write, limited to `rabble-prod-recordings`. LiveKit egress uploads recordings with it. |
   | `VAPID_PRIVATE_KEY` | `node scripts/gen-vapid.mjs` prints both keys. The private one is the secret; put the public one in `env.production.vars` as `VAPID_PUBLIC_KEY` in `wrangler.jsonc` and commit it. Without it web push is off and everything else works. |
   | `FIREBASE_SERVICE_ACCOUNT_JSON` | Cloud Console → IAM & Admin → Service Accounts → Create Service Account with the Firebase Cloud Messaging API Admin role → Keys → Add Key (JSON); the whole file's contents are the secret (the project id is read from it, so there is no separate var). Without it the Android and iOS apps get no push and everything else works. |
   | `FEEDBACK_READ_TOKEN` | `openssl rand -hex 32`. The daily feedback intake reads rabble.rodeo only; give the QA box a second discobox secret routed to `GET rabble.radio/api/feedback` when production feedback should be triaged too. |
   | `CRASH_REPORT_SECRET` | `openssl rand -hex 32`. `POST /api/crashes` (issue #184) checks it against the `X-Rabble-App-Secret` header; until it is set the check is a no-op. The Android and iOS builds need the same value (`-PrabbleCrashSecret=` for Gradle, `RABBLE_CRASH_SECRET` for the Xcode build) or their crash reports get a 401. |
   | `ATPROTO_APP_PROFILE_PASSWORD` | An app password (**Settings → App passwords** on Bluesky, not the account password) for the `rabble.radio` account (`docs/APP_PROFILE.md`). The popular-show watcher (issue #175, every five minutes) is a no-op until this is set — set it only on `rabble-prod`; leaving `rabble-dev`'s unset keeps a test show on rabble.rodeo from ever posting to the real account. |
   | `STRIPE_SECRET_KEY` | The Stripe account's secret key (**Developers → API keys**). Until it is set, `POST /api/hosts/[did]/tip` 503s and everything else works (issue #260). |
   | `STRIPE_WEBHOOK_SECRET` | The signing secret for the webhook endpoint added in step 4 below (**Developers → Webhooks**, the endpoint's own page). |
   | `STRIPE_SUBSCRIPTIONS_WEBHOOK_SECRET` | The signing secret for the subscriptions webhook endpoint added in step 4 below — its own endpoint, its own secret, separate from the tips one above (issue #482). |
   | `APPLE_IAP_KEY_ID`, `APPLE_IAP_ISSUER_ID`, `APPLE_IAP_PRIVATE_KEY` | An App Store Connect in-app purchase key (**Users and Access → Integrations → In-App Purchase**, Paid Apps agreement, tax and banking must be accepted first): the key id, the team's issuer id, and the downloaded `.p8` file's whole contents respectively. `src/lib/app-store-api.ts` signs its own JWT with these to call the App Store Server API ("Get All Subscription Statuses") for a client-submitted transaction's authoritative renewal state. Until all three are set, App Store verification falls back to the client's own transaction alone — see that file's own comment for what's lost; once they are, a failed lookup rejects the request instead. |
   | `APPLE_BUNDLE_ID` | The iOS app's bundle id (e.g. `radio.rabble.ios`), committed in the Xcode project too; the Worker signs its App Store Server API JWTs with it (`bid` claim) and, separately, every verified transaction/notification must carry this same bundle id or `src/lib/app-store.ts#assertAppStoreAttribution` rejects it — set this before App Store verification can accept anything at all. |
   | `GOOGLE_PLAY_BILLING_SERVICE_ACCOUNT_JSON` | Android Google Play subscriptions (issue #484): the JSON key of a service account in the `rabble-play` Cloud project with **View financial data, orders, and cancellation survey responses** access in Play Console (**Users and permissions**) — a *different* service account from `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` above (that one only has Release permission, for uploading builds). Pasted whole. Until it's set, `POST /api/subscriptions/play/verify` and the RTDN endpoint 503/500. |
   | `GOOGLE_PLAY_RTDN_TOKEN` | `openssl rand -hex 32`, one per environment. Checked against the `?token=` query parameter on `POST /api/subscriptions/play/rtdn` — the shared secret in that environment's own push subscription endpoint URL set up in step 4 below. |
   | `LABELER_ADMIN_TOKEN` | The same value the labeler Worker is set with (`wrangler secret put LABELER_ADMIN_TOKEN --config labeler/wrangler.jsonc`, `docs/LABELER.md`): the production Worker authorises to the labeler's `POST /admin/labels` with it to emit show topic labels (issue #1028). **Production only** — never set it on `rabble-dev`, so the development deployment can never sign labels as Rabble's production identity. Until it is set, labels are silently not emitted and everything else works. |

   Issue #484's two Play subscription products are created in Play Console
   (**Monetize → Products → Subscriptions**) as `radio.rabble.plus.monthly`
   ($2.99) and `radio.rabble.pro.monthly` ($6.99), each with a base plan named
   `monthly`; their ids are committed like `STRIPE_PRICE_PLUS`/`STRIPE_PRICE_PRO`:
   the top-level `vars` in `wrangler.jsonc` carry `GOOGLE_PLAY_PACKAGE_NAME`
   (`radio.rabble.android`, the same value as the repository variable of
   that name) and `GOOGLE_PLAY_PRODUCT_PLUS`/`GOOGLE_PLAY_PRODUCT_PRO`, and
   `env.production.vars` the same (one Play listing serves both rabble.rodeo
   and rabble.radio; there is no separate "test mode" the way Stripe has
   one — add license testers in Play Console, **Setup → License testing**,
   so the team can buy a subscription for $0).

   Issue #482's two monthly products and prices are created in the Stripe
   dashboard (test mode for `rabble-dev`, live mode for `rabble-prod`), and
   issue #483's as one App Store Connect subscription group with two
   auto-renewable products (Plus and Pro as levels, so an upgrade or
   downgrade is a level change — the stores may not offer exactly $2.99 and
   $6.99), named for their on-site display name
   (`src/lib/plans.ts#PLAN_DISPLAY_NAMES`; the internal plan ids — free,
   plus, pro — are unchanged everywhere else):

   - **DJ** ($2.99/mo) — 250 listeners, 2-hour shows, 10 shows/week, recordings.
     ("DJ" is only this tier's name — its description is the limits above,
     not a music-mixing feature.)
   - **Producer** ($6.99/mo) — unlimited listeners and show length, plus a podcast feed.

   Their price ids are committed, not secret, like `VAPID_PUBLIC_KEY`: the
   top-level `vars` in `wrangler.jsonc` carry the test-mode Stripe prices and
   the sandbox-tested App Store product ids, and `env.production.vars` the
   live-mode/production ones, as `STRIPE_PRICE_PLUS`/`STRIPE_PRICE_PRO` and
   `APPLE_PRODUCT_PLUS`/`APPLE_PRODUCT_PRO`. Still owner-only setup: enable
   the Stripe Customer Portal (**Settings → Billing → Customer portal**) —
   without it "Manage subscription" 500s for a subscriber trying to open
   it — and, for the App Store, create a sandbox tester
   (**Users and Access → Sandbox → Testers**) for verifying a purchase
   before it ships. A Sandbox transaction against `rabble.radio` (the
   production deployment) is otherwise rejected — `APPLE_SANDBOX_REVIEW_DIDS`
   in the same `vars` is a comma-separated allowlist of the DIDs allowed to
   make a Sandbox (free) purchase there. It is set to three DIDs:
   `did:plc:pyv6nj42ei4z6xm4o3utq7mh` (`rabble-review.bsky.social`, the App
   Review account, issue #684) so Apple's own App Review can buy a
   subscription in the live production build, and the owner's two accounts
   `did:plc:p7uix7mresfq4nfzxp3klgfa` and `did:plc:pu72ebuazc53cwafmuhll5t3`
   (already in `ADMIN_DIDS`) for TestFlight purchase tests.
   `APPLE_ALLOW_SANDBOX` stays `"false"` in production, so a Sandbox
   purchase grants a plan only for these allowlisted DIDs. App Store
   Connect's **Billing Grace Period** is enabled at **3 days** (matching the
   3-day `SUBSCRIPTION_GRACE_MS` the Stripe/web path uses): when a renewal
   payment fails, Apple keeps the subscription granted for that window while
   it retries, and the code grants an App Store plan only during that grace
   period (`grace_period` status) — a row in `billing_retry` grants nothing
   on its own.

   Separately, `HOST_ELIGIBILITY_BYPASS_DIDS` (set in both the top-level
   `vars` and `env.production.vars`) is a comma-separated allowlist of DIDs
   exempt from the host follower/follow minimums (issue #944): a DID on it may
   host without the 100-follower / 20-follow minimums that
   `src/lib/host-eligibility.ts` otherwise enforces. It gains none of an
   admin's other powers and is still subject to every plan limit — it only
   skips the follower/follow rule. It is set to the App Review account
   (`did:plc:pyv6nj42ei4z6xm4o3utq7mh`, `rabble-review.bsky.social`) so
   Apple's and Google's reviewers, and our own Play-build testing, can host a
   show without an established account.

   `wrangler secret list --env production` shows what is set.

   Not a secret: Cloudflare Web Analytics (Core Web Vitals) is off until the
   owner creates a site for rabble.radio (dashboard → Account Home → Web
   Analytics → Add a site) and puts the beacon token it prints in
   `env.production.vars` as `NEXT_PUBLIC_CF_BEACON_TOKEN` in
   `wrangler.jsonc`, committed like `VAPID_PUBLIC_KEY`.
4. **Webhook.** In the LiveKit Cloud project (Settings, Webhooks) add
   `https://rabble.radio/api/livekit/webhook`, signed with the API key that
   is the Worker's `LIVEKIT_API_KEY`. LiveKit then tells the site when a
   participant joins or leaves: presence metrics, and a show ends within
   ~10s of its last speaker leaving (confirmed empty over several rechecks
   first, so a brief reconnect doesn't end it). Without it a show the host
   walks out of only ends when the five-minute sweep has seen the room empty
   for ten minutes.
   The dev project needs the same with `https://rabble.rodeo/api/livekit/webhook`.
   Add a second endpoint in the Stripe dashboard (**Developers → Webhooks**)
   for `https://rabble.radio/api/tips/webhook`, listening for
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
   `checkout.session.async_payment_failed` and `checkout.session.expired`;
   its signing secret is `STRIPE_WEBHOOK_SECRET` above. The dev project needs
   the same with `https://rabble.rodeo/api/tips/webhook` and its own
   `STRIPE_SECRET_KEY`/`STRIPE_WEBHOOK_SECRET` (a Stripe test-mode key, so a
   dev tip can never move real money).
   Add a third endpoint for `https://rabble.radio/api/subscriptions/webhook`
   (issue #482), listening for `checkout.session.completed`,
   `customer.subscription.created`, `customer.subscription.updated`,
   `customer.subscription.deleted` and `invoice.payment_failed`; its signing
   secret is `STRIPE_SUBSCRIPTIONS_WEBHOOK_SECRET` above. The dev project
   needs the same with `https://rabble.rodeo/api/subscriptions/webhook`.
   In App Store Connect (**Users and Access → Integrations → App Store
   Server Notifications**), set the production URL to
   `https://rabble.radio/api/subscriptions/app-store/notifications` and the
   sandbox URL to `https://rabble.rodeo/api/subscriptions/app-store/notifications`
   (issue #483) — unlike Stripe's webhooks this isn't signed with a shared
   secret; the notification's own certificate chain is what
   `src/lib/app-store.ts#verifyAppleSignedPayload` checks.
   For Google Play (issue #484): Play allows one RTDN topic per app, not one
   per site, so in the Cloud project that owns
   `GOOGLE_PLAY_BILLING_SERVICE_ACCOUNT_JSON` create a single Pub/Sub topic
   (`play-rtdn` in `rabble-play`) and link it in Play Console (**Monetize →
   Monetization setup → Real-time notifications**). Add two push
   subscriptions on that one topic, one per environment, each with its own
   endpoint URL and its own `GOOGLE_PLAY_RTDN_TOKEN`:
   `play-rtdn-prod` → `https://rabble.radio/api/subscriptions/play/rtdn?token=<prod GOOGLE_PLAY_RTDN_TOKEN>`
   and `play-rtdn-dev` → `https://rabble.rodeo/api/subscriptions/play/rtdn?token=<dev GOOGLE_PLAY_RTDN_TOKEN>`.
   No OIDC audience or service account is needed — the URL's own token is
   Play's push authentication.
5. **Music.** The production bucket starts empty. Upload the pre-show tracks
   with `RECORDING_BUCKET=rabble-prod-recordings node scripts/upload-music.mjs
   <dir>`; the R2 token in `.env` must cover the production bucket.
6. **First deploy.** Push a tag or run the workflow. The Worker is deployed
   first, then the smoke test waits for `/api/health`; the custom domain
   needs the zone Active, otherwise `wrangler deploy` fails on the route.
7. **Admins** are the same DIDs as development (`ADMIN_DIDS` and friends,
   including `MODERATOR_DIDS`, in `env.production.vars`); edit them there.

Production starts with an empty database: no demo shows, no seeded data.
Nothing is copied from rabble.rodeo.
