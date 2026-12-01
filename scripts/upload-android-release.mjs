// scripts/upload-android-release.mjs
//
// Upload the signed Play Store .aab (android-release job,
// .github/workflows/deploy-production.yml) to a Google Play testing track.
// Reads the service account key from GOOGLE_PLAY_SERVICE_ACCOUNT_JSON (the
// key file's contents, never written to disk) so nothing is left on the
// runner to clean up. Package name and track default below; override with
// GOOGLE_PLAY_PACKAGE_NAME / GOOGLE_PLAY_TRACK.
//
//   GOOGLE_PLAY_SERVICE_ACCOUNT_JSON=$(cat service-account.json) \
//     node scripts/upload-android-release.mjs [path/to/app-release.aab]

import { uploadBundle } from './lib/google-play.mjs';

const serviceAccountJson = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
if (!serviceAccountJson) throw new Error('GOOGLE_PLAY_SERVICE_ACCOUNT_JSON is not set');

const packageName = process.env.GOOGLE_PLAY_PACKAGE_NAME || 'radio.rabble.android';
const track = process.env.GOOGLE_PLAY_TRACK || 'internal';
const aabPath = process.argv[2] ?? 'android/app/build/outputs/bundle/release/app-release.aab';

const { versionCode } = await uploadBundle({ serviceAccountJson, packageName, track, aabPath });
console.log(`uploaded ${aabPath} -> Play track "${track}", versionCode ${versionCode}`);
