// src/lib/labeler.ts
//
// Client for Rabble's own atproto labeler (the `labeler/` Worker, issue
// #1027). The labeler keeps its label store in its own D1 database, so the
// app talks to it over HTTP through the admin endpoint rather than writing to
// its database directly.
//
// The labeler is "off" until its key material is provisioned; from the app's
// side the same is true while LABELER_URL / LABELER_ADMIN_TOKEN are unset —
// every call is then a logged no-op, never an error, so a missing labeler
// can never break the flow that wanted to emit a label.

import { logger } from '@/lib/logger';

/** How long to wait on the labeler before giving up on one label. */
const REQUEST_TIMEOUT_MS = 5_000;

interface LabelerConfig {
  url: string;
  token: string;
}

/**
 * Read the labeler's base URL and admin token from the environment. Returns
 * null when either is missing — i.e. the labeler is not configured for this
 * deployment and no labels can be emitted.
 */
function labelerConfig(): LabelerConfig | null {
  const url = process.env.LABELER_URL?.trim();
  const token = process.env.LABELER_ADMIN_TOKEN?.trim();
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ''), token };
}

/**
 * True when the labeler has been provisioned (both URL and admin token set).
 * Callers use this to skip tracking work entirely when no labels can exist, so
 * an unprovisioned deployment does not accumulate tracking rows for labels that
 * can never be minted.
 */
export function isLabelerConfigured(): boolean {
  return labelerConfig() !== null;
}

/**
 * The outcome of an emit attempt. Callers use it to decide whether a label may
 * now exist and so must be tracked as retractable:
 *
 * - `'accepted'`    — the labeler confirmed it stored the label.
 * - `'rejected'`    — the labeler refused the label as invalid (a 400). It
 *                     will refuse the same label every time, so retrying it is
 *                     pointless.
 * - `'not_created'` — the label was definitely NOT stored: the labeler is not
 *                     configured, it refused the request for another reason
 *                     (auth, rate limit), or the request never reached it
 *                     (connection failure).
 * - `'unknown'`     — the request was sent but no definitive answer arrived
 *                     (a timeout, or a 5xx that may or may not have been
 *                     applied). The label MAY exist, so callers must treat it
 *                     as possibly outstanding.
 */
export type EmitResult = 'accepted' | 'rejected' | 'not_created' | 'unknown';

/**
 * Emit one label: `val` on the AT URI (or DID) `src`, through the labeler's
 * admin endpoint.
 *
 * Pass `neg` to issue a *negation* (retraction) label instead of a positive
 * one (issue #1057): it retracts a (src, val) pair this labeler previously
 * issued. Best-effort by contract: never throws.
 *
 * The result distinguishes "definitely not created" from "maybe created" so
 * callers can avoid tracking a label that was never minted (see
 * `show-labels.ts`): a timeout or a 5xx is `'unknown'` because the labeler may
 * well have stored the label before we gave up waiting, whereas a missing
 * config, a client-error rejection, or a connection that never connected means
 * no label exists.
 */
export async function emitLabel(
  src: string,
  val: string,
  neg = false,
): Promise<EmitResult> {
  const config = labelerConfig();
  if (!config) {
    logger.info('labeler.emit_skipped', { reason: 'not_configured', src, val, neg });
    return 'not_created';
  }

  // A manual controller (rather than AbortSignal.timeout) lets us tell a
  // timeout apart from a connection failure in the catch block below: a
  // timeout means the labeler *may* have stored the label, a connection
  // failure means it definitely did not receive it.
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);

  try {
    // Only send `neg` for a retraction: a positive label omits it, so the wire
    // body stays identical to the pre-negation form for the common case.
    const body: Record<string, unknown> = { src, val };
    if (neg) body.neg = true;
    const res = await fetch(`${config.url}/admin/labels`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${config.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    // A response arrived, so the labeler definitely saw the request.
    if (res.ok) return 'accepted';
    // A 5xx means the server errored after receiving the request; it may still
    // have stored the label, so treat it as unknown rather than a definite
    // miss. A 4xx is a definite rejection.
    if (res.status >= 500) {
      logger.warn('labeler.emit_server_error', { src, val, neg, status: res.status });
      return 'unknown';
    }
    logger.warn('labeler.emit_rejected', { src, val, neg, status: res.status });
    return res.status === 400 ? 'rejected' : 'not_created';
  } catch (err) {
    // A timeout means the request was sent but no answer arrived in time, so
    // the label may have been stored; any other failure (connection refused,
    // DNS, …) means it never reached the labeler and nothing was created.
    const unknown = timedOut;
    logger.warn('labeler.emit_failed', { src, val, neg, timedOut: unknown, err });
    return unknown ? 'unknown' : 'not_created';
  } finally {
    clearTimeout(timeoutId);
  }
}
