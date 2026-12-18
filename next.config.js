const { execSync } = require('node:child_process');
const createNextIntlPlugin = require('next-intl/plugin');

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

/** Short git SHA baked into the client so feedback reports name the build. */
function buildId() {
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return process.env.NEXT_PUBLIC_BUILD_ID || 'dev';
  }
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  env: { NEXT_PUBLIC_BUILD_ID: buildId() },
  // Security headers live in custom-worker.ts (src/lib/security-headers.ts),
  // not in a `headers()` block here: OpenNext applies config headers by
  // rebuilding the response, which drops content-length on streamed bodies
  // such as the APK download.
};

module.exports = withNextIntl(nextConfig);

// Make the Cloudflare bindings (D1, R2) available to `next dev`. In the
// deployed Worker, OpenNext provides them.
//
// remoteBindings: false — the Workers AI binding has no local simulator, so
// setting it up needs a remote proxy session authenticated with
// CLOUDFLARE_API_TOKEN, which local/CI dev doesn't have. Without a token that
// session fails and takes the whole platform context down (D1/R2 included).
// Disabling remote bindings keeps D1/R2 working; the AI binding is still
// handed out but its run() rejects with "needs to be run remotely", so
// transcription skips it in `next dev` (src/lib/transcription.ts). Real
// deploys are real Workers and are unaffected.
import('@opennextjs/cloudflare').then(({ initOpenNextCloudflareForDev }) =>
  initOpenNextCloudflareForDev({ remoteBindings: false })
);
