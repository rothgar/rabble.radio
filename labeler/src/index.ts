// Rabble atproto labeler — Cloudflare Worker entrypoint.
//
// A small, self-contained Worker that runs Rabble's own atproto labeler:
//   * serves the XRPC endpoints com.atproto.label.queryLabels and
//     com.atproto.label.subscribeLabels (SSE)
//   * issues (emits) new labels through an authenticated admin endpoint
//
// The labeler's identity is a dedicated Bluesky account (a `did:plc` DID, e.g.
// @labels.rabble.radio). Its DID is supplied via the LABELER_DID secret, and
// its DID document — carrying the secp256k1 public key and the
// `#atproto_labeler` service endpoint — is served by the PLC, not by this
// Worker. The Worker only needs the private key (to sign) and the DID (to
// stamp labels).
//
// Until its key material is provisioned as Worker secrets the labeler is
// "off": the label endpoints return 503 (only /healthz and / still respond).

import { Secp256k1Keypair } from '@atproto/crypto';
import { signLabel, verifyLabel, type LabelPayload } from './label.js';
import { LabelStore, type D1Like } from './store.js';
import {
  jsonHeaders,
  queryResponse,
  sseEncode,
  toAtprotoLabel,
} from './xrpc.js';

interface LabelerEnv {
  DB: D1Like;
  /** base64 secp256k1 private scalar (32 bytes). Secret. */
  LABELER_PRIVATE_KEY?: string;
  /** The labeler's Bluesky-account DID, e.g. `did:plc:…`. */
  LABELER_DID?: string;
  /** Shared token authorising the label-creation endpoint. */
  LABELER_ADMIN_TOKEN?: string;
  /** Override the public base URL; defaults to the request origin. */
  LABELER_URL?: string;
}

interface CtxLike {
  waitUntil(p: Promise<unknown>): void;
  passThroughOnException(): void;
}

const SSE_MAX_MS = 25_000; // stay well under the Worker request-timeout budget
const SSE_POLL_MS = 2_000;
const PAGE_LIMIT = 250;

function isProvisioned(env: LabelerEnv): boolean {
  return Boolean(env.LABELER_PRIVATE_KEY && env.LABELER_DID);
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: jsonHeaders(),
  });
}

function notProvisioned(): Response {
  return json({ error: 'Labeler is not provisioned (missing key material).' }, 503);
}

function didFor(request: Request, env: LabelerEnv): string {
  if (env.LABELER_DID) return env.LABELER_DID;
  // Fallback only; a provisioned labeler always has LABELER_DID set.
  return `did:web:${new URL(request.url).host}`;
}

function serviceEndpoint(request: Request, env: LabelerEnv): string {
  if (env.LABELER_URL) return env.LABELER_URL.replace(/\/$/, '');
  const u = new URL(request.url);
  return `${u.protocol}//${u.host}`;
}

async function handleQueryLabels(request: Request, env: LabelerEnv): Promise<Response> {
  if (!isProvisioned(env)) return notProvisioned();

  const url = new URL(request.url);
  const patterns = collectPatterns(url);
  if (patterns.length === 0) {
    return json({ error: 'uriPatterns is required' }, 400);
  }
  const limit = clampInt(url.searchParams.get('limit'), 1, PAGE_LIMIT, 50);
  const cursor = parseCursor(url.searchParams.get('cursor'));
  if (cursor === null) {
    return json({ error: 'cursor must be a non-negative integer' }, 400);
  }

  const store = new LabelStore(env.DB);
  const { labels, cursor: nextCursor } = await store.query(patterns, limit, cursor);
  const did = didFor(request, env);
  return json(queryResponse(labels.map((l) => toAtprotoLabel(l, did)), nextCursor));
}

/**
 * Stream new labels to a subscriber.
 *
 * Deliberate simplification: the atproto spec's `subscribeLabels` is a
 * WebSocket carrying binary DRISL-CBOR frames, but this Worker serves the
 * stream as Server-Sent Events (JSON text) instead. That is enough for a
 * labeler that only ever appends labels, and keeps the Worker free of a
 * WebSocket upgrade and binary framing. A spec-exact WebSocket/binary
 * implementation is a documented follow-up (see the README).
 */
