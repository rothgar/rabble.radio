# Rabble for iOS

Native iOS client (SwiftUI, LiveKit Swift SDK) with the same scope as the
Android app: the home list of shows (for you, on air, popular, stations), the
account screen with hosted and joined shows, and the show screen with the
stage, audience, reactions, invites, on-air control, pre-show music, replays
and "Notify me" reminders (polled through BGAppRefresh and on foreground).
Sign-in reuses the web app's Bluesky OAuth flow in a WKWebView; the session
cookie it sets is synced into `HTTPCookieStorage` for the API client.
Signed-out users can listen anonymously. While backgrounded, the room keeps a
Dynamic Island / Lock Screen Live Activity (`RabbleWidgets`, an ActivityKit
widget extension) with the on-stage speaker, mic mute and Leave.

`Rabble.xcodeproj` is committed (Xcode 16 synchronized-folder format, so new
Swift files under `Rabble/`, `RabbleWidgets/` or the shared `RabbleShared/`
are picked up automatically). `project.yml` is the equivalent
[XcodeGen](https://github.com/yonaskolb/XcodeGen) spec for anyone who
prefers to regenerate it.

## Build on the Mac mini (`ssh m1`)

From a checkout of this repo on the Mac (or `rsync` the `ios/` folder over):

```bash
cd ios
xcodebuild -project Rabble.xcodeproj -scheme Rabble \
  -destination 'platform=iOS Simulator,name=iPhone 17 Pro' \
  -derivedDataPath build build

# run in the simulator
xcrun simctl boot "iPhone 17 Pro" || true
xcrun simctl install booted build/Build/Products/Debug-iphonesimulator/Rabble.app
xcrun simctl launch booted radio.rabble.ios
xcrun simctl io booted screenshot screen.png

# headless simulators cannot be tapped; these launch arguments open a show
# (and join it) straight away
xcrun simctl launch booted radio.rabble.ios -showId demo_space_1 -autoJoin
```

Xcode 27 no longer ships a Simulator.app GUI alongside the command-line
tools on this machine, so verification is screenshot-based.

## UI tests

`scripts/ios-test.sh` (run from the repo root on Linux) rsyncs `ios/` to the
Mac mini and runs `ios/scripts/run-ui-tests.sh` there, which builds and runs
the `RabbleUITests` target (XCUITest) against the simulator headlessly —
`xcodebuild test` has run without a Simulator.app window since Xcode 9, the
same as the build above. The result bundle is copied back to
`ios/build/ui-tests.xcresult`; the script's exit status reports pass/fail.
No signing is needed: like the debug build, the test target is
unsigned/simulator-only.

It runs `xcodebuild` twice — `build-for-testing`, then a launch of the app on
the booted simulator, then `test-without-building` — so the app's cold first
launch (dyld closures for the LiveKit and Firebase images, container setup) is
paid before XCTest starts rather than inside the first test's launch, which is
what makes a launch time out asking for its progress (#432). The warm-up is
best effort: when it can't run it says why and the suite runs anyway.

The suite (`RabbleUITests/`) covers home (asserting `ON AIR NOW` and
`STATIONS`; `FOR YOU` is not covered since it needs a signed-in follow
relationship, which cannot be driven headlessly), opening a room with
`-showId demo_space_1 -autoJoin`
(Connecting… through to the ON AIR badge and listener count), and the
"Leave the show?" confirmation. It needs a server seeded with demo data
(`node scripts/seed-demo.mjs --local`), not `https://rabble.radio`, so
results do not depend on a real show being live: `RABBLE_BASE_URL`
overrides the app's `RabbleBaseURL` build setting for the run, defaulting to
`http://localhost:3000` (a dev server on the Mac mini itself). Pass it to
`scripts/ios-test.sh` or `ios/scripts/run-ui-tests.sh` to point elsewhere.

The host's block-scope dialog (`ShowView.swift`, issue #750 — tapping a
member tile as host offers "Block from this show only" vs. "Block on all AT
apps") is not covered either, same reason as `FOR YOU`: it only renders for
a signed-in host. Manual verify: sign in as `demo_space_1`'s host, tap a
listener's tile, and for each button confirm the server receives
`POST /api/spaces/demo_space_1/stage` with `action: "block"` and
`scope: "show"` or `"network"` to match.

## TestFlight

`scripts/ios-testflight.sh` (run from the repo root on Linux) rsyncs `ios/`
to the Mac mini and runs `ios/scripts/testflight.sh` there, which archives a
Release build signed for team `9T45PRDLM6`, exports it with
`ExportOptions.plist` and uploads it to App Store Connect. The simulator
build stays unsigned (`CODE_SIGNING_ALLOWED[sdk=iphonesimulator*] = NO`);
device builds use automatic signing, so Xcode creates the distribution
certificate and profile itself the first time.

One-time setup on the Mac:

1. In App Store Connect create an API key (Users and Access, Integrations,
   App Store Connect API) with the App Manager role. Save it as
   `~/.appstoreconnect/private_keys/AuthKey_<KEY_ID>.p8`.
2. Write `~/.config/rabble/testflight.env` with `ASC_KEY_ID=...` and
   `ASC_ISSUER_ID=...` (never commit these).
3. Register the app once in App Store Connect (My Apps, +, bundle id
   `radio.rabble.ios`, SKU anything). The API cannot create app records.

4. The login keychain must be unlocked in the same ssh session as the
   build (macOS gives every ssh login its own security session), so the
   script prompts for the Mac login password when needed and must run over
   `ssh -t`; `scripts/ios-testflight.sh` does that. `scripts/asc.py` is a
   minimal App Store Connect API client (`asc.py GET /v1/certificates`) for
   chores such as revoking a certificate whose key was lost.

Then `scripts/ios-testflight.sh` uploads a build numbered by the UTC
timestamp; pass `BUILD_NUMBER=42` or `MARKETING_VERSION=0.2.0` to override,
or `SKIP_UPLOAD=1` to only produce `ios/build/testflight/Rabble.ipa`. Add
yourself as an internal tester under the app's TestFlight tab to install
builds without review.

Point the app at another server by changing `RABBLE_BASE_URL` in
`project.yml` (or passing `RABBLE_BASE_URL=http://localhost:3000` to
xcodebuild).

Note: on the homelab LAN the simulator reaches the LiveKit SFU directly over
UDP. Off the LAN it relays audio through Cloudflare TURN using the per-join
`iceServers` in the join response, which the app passes to the LiveKit SDK.
If the server has no TURN key configured, off-LAN devices connect to the room
but hear nothing.

## Store assets

App Store screenshots live in `ios/store/screenshots/<size>/` (6.9in at
1320×2868, 6.9in-alt at 1290×2796, 6.5in at 1242×2688, 6.1in at 1179×2556),
four per size: home on air, show on air, home dark, show upcoming. They are
simulator captures of the demo data, the iOS twin of
`android/store/screenshots/`.
