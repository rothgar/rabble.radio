// scripts/lib/release-version.mjs
//
// The user-facing version an app build takes: on a `v*` tag push, that tag's
// own version (`0.3.0` for `v0.3.0`) — the build to promote to the App
// Store, next to the Play release which already does this. Otherwise (a
// main-branch build) the next patch after the newest release tag (`0.3.1`
// after `v0.3.0`): Apple refuses a second TestFlight upload under a version
// once App Store Connect has approved it, so a main build can never reuse
// the tag it will eventually promote. A pre-release tag (`v0.3.0-rc1`) is
// never "the newest tag": it doesn't mark a release this scheme builds on
// top of. Shared by deploy.yml (the Android dev APK), deploy-ios.yml and
// deploy-production.yml so the choice isn't made three times.
//
// Build numbers (an Android versionCode, an iOS CFBundleVersion) are a
// separate concern — scripts/lib/android-version.mjs and the UTC timestamp
// in ios/scripts/testflight.sh — and keep increasing on their own path.

const RELEASE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;

export function isReleaseTag(tag) {
  return RELEASE_TAG.test(tag);
}

function parse(tag) {
  const m = RELEASE_TAG.exec(tag);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function compare(a, b) {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

// The highest `vX.Y.Z` tag, ignoring anything that isn't one; null with none.
export function newestReleaseTag(tags) {
  const releases = tags.filter(isReleaseTag).map((tag) => ({ tag, v: parse(tag) }));
  if (releases.length === 0) return null;
  releases.sort((a, b) => compare(a.v, b.v));
  return releases[releases.length - 1].tag;
}

// The version after `tag`'s patch component, without the `v`; "0.0.1" with
// no tag yet.
export function nextPatch(tag) {
  const [major, minor, patch] = (tag && parse(tag)) || [0, 0, 0];
  return `${major}.${minor}.${patch + 1}`;
}

// `refType`/`refName`: GitHub's own GITHUB_REF_TYPE/GITHUB_REF_NAME
// ("tag"/"v0.3.0" on a tag push, "branch"/"main" otherwise). `tags`: every
// `v*` tag the remote has, in any order.
export function releaseVersion({ refType, refName, tags }) {
  if (refType === 'tag' && isReleaseTag(refName)) return refName.slice(1);
  return nextPatch(newestReleaseTag(tags));
}

// Run directly (the three workflows, to pass a MARKETING_VERSION / an
// androidVersionName): print the version for this run's ref. Imported by a
// test instead: just the functions above.
const { fileURLToPath } = await import('node:url');
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { execFileSync } = await import('node:child_process');
  const refType = process.env.GITHUB_REF_TYPE;
  const refName = process.env.GITHUB_REF_NAME;
  if (!refType || !refName) throw new Error('GITHUB_REF_TYPE and GITHUB_REF_NAME are not set');
  const tags = execFileSync('git', ['ls-remote', '--tags', 'origin', 'v*'], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
    .map((line) => line.replace(/^.*refs\/tags\//, ''))
    .filter((tag) => !tag.endsWith('^{}'));
  console.log(releaseVersion({ refType, refName, tags }));
}
