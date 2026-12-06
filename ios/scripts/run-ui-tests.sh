#!/bin/zsh
# Build and run the RabbleUITests target against the simulator, headless.
# Runs on the Mac mini (see README). Mirrors testflight.sh's shape; no
# keychain unlock needed since the test target, like the debug build, is
# unsigned/simulator-only.
#
# Build and test are two xcodebuild invocations when they can be. The app's
# first launch after an install is the expensive one — dyld closures for the
# LiveKit and Firebase images, container setup, the SwiftUI first frame — which
# #212 measured at ~57s on a cold GitHub runner. When XCTest pays for that
# itself, a launch can exceed its own launch-progress window and fail the suite
# with "Timed out while requesting launch progress" (#432), which no in-test
# retry can recover from. Building first lets the warm-up launch below happen
# between the install and the tests, so XCTest's first launch behaves like a
# second one. `build-for-testing` needs a device that already exists and won't
# overwrite a result bundle, so anything that can't be brought up there falls
# back to the single `xcodebuild test` this script used before, which does all
# of that itself: warming is an optimisation, never a new way to fail.
#
# RABBLE_BASE_URL overrides the app's RabbleBaseURL build setting so the
# simulator talks to a server seeded with demo data (`node
# scripts/seed-demo.mjs --local`) instead of https://rabble.radio; defaults
# to a dev server on the Mac mini itself.
set -u
cd "$(dirname "$0")/.."

RABBLE_BASE_URL="${RABBLE_BASE_URL:-http://localhost:3000}"
OUT=build
BUNDLE_ID=radio.rabble.ios
RESULT_BUNDLE="$OUT/ui-tests.xcresult"
rm -rf "$RESULT_BUNDLE"
mkdir -p "$OUT"

# Which simulator: RABBLE_SIMULATOR, else the first of these that this
# Xcode has. The Mac mini has the iPhone 17 line; GitHub's xcode-27 image
# ships iPhone 17, 17e, 18 Pro, Air and no "iPhone 17 Pro".
if [[ -z "${RABBLE_SIMULATOR:-}" ]]; then
  available=$(xcrun simctl list devices available)
  for name in "iPhone 17 Pro" "iPhone 17" "iPhone 18 Pro" "iPhone 17e" "iPhone Air"; do
    if printf '%s\n' "$available" | grep -q "^    $name ("; then
      RABBLE_SIMULATOR=$name; break
    fi
  done
fi
if [[ -z "${RABBLE_SIMULATOR:-}" ]]; then
  RABBLE_SIMULATOR=$(printf '%s\n' "$available" | grep -oE '^    iPhone [^(]+' | head -1 | sed 's/^ *//; s/ *$//')
fi
[[ -n "$RABBLE_SIMULATOR" ]] || { echo "no iPhone simulator available (xcrun simctl list devices available)" >&2; exit 1; }

# One flag set for the xcodebuild calls below: test-without-building only
# accepts the destination and derived data the build was made for, so the two
# must never drift apart.
FLAGS=(-project Rabble.xcodeproj -scheme Rabble
       -destination "platform=iOS Simulator,name=$RABBLE_SIMULATOR"
       -derivedDataPath "$OUT"
       RABBLE_BASE_URL="$RABBLE_BASE_URL")

# xcodebuild's own output is loud; keep the failures and the suite lines. The
# warm-up prints below go to stdout directly, and `warmup:` lets a test's own
# warm-up diagnostics through (#432 needs them in the job log to be triaged).
filtered() { grep -E '^(\*\*|error|xcodebuild: error|Test Suite|==>)|: error:|warmup:'; }

APP_PATH="$OUT/Build/Products/Debug-iphonesimulator/Rabble.app"

# Bring the device up here, because the warm-up needs it booted and
# build-for-testing won't make one that isn't there yet.
#
# Creating it is what lets the warm-up reach CI at all — a GitHub runner
# hasn't made one — and this way the device XCTest boots for the run is the one
# warmed here rather than a second one. A device is only ever created when
# nothing with this name exists and a device type that genuinely *is* this
# device exists: newer runtimes brand their types (`iPhone 18 Pro` is that
# runtime's `iOS-26-2:iPhone 17 Pro`), and creating a device of the wrong type
# would leave xcodebuild an already-named device to run the suite on. Anything
# that doesn't come up just means no warm-up.
device_ready=no
if ! xcrun simctl list devices available | grep -q "^    $RABBLE_SIMULATOR ("; then
  device_type=$(xcrun simctl list devicetypes | grep -F "    $RABBLE_SIMULATOR (" | tail -1 | sed 's/.*(\(.*\)).*/\1/')
  if [[ -n "$device_type" ]]; then
    xcrun simctl create "$RABBLE_SIMULATOR" "$device_type" >/dev/null 2>&1 || true
  fi
fi
if xcrun simctl bootstatus "$RABBLE_SIMULATOR" -b >/dev/null 2>&1; then
  device_ready=yes
else
  echo "==> $RABBLE_SIMULATOR would not boot here, building and testing in one step"
fi

