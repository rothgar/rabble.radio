// src/lib/show-records.ts
//
// The `radio.rabble.show` and `radio.rabble.show.subscription` records
// (issue #978), mirroring how standard.site stores subscriptions.
//
//   - `radio.rabble.show`            lives in the SHOW HOST's repo (rkey = the
//     show's space id). Written when the show is created or edited, deleted
//     with the show.
//   - `radio.rabble.show.subscription` lives in the FOLLOWER's repo and points
//     at the host's `radio.rabble.show` record. Written on follow, deleted on
//     unfollow. The `ShowFollow` row stays rabble's own index of the same
//     relationship; the PDS record is the public, portable copy.
//
// Both are written through the relevant user's OAuth session (the host for the
// show record, the follower for the subscription), exactly like the
// `community.lexicon.calendar.event` record. Every write is best-effort: a
// failure is logged and reported, never thrown, so it can never break the
// create/edit/delete/follow flow that triggered it.

import type { Agent } from '@atproto/api';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { createHash } from 'node:crypto';
import { agentForDid } from '@/lib/atproto';
import { getStorageClient, getStorageConfig } from '@/lib/storage';
import { logger } from '@/lib/logger';

export const SHOW_RECORD_NSID = 'radio.rabble.show';
export const SHOW_SUBSCRIPTION_NSID = 'radio.rabble.show.subscription';

// --- The host's `radio.rabble.show` record ---------------------------------

/** The AT-URI of a show's `radio.rabble.show` record in its host's repo. */
export function showRecordAtUri(hostDid: string, spaceId: string): string {
  return `at://${hostDid}/${SHOW_RECORD_NSID}/${spaceId}`;
}

export interface ShowRecordInput {
  name: string;
  description?: string | null;
  url: string;
  /** CID of the show's icon blob, if one was uploaded. */
  iconCid?: string;
  createdAt: string;
}

/** Build the `radio.rabble.show` record payload. */
export function buildShowRecord(input: ShowRecordInput): Record<string, unknown> {
  const record: Record<string, unknown> = {
    $type: SHOW_RECORD_NSID,
    name: input.name,
    url: input.url,
    createdAt: input.createdAt,
  };
  if (input.description) record.description = input.description;
  if (input.iconCid) record.icon = { $link: input.iconCid };
  return record;
}

export interface ShowRecordResult {
  ok: boolean;
  uri?: string;
  error?: string;
}

export interface PublishShowRecordInput {
  hostDid: string;
  spaceId: string;
  name: string;
  description?: string | null;
  url: string;
  createdAt: string;
  /** R2 key of the show's uploaded album art, if any; uploaded as the icon. */
  artKey?: string | null;
}

/**
 * Write (or update) the show's `radio.rabble.show` record in the host's own
 * repo, through the host's OAuth session. Best-effort: returns a result rather
 * than throwing, so a PDS hiccup never blocks the create/edit that triggered it.
 */
