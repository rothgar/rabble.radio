#!/usr/bin/env bash
# Store screenshots from a headless emulator: home (on air), a live show,
# dark-mode home, an upcoming show. Needs a debug APK built against the local
# dev server (`./gradlew assembleDebug -PrabbleBaseUrl=http://10.0.2.2:3000`,
# `pnpm dev --port 3000` with the demo seed) and a booted AVD.
#
#   scripts/store-screenshots.sh emulator-5554 store/screenshots/phone 1080x1920
#   DISP=<id> scripts/store-screenshots.sh emulator-5556 store/screenshots/fold
#
# Play wants the long side at most twice the short one, hence the 1080x1920
# override on a 1080x2400 phone AVD. A foldable has two displays: pass the
# inner one's id from `adb shell dumpsys SurfaceFlinger --display-id` as DISP.
# Output is RGBA; flatten with `magick in.png -alpha off -define png:color-type=2 out.png`.
set -u
S=$1; OUT=$2; SIZE=${3:-}
A="adb -s $S"
mkdir -p "$OUT"
[ -n "$SIZE" ] && $A shell wm size "$SIZE"
$A install -r app/build/outputs/apk/debug/app-debug.apk >/dev/null 2>&1 && $A shell pm clear radio.rabble.android >/dev/null && echo installed
$A shell settings put global sysui_demo_allowed 1
$A shell am broadcast -a com.android.systemui.demo -e command enter >/dev/null
$A shell am broadcast -a com.android.systemui.demo -e command clock -e hhmm 0941 >/dev/null
$A shell am broadcast -a com.android.systemui.demo -e command battery -e level 100 -e plugged false >/dev/null
$A shell am broadcast -a com.android.systemui.demo -e command network -e wifi show -e level 4 -e fully true >/dev/null
$A shell am broadcast -a com.android.systemui.demo -e command network -e mobile hide >/dev/null
$A shell am broadcast -a com.android.systemui.demo -e command notifications -e visible false >/dev/null
shot() { # name [showId] [night]
  local name=$1 show=${2:-} night=${3:-no}
  $A shell cmd uimode night "$night" >/dev/null
  $A shell am force-stop radio.rabble.android
  if [ -n "$show" ]; then
    $A shell am start -W -n radio.rabble.android/.MainActivity --es showId "$show" >/dev/null
  else
    $A shell am start -W -n radio.rabble.android/.MainActivity >/dev/null
  fi
  sleep "${WAIT:-7}"
  $A exec-out screencap -p ${DISP:+-d $DISP} > "$OUT/$name.png"
  echo "$name: $(file "$OUT/$name.png" | grep -oE '[0-9]+ x [0-9]+')"
}
shot 1-home-on-air
shot 2-show-on-air demo_space_1
shot 3-home-dark "" yes
shot 4-show-upcoming demo_space_7 no
$A shell am broadcast -a com.android.systemui.demo -e command exit >/dev/null