BUILD_STATUS=1
if [[ $device_ready == yes ]]; then
  echo "==> building RabbleUITests for $RABBLE_SIMULATOR"
  xcodebuild build-for-testing "${FLAGS[@]}" \
    2>&1 | tee "$OUT/build.log" | filtered
  BUILD_STATUS=$pipestatus[1]
  if [[ $BUILD_STATUS -ne 0 ]]; then
    # Not a verdict on the change: the same build gets its real chance at the
    # single-step run below, which is the invocation this script had before.
    echo "==> build-for-testing exited $BUILD_STATUS, building and testing in one step"
  fi
fi

# Pay for the app's cold first launch outside XCTest (#432), once for the
# default locale and once more for Japanese (#624): switching
# `-AppleLanguages` is itself a first launch, paying its own CJK-glyph cost
# that the default-locale warm-up never touches, which JapaneseLocalization-
# UITests otherwise pays for inside its own waitForExistence budget. Best
# effort throughout: a warm-up that can't run says why and returns 0, because
# it must never become the reason the suite fails.
warm_launch() {
  local label=$1; shift
  if [[ ! -d "$APP_PATH" ]]; then
    echo "==> warm-up skipped ($label): no app at $APP_PATH"
    return 0
  fi
  # Every call names the device rather than taking `booted`: a Mac mini or a
  # self-hosted IOS_RUNNER can already have a different simulator up when the
  # job starts, and `booted` resolves among whatever is up — the suite's device
  # would go unwarmed while the log claimed it was.
  if ! xcrun simctl install "$RABBLE_SIMULATOR" "$APP_PATH" >/dev/null 2>&1; then
    echo "==> warm-up skipped ($label): installing $APP_PATH failed"
    return 0
  fi
  local started=$SECONDS
  if ! xcrun simctl launch "$RABBLE_SIMULATOR" "$BUNDLE_ID" "$@" >/dev/null 2>&1; then
    echo "==> warm-up skipped ($label): $BUNDLE_ID would not launch"
    return 0
  fi
  # `simctl launch` returns as soon as the process is spawned, so wait for it
  # to be up and give it a few seconds more: getting through dyld to the first
  # frame is the cost being paid here.
  local i seen=no
  for i in {1..30}; do
    if xcrun simctl spawn "$RABBLE_SIMULATOR" launchctl list 2>/dev/null | grep -q "$BUNDLE_ID"; then
      seen=yes
      break
    fi
    sleep 2
  done
  sleep 5
  # Terminated, not left running: a UI test launching an app that is already
  # up is the other way to end up with no launch progress at all. Tolerated
  # rather than checked — a launch that died on its own has nothing left to
  # terminate, and simctl says so with a non-zero exit.
  xcrun simctl terminate "$RABBLE_SIMULATOR" "$BUNDLE_ID" >/dev/null 2>&1 || true
  # Report which of the two happened. This line is the only record a warm-up
  # leaves in the job log, and an app that died just after spawn has to read
  # differently from one that came up: #432 gets triaged from here.
  if [[ $seen == yes ]]; then
    echo "==> warmed $BUNDLE_ID's $label launch in $((SECONDS - started))s"
  else
    echo "==> warm-up incomplete ($label): $BUNDLE_ID never appeared in the simulator's process list ($((SECONDS - started))s)"
  fi
  return 0
}

echo "==> running RabbleUITests against $RABBLE_BASE_URL on $RABBLE_SIMULATOR"
# Enables XCTest's own per-test watchdog (`executionTimeAllowance`, set on
# StoreKitPurchaseTests): inert without this flag, and the one thing that can
# still kill a test whose own hang wedges the process badly enough that even
# an in-test `Task.sleep`-based timeout never gets scheduled (#483). This
# also gives every other test in the suite XCTest's own 600s (10 min)
# default allowance, since none of them set their own -- a bonus backstop,
# not a risk here: the longest wait chain in RabbleUITests today (a few
# stacked waitForExistence calls, none over 30s) is nowhere near that.
if [[ $device_ready == yes && $BUILD_STATUS -eq 0 ]]; then
  warm_launch "default-locale"
  warm_launch "ja-locale" -AppleLanguages "(ja)" -AppleLocale ja_JP
  xcodebuild test-without-building "${FLAGS[@]}" -resultBundlePath "$RESULT_BUNDLE" -test-timeouts-enabled YES \
    2>&1 | tee "$OUT/ui-tests.log" | filtered
  STATUS=$pipestatus[1]
else
  xcodebuild test "${FLAGS[@]}" -resultBundlePath "$RESULT_BUNDLE" -test-timeouts-enabled YES \
    2>&1 | tee "$OUT/ui-tests.log" | filtered
  STATUS=$pipestatus[1]
fi

if [[ -d "$RESULT_BUNDLE" ]]; then
  echo "==> result bundle at $RESULT_BUNDLE"
else
  echo "==> no result bundle produced" >&2
fi

if [[ $STATUS -eq 0 ]]; then
  echo "==> PASS"
else
  echo "==> FAIL (xcodebuild exited $STATUS)"
fi
exit $STATUS