export async function publishShowRecord(
  input: PublishShowRecordInput
): Promise<ShowRecordResult> {
  const log = logger.child({ spaceId: input.spaceId, did: input.hostDid });
  try {
    const agent = await agentForDid(input.hostDid);
    const iconCid = input.artKey
      ? await uploadShowIcon(agent, input.artKey).catch(() => undefined)
      : undefined;
    const { data } = await agent.com.atproto.repo.putRecord({
      repo: input.hostDid,
      collection: SHOW_RECORD_NSID,
      rkey: input.spaceId,
      record: buildShowRecord({
        name: input.name,
        description: input.description,
        url: input.url,
        iconCid,
        createdAt: input.createdAt,
      }),
    });
    log.info('show_record.publish.success', { uri: data.uri });
    return { ok: true, uri: data.uri };
  } catch (err) {
    log.error('show_record.publish.failed', { err });
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Delete the show's `radio.rabble.show` record from the host's repo. */
export async function deleteShowRecord(
  hostDid: string,
  spaceId: string
): Promise<ShowRecordResult> {
  const log = logger.child({ spaceId, did: hostDid });
  try {
    const agent = await agentForDid(hostDid);
    await agent.com.atproto.repo.deleteRecord({
      repo: hostDid,
      collection: SHOW_RECORD_NSID,
      rkey: spaceId,
    });
    log.info('show_record.delete.success');
    return { ok: true };
  } catch (err) {
    log.error('show_record.delete.failed', { err });
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Read the show's uploaded album art from object storage and upload it to the
 * host's PDS, returning the new blob's CID. Best-effort: any failure (no art,
 * storage hiccup, PDS hiccup) resolves to `undefined` so the record is still
 * written, just without an icon.
 */
async function uploadShowIcon(agent: Agent, artKey: string): Promise<string | undefined> {
  const res = await getStorageClient().send(
    new GetObjectCommand({ Bucket: getStorageConfig().bucket, Key: artKey })
  );
  const stream = await toReadableStream(res.Body);
  if (!stream) return undefined;
  const contentType = artKey.endsWith('.png') ? 'image/png' : 'image/jpeg';
  const { data } = await agent.com.atproto.repo.uploadBlob(
    stream as unknown as Uint8Array,
    { encoding: contentType }
  );
  return data.blob.ref.toString();
}

/**
 * Coerce an S3 `GetObject` body (a Web ReadableStream in the Workers runtime,
 * a Node Readable under Node) into a Web ReadableStream, or null if it is not a
 * stream we can hand to the PDS. Mirrors the handling in recording-pds.ts.
 */
async function toReadableStream(body: unknown): Promise<ReadableStream<Uint8Array> | null> {
  if (!body) return null;
  if (body instanceof ReadableStream) return body as ReadableStream<Uint8Array>;
  if (typeof body === 'object' && typeof (body as { pipe?: unknown }).pipe === 'function') {
    const { Readable } = await import('node:stream');
    return Readable.toWeb(body as never) as unknown as ReadableStream<Uint8Array>;
  }
  return null;
}

// --- The follower's `radio.rabble.show.subscription` record -----------------

/**
 * Stable record key for a follow of `showAtUri`, derived from the show it
 * points at (mirroring `blockRkeyFor` in atproto.ts): every character outside
 * the rkey charset is mapped to `_`, so a repeat follow updates the same record
 * and an unfollow deletes one known key. DIDs/URIs whose sanitized form would
 * exceed the 50-character rkey cap fall back to a hash of the value.
 */
export function subscriptionRkeyFor(showAtUri: string): string {
  const sanitized = showAtUri.replace(/[^A-Za-z0-9_-]/g, '_');
  if (sanitized.length <= 50) return sanitized;
  return createHash('sha256').update(showAtUri).digest('hex').slice(0, 48);
}

/** Build the `radio.rabble.show.subscription` record payload. */
export function buildShowSubscription(
  showAtUri: string,
  createdAt: string
): Record<string, unknown> {
  return {
    $type: SHOW_SUBSCRIPTION_NSID,
    show: showAtUri,
    createdAt,
  };
}

/**
 * Write the follower's `radio.rabble.show.subscription` record pointing at
 * `showAtUri`, in the follower's own repo. Best-effort: returns a result rather
 * than throwing.
 */
export async function writeShowSubscription(
  followerDid: string,
  showAtUri: string,
  createdAt: string = new Date().toISOString()
): Promise<ShowRecordResult> {
  const log = logger.child({ follower: followerDid, show: showAtUri });
  try {
    const agent = await agentForDid(followerDid);
    const { data } = await agent.com.atproto.repo.createRecord({
      repo: followerDid,
      collection: SHOW_SUBSCRIPTION_NSID,
      rkey: subscriptionRkeyFor(showAtUri),
      record: buildShowSubscription(showAtUri, createdAt),
    });
    log.info('show_subscription.write.success', { uri: data.uri });
    return { ok: true, uri: data.uri };
  } catch (err) {
    log.error('show_subscription.write.failed', { err });
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Delete the follower's subscription record for `showAtUri`, if present. */
export async function deleteShowSubscription(
  followerDid: string,
  showAtUri: string
): Promise<ShowRecordResult> {
  const log = logger.child({ follower: followerDid, show: showAtUri });
  try {
    const agent = await agentForDid(followerDid);
    await agent.com.atproto.repo.deleteRecord({
      repo: followerDid,
      collection: SHOW_SUBSCRIPTION_NSID,
      rkey: subscriptionRkeyFor(showAtUri),
    });
    log.info('show_subscription.delete.success');
    return { ok: true };
  } catch (err) {
    log.error('show_subscription.delete.failed', { err });
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
