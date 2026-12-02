# Rabble for Android

Native Android client (Kotlin, Jetpack Compose, LiveKit Android SDK) that lists
stations, shows the shows in a station, and joins a show's live audio room.

Sign-in reuses the web app's Bluesky OAuth flow inside a WebView; the session
cookie it sets is shared with the API client.

## Build

```bash
cd android
nix-shell                      # Android SDK 35, emulator, JDK 17, Gradle
./gradlew assembleDebug        # app/build/outputs/apk/debug/app-debug.apk
```

Point the app at a different server:

```bash
./gradlew assembleDebug -PrabbleBaseUrl=http://10.0.2.2:3000   # host machine from the emulator
```

## Test

```bash
cd android
nix-shell --run './gradlew testDebugUnitTest'
```

JVM unit tests under `app/src/test/`, starting with `data/Models.kt`'s
`fromJson` parsing. These run on the host JVM, so they work in a sandbox
with no Android emulator.

## Run in the emulator

```bash
avdmanager create avd -n rabble -k "system-images;android-35;google_apis;x86_64" -d pixel_7
emulator -avd rabble -no-window -no-audio -gpu swiftshader_indirect &
adb wait-for-device
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n radio.rabble.android/.MainActivity
adb exec-out screencap -p > screen.png
```

Note: on the homelab LAN the emulator reaches the LiveKit SFU directly over
UDP. Off the LAN it relays audio through Cloudflare TURN using the per-join
`iceServers` in the join response, which the app passes to the LiveKit SDK.
If the server has no TURN key configured, off-LAN devices connect to the room
but hear nothing.

## Firebase

`app/google-services.json` (gitignored) is the Firebase console's config for
`radio.rabble.android`; CI writes it from the `GOOGLE_SERVICES_JSON` secret
(`docs/DEPLOY.md`). The build applies the google-services plugin only when the
file exists, so a checkout without it still builds and the Firebase SDKs do
nothing.

## Store assets

`store/` holds the Play Console listing: `play-icon-512.png`, the feature
graphic and `screenshots/` (phone, and the three foldable shapes Play asks for) (taken with
`scripts/store-screenshots.sh` against the local dev server's demo shows).
