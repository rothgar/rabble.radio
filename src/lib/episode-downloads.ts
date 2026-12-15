// src/lib/episode-downloads.ts
//
// Podcast episode download counting, the way podcast hosts count downloads
// (IAB Podcast Measurement): the same episode fetched by the same client
// within 24 hours is one download, and known bots and crawlers count as
// zero.
//
// Privacy: no raw IP is ever stored. A client is identified only by a salted
// SHA-256 of (recording id, IP, user agent); the marker row is dropped after
// its 24-hour window, and the only thing kept long-term is the per-episode,
// per-day total in EpisodeDownloadDaily.

import { createHash } from 'node:crypto';
import { prisma } from '@/lib/db';
import { chunk, BIND_CHUNK_SIZE } from '@/lib/bind-limit';

/** How long one (episode, client) pair counts as a single download. */
export const DEDUP_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Where a download came from: a podcatcher fetching the feed's enclosure,
 *  or anything else (an in-app play, a direct fetch of the audio URL). */
export type DownloadSource = 'feed' | 'app';

/** The result of one counting attempt. */
export type DownloadCountResult = 'counted' | 'duplicate' | 'bot' | 'skipped';

/**
 * Known bots and crawlers, matched as lowercase substrings of the user
 * agent. Search-engine and link-preview crawlers, plus generic HTTP clients
 * that are never a person listening to a podcast. Deliberately conservative:
 * a false positive hides a real listener, a false negative only inflates a
 * count.
 */
const KNOWN_BOT_PATTERNS: readonly string[] = [
  // Search-engine crawlers
  'googlebot',
  'bingbot',
  'duckduckbot',
  'applebot',
  'yandexbot',
  'baiduspider',
  'semrushbot',
  'ahrefsbot',
  'mj12bot',
  'dotbot',
  'megaindex',
  'seozbot',
  // Social and link-preview crawlers
  'facebookexternalhit',
  'facebookcatalog',
  'twitterbot',
  'linkedinbot',
  'whatsapp',
  'telegrambot',
  'discordbot',
  'slackbot',
  'pinterest',
  'quora link preview',
  'skypeuripreview',
  // Generic HTTP clients that are never a person listening
  'python-urllib',
  'python-requests',
  'curl/',
  'wget/',
  'libwww',
  'go-http-client',
  'httpie',
  'java/',
];

/** True when the user agent is a known bot or crawler (case-insensitive). */
export function isKnownBot(userAgent: string | null | undefined): boolean {
  const ua = (userAgent ?? '').toLowerCase();
  if (!ua) return false;
  return KNOWN_BOT_PATTERNS.some((pattern) => ua.includes(pattern));
}

/**
 * The client IP of a request: Cloudflare's CF-Connecting-IP header first
 * (always the real client on Cloudflare), then the first X-Forwarded-For
 * hop, then the Workers `cf` object if the runtime exposes it.
 */
export function clientIpFromRequest(request: {
  headers: { get(name: string): string | null };
  cf?: { ip?: string };
}): string | null {
  const cfConnecting = request.headers.get('cf-connecting-ip');
  if (cfConnecting) return cfConnecting;
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return request.cf?.ip ?? null;
}

/**
 * The salted hash that identifies a client for one episode. The salt keeps
 * the hash from being a plain function of (IP, user agent), so a copy of the
 * table can't be turned back into a list of listener IPs.
 */
export function episodeDownloadKey(
  recordingId: string,
  ip: string,
  userAgent: string,
  salt: string
): string {
  return createHash('sha256')
    .update(`${salt}|${recordingId}|${ip}|${userAgent}`)
    .digest('hex');
}

function dedupSalt(env: Record<string, string | undefined> = process.env): string {
  return env.DOWNLOAD_DEDUP_SALT || 'rabble-episode-downloads-v1';
}

function isUniqueViolation(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === 'P2002') return true;
  return err instanceof Error && /UNIQUE constraint failed/i.test(err.message);
}

export interface RecordEpisodeDownloadInput {
  recordingId: string;
  /** The client's IP, or null when it can't be determined. */
  ip: string | null;
  userAgent: string | null;
  source: DownloadSource;
  /** Injectable for tests. */
  now?: Date;
  env?: Record<string, string | undefined>;
}

/**
 * Count one fetch of a published episode, IAB-style:
 * - known bots and crawlers are never counted;
 * - the same episode from the same client (IP + user agent) within 24 hours
 *   counts once;
 * - the dedup marker is a salted hash, dropped after the window, so no raw
 *   IP is stored and the same client counts again the next day.
 *
 * Returns what happened, for logging and tests:
 * - 'counted': a new download was recorded;
 * - 'duplicate': already counted within the 24-hour window;
 * - 'bot': a known bot/crawler, counted as zero;
 * - 'skipped': no client identity at all (no IP and no user agent).
 */
export async function recordEpisodeDownload(
  input: RecordEpisodeDownloadInput
): Promise<DownloadCountResult> {
  if (isKnownBot(input.userAgent)) return 'bot';

  const ip = (input.ip ?? '').trim();
  const ua = (input.userAgent ?? '').trim();
  if (!ip && !ua) return 'skipped';

  const now = input.now ?? new Date();
  const key = episodeDownloadKey(input.recordingId, ip, ua, dedupSalt(input.env));

  const existing = await prisma.episodeDownloadDedup.findUnique({ where: { key } });
  if (existing) {
    const age = now.getTime() - new Date(existing.createdAt).getTime();
    if (age < DEDUP_WINDOW_MS) return 'duplicate';
    // The window has passed: drop the stale marker and count again below.
    await prisma.episodeDownloadDedup.delete({ where: { key } }).catch(() => undefined);
  }

  try {
    await prisma.episodeDownloadDedup.create({
      data: { key, recordingId: input.recordingId, createdAt: now },
    });
  } catch (err) {
    // A concurrent request for the same (episode, client) won the insert.
    if (isUniqueViolation(err)) return 'duplicate';
    throw err;
  }

  const day = now.toISOString().slice(0, 10);
  await prisma.episodeDownloadDaily.upsert({
    where: {
      recordingId_day_source: {
        recordingId: input.recordingId,
        day,
        source: input.source,
      },
    },
    create: {
      recordingId: input.recordingId,
      day,
      source: input.source,
      count: 1,
    },
    update: { count: { increment: 1 } },
  });
  return 'counted';
}

/**
 * All-time download totals per episode: the sum of every per-day total,
 * feed and in-app downloads together. Episodes with no downloads are absent
 * from the map.
 */
export async function getEpisodeDownloadTotals(
  recordingIds: string[]
): Promise<Map<string, number>> {
  const totals = new Map<string, number>();
  if (recordingIds.length === 0) return totals;
  for (const batch of chunk(recordingIds, BIND_CHUNK_SIZE)) {
    const rows = await prisma.episodeDownloadDaily.groupBy({
      by: ['recordingId'],
      where: { recordingId: { in: batch } },
      _sum: { count: true },
    });
    for (const row of rows) {
      totals.set(row.recordingId, (totals.get(row.recordingId) ?? 0) + (row._sum.count ?? 0));
    }
  }
  return totals;
}

/**
 * Drop dedup markers that fell out of the 24-hour window. Called by the cron
 * sweep; returns how many rows were removed.
 */
export async function pruneEpisodeDownloadDedup(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - DEDUP_WINDOW_MS);
  const { count } = await prisma.episodeDownloadDedup.deleteMany({
    where: { createdAt: { lt: cutoff } },
  });
  return count;
}
