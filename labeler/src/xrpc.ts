// XRPC response shaping for the `com.atproto.label` namespace.
//
// The wire format follows the atproto lexicons `com.atproto.label.queryLabels`
// and `com.atproto.label.subscribeLabels` (see the atproto repo's
// `lexicons/com/atproto/label/`). A label on the wire is a
// `com.atproto.label.defs#label` object: `src` is the *labeler's* DID, `uri`
// is the AT URI the label applies to, and `sig` is a `bytes` field.
//
// Two serialisations of the same label are produced:
//   * `queryLabels` returns JSON, where a `bytes` field is encoded as
//     `{"$bytes": "<base64>"}` — see {@link toLabelJson}.
//   * `subscribeLabels` is a WebSocket of DAG-CBOR frames, where a `bytes`
//     field is a CBOR byte string — see {@link encodeSubscribeFrame}.

import { drislEncode } from './cbor.js';
import { base64UrlToBytes, bytesToBase64 } from './label.js';
import type { StoredLabel } from './store.js';

/** A label as it appears on the wire (`com.atproto.label.defs#label`). */
export interface AtprotoLabel {
  /** DID of the labeler (the actor that created the label). */
  src: string;
  /** AT URI the label applies to. */
  uri: string;
  /** The label value. */
  val: string;
  /** Creation time, RFC 3339. */
  cts: string;
  /** Label version. */
  ver: number;
  /** Whether this is a negation (retraction) label. */
  neg: boolean;
  /** The secp256k1 signature over the label (minus `sig`), as raw bytes. */
  sig: Uint8Array;
}

/**
 * Map an internally-stored label to the on-the-wire atproto shape. The
 * internal `src` (an AT URI or the host's DID) becomes the wire `uri`; the
 * labeler's DID becomes the wire `src`. `ver` is fixed at 1; `neg` carries the
 * stored label's negation flag through so retractions reach the wire.
 */
export function toAtprotoLabel(stored: StoredLabel, labelerDid: string): AtprotoLabel {
  return {
    src: labelerDid,
    uri: stored.src,
    val: stored.val,
    cts: stored.cts,
    ver: 1,
    neg: stored.neg,
    sig: base64UrlToBytes(stored.sig),
  };
}

/**
 * The JSON (XRPC) form of a label, for `queryLabels` responses. A `bytes`
 * field is encoded in XRPC JSON as `{"$bytes": "<base64>"}`, so the raw
 * signature bytes are wrapped that way (standard base64, padded).
 */
export function toLabelJson(label: AtprotoLabel): Record<string, unknown> {
  return {
    src: label.src,
    uri: label.uri,
    val: label.val,
    cts: label.cts,
    ver: label.ver,
    neg: label.neg,
    sig: { $bytes: bytesToBase64(label.sig) },
  };
}

/** Body for a `queryLabels` response (labels in their JSON form). */
export function queryResponse(
  labels: AtprotoLabel[],
  cursor?: number,
): { labels: Record<string, unknown>[]; cursor?: string } {
  const body: { labels: Record<string, unknown>[]; cursor?: string } = {
    labels: labels.map(toLabelJson),
  };
  if (cursor !== undefined) body.cursor = String(cursor);
  return body;
}

// --- subscribeLabels WebSocket framing --------------------------------------
//
// The subscription is a stream of CBOR frames. Each frame is the CBOR encoding
// of a *header* immediately followed by the CBOR encoding of a *body* (two
// concatenated CBOR data items), matching the atproto xrpc-server frame format:
//
//   header  { op: 1, t: "#labels" }        (op 1 = message)
//   body    { seq, labels: [ …label… ] }
//
// An error frame uses header `{ op: -1 }` and body `{ error, message? }`.

const FRAME_OP_MESSAGE = 1;
const FRAME_OP_ERROR = -1;
const LABELS_TYPE = '#labels';

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/**
 * Encode a `subscribeLabels` message frame carrying a batch of labels. The
 * result is the CBOR header concatenated with the CBOR body, ready to be sent
 * as a single WebSocket binary message.
 */
export function encodeSubscribeFrame(seq: number, labels: AtprotoLabel[]): Uint8Array {
  const header = drislEncode({ op: FRAME_OP_MESSAGE, t: LABELS_TYPE });
  const body = drislEncode({ seq, labels });
  return concatBytes(header, body);
}

/** Encode an `subscribeLabels` error frame (e.g. a future cursor). */
export function encodeErrorFrame(error: string, message?: string): Uint8Array {
  const header = drislEncode({ op: FRAME_OP_ERROR });
  const body = drislEncode(message === undefined ? { error } : { error, message });
  return concatBytes(header, body);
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
