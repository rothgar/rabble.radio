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
 * Emit one label: `val` on the AT URI (or DID) `src`, through the labeler's
 * admin endpoint.
 *
 * Pass `neg` to issue a *negation* (retraction) label instead of a positive
 * one (issue #1057): it retracts a (src, val) pair this labeler previously
 * issued. Best-effort by contract: never throws. Returns true when the
 * labeler accepted the label, false when it could not be emitted (labeler not
 * configured, unreachable, or rejected it).
 */
export async function emitLabel(
  src: string,
  val: string,
  neg = false,
): Promise<boolean> {
  const config = labelerConfig();
  if (!config) {
    logger.info('labeler.emit_skipped', { reason: 'not_configured', src, val, neg });
    return false;
  }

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
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!res.ok) {
      logger.warn('labeler.emit_rejected', {
        src,
        val,
        neg,
        status: res.status,
      });
      return false;
    }
    return true;
  } catch (err) {
    logger.warn('labeler.emit_failed', { src, val, neg, err });
    return false;
  }
}
