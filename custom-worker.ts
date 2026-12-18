// Worker entrypoint: the OpenNext fetch handler plus a cron trigger that runs
// the expire sweep (stale shows and old recordings), the popular-show
// watcher (issue #175), the duration-cap backstop (issue #476), the weekly
// listen-limit backstop (issue #480), the daily Bluesky-follow resync
// (issue #240), the Bluesky mentions/replies watcher (issue #670), the
// plan-limit-event retention sweep (issue #735) and the episode-download
// retention sweep through the app's own routes, so they share the app's
// database and LiveKit configuration.
// @ts-expect-error generated at build time by `opennextjs-cloudflare build`
import { default as handler } from './.open-next/worker.js';
import { withSecurityHeaders } from './src/lib/security-headers';
import { downloadFileFromPath, serveDownload, type R2ObjectLike as DownloadObjectLike } from './src/lib/downloads';
import { musicFileFromPath, serveMusic } from './src/lib/music';
import { artworkFromPath, serveArtwork } from './src/lib/artwork';

// Minimal local types: this file is excluded from the app's tsconfig so the
// Workers global types do not leak into the Next.js program. The binding
// covers both src/lib/downloads.ts and src/lib/music.ts, which each need a
// different slice of R2Bucket.
interface Env {
  PUBLIC_URL?: string;
  RECORDINGS?: {
    get(key: string, options?: { range?: { offset: number; length: number } }): Promise<DownloadObjectLike | null>;
    head(key: string): Promise<{ size: number } | null>;
  };
}
interface Ctx {
  waitUntil(promise: Promise<unknown>): void;
}

export default {
  async fetch(request: Request, env: Env, ctx: Ctx): Promise<Response> {
    // Mobile builds and pre-show music go straight from R2 to the client,
    // outside Next.js, so the response keeps its content-length
    // (src/lib/downloads.ts, src/lib/music.ts).
    if (request.method === 'GET' || request.method === 'HEAD') {
      const pathname = new URL(request.url).pathname;
      const downloadFile = downloadFileFromPath(pathname);
      if (downloadFile !== null) {
        return withSecurityHeaders(await serveDownload(downloadFile, request.method, env.RECORDINGS));
      }
      const musicFile = musicFileFromPath(pathname);
      if (musicFile !== null) {
        const range = request.headers.get('range');
        return withSecurityHeaders(await serveMusic(musicFile, request.method, range, env.RECORDINGS));
      }
      const artwork = artworkFromPath(pathname);
      if (artwork !== null) {
        return withSecurityHeaders(
          await serveArtwork(artwork.spaceId, artwork.file, request.method, env.RECORDINGS)
        );
      }
    }
    return withSecurityHeaders(await handler.fetch(request, env, ctx));
  },

  async scheduled(_event: unknown, env: Env, ctx: Ctx) {
    const base = env.PUBLIC_URL ?? 'https://rabble.rodeo';
    // Per-isolate token checked by src/lib/cron.ts: the sweep routes accept
    // only requests this handler makes in-process, never outside callers.
    const g = globalThis as Record<string, unknown>;
    if (typeof g.__rabbleCronToken !== 'string') g.__rabbleCronToken = crypto.randomUUID();
    const headers = { 'x-rabble-cron': g.__rabbleCronToken as string };
    for (const path of [
      '/api/spaces/expire',
      '/api/spaces/recording/expire',
      '/api/spaces/announce-popular',
      '/api/spaces/end-overlong',
      '/api/spaces/remove-listen-limited',
      '/api/spaces/suggest',
      '/api/users/resync-follows',
      '/api/mentions/collect',
      '/api/plan-limit-events/prune',
      '/api/subscriptions/play/verify/prune',
      '/api/episode-downloads/prune',
    ]) {
      const request = new Request(`${base}${path}`, { method: 'POST', headers });
      ctx.waitUntil(handler.fetch(request, env, ctx));
    }
  },

  // Queue consumer. Two queues feed this worker (wrangler.jsonc):
  //  - The PDS-copy queue carries two message kinds:
  //      - PDS-copy (issue #924): a bare recording id, forwarded to the
  //        internal /api/recordings/pds-copy route, which streams the
  //        recording to the owner's PDS.
  //      - Transcription (issue #1025): { kind: 'transcribe', recordingId },
  //        forwarded to /api/recordings/transcribe, which runs the Workers
  //        AI Whisper model over the recording and stores the transcript.
  //  - Push notifications (issue #972): a show event ({ kind, spaceId, ... }),
  //    forwarded to /api/push/fanout, which pages through the recipients in
  //    bounded batches instead of fanning out inside the host's request.
  // All routes run in the OpenNext fetch-handler context, the only place the
  // D1/Prisma context is available, and are guarded by the cron token.
  async queue(
    batch: { messages: Array<{ body: Record<string, unknown> | null | undefined }> },
    env: Env,
    ctx: Ctx
  ): Promise<void> {
    const base = env.PUBLIC_URL ?? 'https://rabble.rodeo';
    const g = globalThis as Record<string, unknown>;
    if (typeof g.__rabbleCronToken !== 'string') g.__rabbleCronToken = crypto.randomUUID();
    const headers = { 'x-rabble-cron': g.__rabbleCronToken as string };
    for (const message of batch.messages) {
      const body = message.body;
      if (!body) continue;
      // Transcription (issue #1025): { kind: 'transcribe', recordingId }.
      // Checked before the PDS-copy branch, which matches any message that
      // carries a recordingId.
      if (
        body.kind === 'transcribe' &&
        typeof body.recordingId === 'string' &&
        body.recordingId
      ) {
        const request = new Request(`${base}/api/recordings/transcribe`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ recordingId: body.recordingId }),
        });
        // Await so the message is only acked once the transcription attempt
        // has run; it is idempotent, so a retry after a failure is safe.
        await handler.fetch(request, env, ctx);
        continue;
      }
      // PDS-copy (issue #924): { recordingId }
      if (typeof body.recordingId === 'string' && body.recordingId) {
        const request = new Request(`${base}/api/recordings/pds-copy`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ recordingId: body.recordingId }),
        });
        // Await so the message is only acked once the copy attempt has run;
        // the copy is idempotent, so a retry after a failure is safe.
        await handler.fetch(request, env, ctx);
        continue;
      }
      // Push-notification fan-out (issue #972): { kind, spaceId, ... }.
      if (typeof body.kind === 'string' && typeof body.spaceId === 'string') {
        const request = new Request(`${base}/api/push/fanout`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        });
        // Await so the message is only acked once the (one page of) fan-out
        // has run; the per-page work is idempotent, so a retry is safe.
        await handler.fetch(request, env, ctx);
      }
    }
  },
};

// @ts-expect-error generated at build time
export { DOQueueHandler, DOShardedTagCache } from './.open-next/worker.js';
