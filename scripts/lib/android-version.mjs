// scripts/lib/android-version.mjs
//
// Default Play versionCode: the GitHub Actions run number times 100, plus the
// run attempt. Android's versionCode is a 32-bit Int and Play caps it at
// 2100000000, and Play warns when a release's code is "significantly higher"
// than the previous one, so it must be small and grow slowly: the run number
// climbs by one per workflow run (unique across runs, so two tags pushed in
// the same minute still differ), the attempt separates a "Re-run failed jobs"
// of the same run from its first try, and a run's first attempt always
// outranks every attempt of the run before it. Twenty million runs fit.
//
// GitHub resets the run number if the workflow file is renamed; if that ever
// happens, pass a code above the last one Play accepted through
// ANDROID_VERSION_CODE_BASE (added to the run number) and keep it there.
export function defaultVersionCode(runNumber, runAttempt = 1, base = 0) {
  const run = Math.max(Math.floor(Number(runNumber) || 0), 1);
  const attempt = Math.min(Math.max(Math.floor(Number(runAttempt) || 1), 1), 99);
  return (run + Math.max(Math.floor(Number(base) || 0), 0)) * 100 + attempt;
}

// Run directly (deploy-production.yml, to pass -PandroidVersionCode to
// Gradle): print the default. Imported by a test instead: just the function.
const { fileURLToPath } = await import('node:url');
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.env.GITHUB_RUN_NUMBER) throw new Error('GITHUB_RUN_NUMBER is not set');
  console.log(
    defaultVersionCode(
      process.env.GITHUB_RUN_NUMBER,
      process.env.GITHUB_RUN_ATTEMPT,
      process.env.ANDROID_VERSION_CODE_BASE,
    ),
  );
}
