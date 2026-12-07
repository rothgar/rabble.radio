// src/lib/bluesky-mentions.ts
//
// Bluesky mentions/replies watcher (issue #670): every five-minute cron
// tick, fetch mention/reply/quote notifications for the rabble.radio
// account and store each new one as a `BlueskyMention` row. Mirrors the
// popular-show watcher (src/lib/popular-shows.ts, issue #175): the same
// app-password session, and the same no-op when the two
// `ATPROTO_APP_PROFILE_*` secrets are unset so the dev Worker never calls
// out. Dedup is the unique `BlueskyMention.uri`, not a stored cursor, so a
// missed tick never loses a mention and a repeated one never double-inserts.
//
// The site-link watcher (issue #671) runs as a second pass the same tick:
// `app.bsky.feed.searchPosts` for each of `LINK_WATCH_DOMAINS`, storing hits
// with `reason: 'link'` in the same table, deduped the same way. This picks
// up a post that links rabble.radio/rabble.rodeo without mentioning or
// replying to the account, which `listMentionNotifications` alone misses.
//
// `/admin/mentions` (issue #672) reads the table back with `listMentions`,
// gated by the same admin-DID check as `/admin/feedback`
// (`isFeedbackAdmin`, src/lib/feedback.ts) rather than a check of its own.

import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import {
  createAppPasswordSession,
  listMentionNotifications,
  listLinkPosts,
  type AppPasswordSession,
} from '@/lib/atproto';
import { BIND_CHUNK_SIZE, chunk } from '@/lib/bind-limit';

/** Domains the site-link watcher searches for each tick (issue #671). */
const LINK_WATCH_DOMAINS = ['rabble.radio', 'rabble.rodeo'];

/** Each BlueskyMention row binds 7 params (id, uri, authorDid, authorHandle,
 *  reason, text, indexedAt); stay under D1's per-statement bind limit on a
 *  `createMany` the same way host-follows.ts/show-follows.ts/audience.ts
 *  chunk their own multi-row writes. */
const MENTION_CHUNK_SIZE = Math.floor(BIND_CHUNK_SIZE / 7);

export interface CollectBlueskyMentionsResult {
  collected: number;
  error?: string;
}

export interface MentionRow {
  id: string;
  uri: string;
  authorDid: string;
  authorHandle: string;
  reason: string;
  text: string | null;
  indexedAt: Date;
  createdAt: Date;
  postUrl: string;
}

/** The post's `at://<did>/app.bsky.feed.post/<rkey>` URI as a bsky.app link. */
export function blueskyPostUrl(uri: string, authorDid: string): string | null {
  const rkey = uri.split('/').pop();
  if (!rkey) return null;
  return `https://bsky.app/profile/${encodeURIComponent(authorDid)}/post/${encodeURIComponent(rkey)}`;
}

/**
 * Run one cron tick of the watcher: fetch the latest mention/reply/quote
 * notifications and insert the ones not already stored. A no-op (returns
 * `{ collected: 0 }` without touching the database) when
 * `ATPROTO_APP_PROFILE_PASSWORD` isn't set.
 */
export async function collectBlueskyMentions(): Promise<CollectBlueskyMentionsResult> {
  const identifier = process.env.ATPROTO_APP_PROFILE_IDENTIFIER;
  const password = process.env.ATPROTO_APP_PROFILE_PASSWORD;
  if (!identifier || !password) {
    return { collected: 0 };
  }

  let session: AppPasswordSession;
  try {
    session = await createAppPasswordSession({ identifier, password });
  } catch (err) {
    logger.error('bluesky_mentions.collect.session_failed', { err });
    return { collected: 0, error: 'session_failed' };
  }

  let notifications;
  try {
    const [mentions, ...linkPosts] = await Promise.all([
      listMentionNotifications(session),
      ...LINK_WATCH_DOMAINS.map((domain) => listLinkPosts(session, domain)),
    ]);
    notifications = [...mentions, ...linkPosts.flat()];
  } catch (err) {
    logger.error('bluesky_mentions.collect.list_failed', { err });
    return { collected: 0, error: 'list_failed' };
  }

  if (notifications.length === 0) {
    return { collected: 0 };
  }

  const seen = new Set<string>();
  for (const batch of chunk(
    notifications.map((n) => n.uri),
    BIND_CHUNK_SIZE
  )) {
    const rows = await prisma.blueskyMention.findMany({
      where: { uri: { in: batch } },
      select: { uri: true },
    });
    for (const row of rows) seen.add(row.uri);
  }
  const toInsert = notifications.filter((n) => !seen.has(n.uri));
  if (toInsert.length === 0) {
    return { collected: 0 };
  }

  for (const batch of chunk(toInsert, MENTION_CHUNK_SIZE)) {
    await prisma.blueskyMention.createMany({
      data: batch.map((n) => ({
        uri: n.uri,
        authorDid: n.authorDid,
        authorHandle: n.authorHandle,
        reason: n.reason,
        text: n.text,
        indexedAt: new Date(n.indexedAt),
      })),
    });
  }

  return { collected: toInsert.length };
}

/** Newest captured mentions, replies, quotes and site links first. */
export async function listMentions(limit = 200): Promise<MentionRow[]> {
  const rows = await prisma.blueskyMention.findMany({
    orderBy: { indexedAt: 'desc' },
    take: Math.max(1, Math.min(limit, 500)),
  });
  return rows
    .map((row) => {
      const postUrl = blueskyPostUrl(row.uri, row.authorDid);
      return postUrl ? { ...row, postUrl } : null;
    })
    .filter((row): row is MentionRow => row !== null);
}
