#!/bin/zsh
# Build and run the RabbleUITests target against the simulator, headless.
# Runs on the Mac mini (see README). Mirrors testflight.sh's shape; no
# keychain unlock needed since the test target, like the debug build, is
# unsigned/simulator-only.
#
# RABBLE_BASE_URL overrides the app's RabbleBaseURL build setting so the
# simulator talks to a server seeded with demo data (`node
# scripts/seed-demo.mjs --local`) instead of https://rabble.radio; defaults
# to a dev server on the Mac mini itself.
set -u
cd "$(dirname "$0")/.."

RABBLE_BASE_URL="${RABBLE_BASE_URL:-http://localhost:3000}"
OUT=build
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
echo "==> running RabbleUITests against $RABBLE_BASE_URL on $RABBLE_SIMULATOR"
xcodebuild test -project Rabble.xcodeproj -scheme Rabble \
  -destination "platform=iOS Simulator,name=$RABBLE_SIMULATOR" \
  -derivedDataPath "$OUT" -resultBundlePath "$RESULT_BUNDLE" \
  RABBLE_BASE_URL="$RABBLE_BASE_URL" \
  2>&1 | tee "$OUT/ui-tests.log" | grep -E '^(\*\*|error|xcodebuild: error|Test Suite|==>)|: error:'
STATUS=$pipestatus[1]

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