async function handleSubscribeLabels(request: Request, env: LabelerEnv): Promise<Response> {
  if (!isProvisioned(env)) return notProvisioned();

  const url = new URL(request.url);
  const cursor = parseCursor(url.searchParams.get('cursor'));
  if (cursor === null) {
    return json({ error: 'cursor must be a non-negative integer' }, 400);
  }
  const startSeq = cursor ?? 0;

  const store = new LabelStore(env.DB);
  const did = didFor(request, env);

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const textEncoder = new TextEncoder();
      let lastSeq = startSeq;
      try {
        // Backfill: everything already stored after the cursor.
        const backfill = await store.since(startSeq, PAGE_LIMIT);
        if (backfill.length > 0) {
          controller.enqueue(
            textEncoder.encode(
              sseEncode(
                JSON.stringify({
                  seq: backfill[backfill.length - 1].seq,
                  labels: backfill.map((l) => toAtprotoLabel(l, did)),
                }),
              ),
            ),
          );
          lastSeq = backfill[backfill.length - 1].seq;
        }

        // Follow: poll for new labels until the client goes away or we hit the
        // Worker's request-timeout budget.
        const deadline = Date.now() + SSE_MAX_MS;
        while (Date.now() < deadline) {
          await sleep(SSE_POLL_MS);
          const fresh = await store.since(lastSeq, PAGE_LIMIT);
          if (fresh.length > 0) {
            controller.enqueue(
              textEncoder.encode(
                sseEncode(
                  JSON.stringify({
                    seq: fresh[fresh.length - 1].seq,
                    labels: fresh.map((l) => toAtprotoLabel(l, did)),
                  }),
                ),
              ),
            );
            lastSeq = fresh[fresh.length - 1].seq;
          } else {
            // Keep-alive comment so intermediaries don't treat the stream as idle.
            controller.enqueue(textEncoder.encode(': keep-alive\n\n'));
          }
        }
      } catch {
        // Client disconnected or an error occurred; just stop streaming.
      } finally {
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      'access-control-allow-origin': '*',
      'content-encoding': 'none',
      connection: 'keep-alive',
    },
  });
}

/**
 * Create (emit) a new label. Gated by the shared admin token so arbitrary
 * clients cannot mint labels.
 */
async function handleCreateLabel(request: Request, env: LabelerEnv): Promise<Response> {
  if (!isProvisioned(env)) return notProvisioned();

  const token = env.LABELER_ADMIN_TOKEN;
  if (!token) return json({ error: 'Label creation is disabled (no admin token).' }, 403);
  const auth = request.headers.get('authorization') ?? '';
  const provided = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
  if (!(await timingSafeEqual(provided, token))) {
    return json({ error: 'Unauthorized' }, 401);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }
  // Validate before signing or storing: the store has no delete path, so a
  // malformed row would persist forever with a signature that can never verify.
  const problem = validateCreateLabelBody(body);
  if (problem) return json({ error: problem }, 400);
  const { src, val, cts } = body as { src: string; val: string; cts?: string };

  const did = didFor(request, env);
  const keypair = await Secp256k1Keypair.import(
    base64ToBytes(env.LABELER_PRIVATE_KEY as string),
  );
  const payload: LabelPayload = {
    did,
    uri: src,
    val,
    cts: cts ?? new Date().toISOString(),
  };
  const sig = await signLabel(keypair, payload);

  const store = new LabelStore(env.DB);
  const seq = await store.add({ src, val, cts: payload.cts, sig });

  return json(
    {
      seq,
      ...toAtprotoLabel({ seq, src, val, cts: payload.cts, sig }, did),
    },
    201,
  );
}

/**
 * The Worker entrypoint. Routes to the two XRPC read endpoints, the admin
 * label-creation endpoint, and a health check.
 */
const worker = {
  async fetch(request: Request, env: LabelerEnv, _ctx: CtxLike): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'GET' || request.method === 'HEAD') {
      switch (path) {
        case '/xrpc/com.atproto.label.queryLabels':
          return handleQueryLabels(request, env);
        case '/xrpc/com.atproto.label.subscribeLabels':
          return handleSubscribeLabels(request, env);
        case '/healthz':
          return json({
            status: isProvisioned(env) ? 'ok' : 'unprovisioned',
            provisioned: isProvisioned(env),
          });
        case '/':
          return json({
            service: 'rabble-labeler',
            did: didFor(request, env),
            endpoints: [
              '/xrpc/com.atproto.label.queryLabels',
              '/xrpc/com.atproto.label.subscribeLabels',
            ],
          });
      }
    }

    if (request.method === 'POST' && path === '/admin/labels') {
      return handleCreateLabel(request, env);
    }

    return new Response('Not Found', { status: 404 });
  },
};

export default worker;

// --- helpers ---------------------------------------------------------------

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function collectPatterns(url: URL): string[] {
  const out: string[] = [];
  for (const raw of url.searchParams.getAll('uriPatterns')) {
    for (const part of raw.split(',')) {
      const p = part.trim();
      if (p) out.push(p);
    }
  }
  return out;
}

/**
 * Constant-time string equality for secrets. Both inputs are hashed to a fixed
 * 32-byte digest first (so the comparison length never leaks a token's length),
 * then compared byte-by-byte with no early exit, so running time does not
 * reveal how many leading bytes match.
 */
async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const da = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(a)));
  const db = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(b)));
  let diff = da.length ^ db.length;
  const n = Math.min(da.length, db.length);
  for (let i = 0; i < n; i++) diff |= da[i] ^ db[i];
  return diff === 0;
}

