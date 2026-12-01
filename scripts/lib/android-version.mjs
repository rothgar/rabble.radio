// scripts/lib/android-version.mjs
//
// Default Play versionCode: minutes since a fixed epoch, times 100, plus the
// GitHub Actions run attempt. Not a timestamp literal — Android's versionCode
// is a 32-bit Int, and Play also caps it at 2100000000, so the iOS build
// number's own scheme (`date -u +%Y%m%d%H%M`, ios/scripts/testflight.sh)
// already overflows both. Minutes (not hours — reviewer finding t1: an hour
// was coarse enough that a second v* tag pushed minutes later, a fresh
// workflow run with its own GITHUB_RUN_ATTEMPT back at 1, landed in the same
// bucket and recomputed the identical versionCode) stays under the ceiling
// for about 40 years from the epoch below. The run attempt (1 on the first
// try) is the tiebreaker within that: it only changes across a retry of the
// *same* run (GitHub's "Re-run failed jobs"), not across two different runs,
// so two separate tags landing in the very same calendar minute would still
// collide — accepted as unreachable at this project's release cadence (a
// human pushing tags), not solved by this scheme.

const EPOCH_MS = Date.parse('2024-01-01T00:00:00Z');

export function defaultVersionCode(now = Date.now(), runAttempt = 1) {
  const minutes = Math.floor((now - EPOCH_MS) / 60_000);
  return minutes * 100 + Math.min(Math.max(Math.floor(runAttempt), 1), 99);
}

// Run directly (deploy-production.yml, to pass -PandroidVersionCode to
// Gradle): print the default. Imported by a test instead: just the function.
const { fileURLToPath } = await import('node:url');
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(defaultVersionCode(Date.now(), Number(process.env.GITHUB_RUN_ATTEMPT) || 1));
}
