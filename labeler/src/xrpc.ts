// XRPC response shaping for the `com.atproto.label` namespace.
//
// The wire format follows the atproto lexicons `com.atproto.label.queryLabels`
// and `com.atproto.label.subscribeLabels` (see the atproto repo's
// `lexicons/com/atproto/label/`). A label on the wire uses the
// `com.atproto.label.defs#label` shape, where `src` is the *labeler's* DID and
// `uri` is the AT URI the label applies to — note that is the inverse of how
// we name the fields internally (where `src` is the AT URI being labelled).

import type { StoredLabel } from './store.js';

/** A label as transmitted on the wire (`com.atproto.label.defs#label`). */
export interface AtprotoLabel {
  /** DID of the labeler (the actor that created the label). */
  src: string;
  /** AT URI the label applies to. */
  uri: string;
  /** The label value. */
  val: string;
  /** Creation time, RFC 3339. */
  cts: string;
  /** base64url secp256k1 signature over the label's DRISL encoding. */
  sig: string;
}

/**
 * Map an internally-stored label to the on-the-wire atproto shape. The
 * internal `src` (the AT URI) becomes the wire `uri`; the labeler's DID
 * becomes the wire `src`.
 */
export function toAtprotoLabel(stored: StoredLabel, labelerDid: string): AtprotoLabel {
  return {
    src: labelerDid,
    uri: stored.src,
    val: stored.val,
    cts: stored.cts,
    sig: stored.sig,
  };
}

/** Body for a `queryLabels` response. */
export function queryResponse(
  labels: AtprotoLabel[],
  cursor?: number,
): { labels: AtprotoLabel[]; cursor?: string } {
  const body: { labels: AtprotoLabel[]; cursor?: string } = { labels };
  if (cursor !== undefined) body.cursor = String(cursor);
  return body;
}

/** A single `subscribeLabels` stream message (a batch of new labels). */
export interface SubscribeEvent {
  seq: number;
  labels: AtprotoLabel[];
}

/** The "outdated cursor" info message, sent when the cursor is too old. */
export interface OutdatedCursorEvent {
  name: 'OutdatedCursor';
  message?: string;
}

/**
 * Format one Server-Sent-Events frame. `data` is JSON-encoded by the caller.
 * Trailing blank line delimits the event per the SSE spec.
 */
export function sseEncode(data: string): string {
  return `data: ${data}\n\n`;
}

/**
 * Build the `Content-Type` and other headers common to XRPC JSON responses.
 * XRPC responses set a `Content-Type` of `application/hal+json` when the
 * request asks for it, but plain `application/json` is the safe default and is
 * what clients accept.
 */
export function jsonHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    ...extra,
  };
}