function clampInt(raw: string | null, min: number, max: number, fallback: number): number {
  if (raw === null || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/**
 * Parse a `cursor` query param into a non-negative integer seq. Returns
 * `undefined` when the param is absent or empty, `null` when it is present but
 * not a non-negative integer (so the caller can reject it with a 400), and the
 * parsed value otherwise.
 */
function parseCursor(raw: string | null): number | null | undefined {
  if (raw === null || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) return null;
  return n;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// --- admin label-creation validation ------------------------------------------

/** atproto's limit on a label value's length, in UTF-8 bytes. */
const MAX_LABEL_VALUE_BYTES = 128;

// Real AT URIs (at://<did>/<collection>/<rkey>) are well under this; the cap
// stops a mistyped or maliciously long src from persisting a row no consumer
// will ever accept, which the store cannot later delete.
const MAX_SRC_LENGTH = 256;

// The only label values this labeler may issue. This must stay in sync with
// YOUTUBE_CATEGORIES in src/lib/tags.ts — the single source of truth that
// scripts/labeler-publish-service.mjs publishes as the labeler's labelValues.
// tests/labeler/admin-labels.test.ts fails CI if the two ever drift apart.
export const ALLOWED_LABEL_VALUES: readonly string[] = [
  'Autos & Vehicles',
  'Comedy',
  'Education',
  'Entertainment',
  'Film & Animation',
  'Gaming',
  'Howto & Style',
  'Music',
  'News & Politics',
  'Nonprofits & Activism',
  'People & Blogs',
  'Pets & Animals',
  'Science & Technology',
  'Sports',
  'Travel & Events',
];

// AT URIs look like `at://did:plc:…/app.bsky.feed.post/3abc`. The DID part
// contains colons, so the WHATWG URL parser cannot parse them; this check
// keeps the Worker free of the full @atproto/api client.
const AT_URI_RE = /^at:\/\/[A-Za-z0-9._~:-]+(?:\/[A-Za-z0-9._~-]+)*\/?$/;

const RFC3339_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Validate a `POST /admin/labels` body before anything is signed or stored.
 * Returns an error message, or null when the body is a valid
 * `{ src, val, cts? }` label.
 */
function validateCreateLabelBody(body: unknown): string | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return 'Body must be a JSON object with "src" and "val"';
  }
  const { src, val, cts, neg, exp } = body as {
    src?: unknown;
    val?: unknown;
    cts?: unknown;
    neg?: unknown;
    exp?: unknown;
  };
  // We only ever issue permanent, positive labels. A retraction (neg) or an
  // expiry (exp) is rejected outright rather than silently stored: silently
  // ignoring either would persist a label meaning something different from what
  // the caller asked for, and the store has no delete path to fix it.
  if (neg) {
    return '"neg" (retraction) is not supported: this labeler only issues positive labels';
  }
  if (exp) {
    return '"exp" (expiry) is not supported: this labeler only issues permanent labels';
  }
  if (!isAtUri(src)) return '"src" must be an AT URI (at://…)';
  if (src.length > MAX_SRC_LENGTH) {
    return `"src" must be at most ${MAX_SRC_LENGTH} characters`;
  }
  if (typeof val !== 'string' || val.length === 0) {
    return '"val" must be a non-empty string';
  }
  // Only the labeler's published categories may be issued. Anything else (e.g.
  // a global Bluesky value like "!hide") is rejected so a leaked admin token
  // cannot mint arbitrary labels against arbitrary accounts or records.
  if (!ALLOWED_LABEL_VALUES.includes(val)) {
    return '"val" must be one of the labeler\'s published label values';
  }
  if (new TextEncoder().encode(val).length > MAX_LABEL_VALUE_BYTES) {
    return `"val" must be at most ${MAX_LABEL_VALUE_BYTES} UTF-8 bytes`;
  }
  if (cts !== undefined && !isRfc3339Timestamp(cts)) {
    return '"cts" must be an RFC 3339 timestamp';
  }
  return null;
}

function isAtUri(value: unknown): value is string {
  return typeof value === 'string' && AT_URI_RE.test(value);
}

function isRfc3339Timestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = RFC3339_RE.exec(value);
  if (!m) return false;
  const [, year, month, day, hour, minute, second, offset] = m;
  if (Number(month) < 1 || Number(month) > 12) return false;
  const daysInMonth = new Date(Date.UTC(Number(year), Number(month), 0)).getDate();
  if (Number(day) < 1 || Number(day) > daysInMonth) return false;
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return false;
  if (offset !== 'Z') {
    // Offset is "+HH:MM" or "-HH:MM".
    if (Number(offset.slice(1, 3)) > 23) return false;
    if (Number(offset.slice(4, 6)) > 59) return false;
  }
  return true;
}

// Re-exported for tests and for consumers that want to verify a label directly
// against the labeler's public key.
export { verifyLabel };
export type { LabelPayload };
