// Rabble atproto labeler — Cloudflare Worker entrypoint.
//
// A small, self-contained Worker that runs Rabble's own atproto labeler:
//   * serves the XRPC endpoints com.atproto.label.queryLabels (JSON) and
//     com.atproto.label.subscribeLabels (a WebSocket of DAG-CBOR frames)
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
import { LabelStore, type D1Like, type StoredLabel } from './store.js';
import {
  encodeErrorFrame,
  encodeSubscribeFrame,
  jsonHeaders,
  queryResponse,
  toAtprotoLabel,
  toLabelJson,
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
  /**
   * Durable Object namespace backing the read-endpoint rate limiter. One DO
   * instance per client IP (keyed on CF-Connecting-IP) enforces the window.
   * Absent in local dev and in tests, in which case reads are not rate
   * limited. Bound in wrangler.jsonc as RATE_LIMITER (class RateLimiterDO).
   */
  RATE_LIMITER?: RateLimiterNamespace;
}

/**
 * The slice of a Durable Object namespace the rate limiter needs: enough to
 * derive a stable per-client id and reach the instance that enforces the
 * window. Typed loosely (id is `unknown`) so it matches both the real Workers
 * namespace and the lightweight fakes used in tests.
 */
interface RateLimiterNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): {
    fetch(input: string, init?: RequestInit): Promise<Response>;
  };
}

interface CtxLike {
  waitUntil(p: Promise<unknown>): void;
  passThroughOnException(): void;
}

// How often the subscribeLabels push loop polls D1 for new labels. A
// WebSocket connection is long-lived, so this poll interval is the only thing
// that bounds how fresh the stream is.
const SUBSCRIBE_POLL_MS = 2_000;
const PAGE_LIMIT = 250;
// How long a single subscribeLabels connection may stay open before the server
// closes it (the client then reconnects and resumes from its last cursor).
//
// This is also the DoS bound on concurrent subscriptions: with the per-IP rate
// limit of RATE_LIMIT_MAX upgrades per RATE_LIMIT_WINDOW_MS, a lifetime of N
// seconds caps the number of sockets one IP can hold open at roughly
// RATE_LIMIT_MAX * (N / 60) (e.g. 60/min x 60s => ~60 concurrent), which in
// turn caps the D1 read load one client can drive. Bounding the lifetime is
// what keeps the subscription cost bounded rather than letting an attacker
// accumulate an unbounded number of long-lived, D1-polling sockets.
const MAX_SUBSCRIBE_LIFETIME_MS = 60 * 1000;
// Hard cap on how many uriPatterns a single queryLabels request may carry.
// Each pattern becomes a bound parameter, and D1 caps bound parameters per
// query, so an unbounded list would both blow that limit and build an
// arbitrarily large query. Kept well under the D1 bound-parameter ceiling.
// (Not exported: Workers only allow function/handler named exports.)
const MAX_URI_PATTERNS = 50;
// Per-client read rate limit, enforced by the RateLimiterDO Durable Object:
// at most RATE_LIMIT_MAX requests per RATE_LIMIT_WINDOW_MS per client IP.
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 60;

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

function rateLimited(): Response {
  return json({ error: 'Too many requests' }, 429);
}

/**
 * Ask the read-endpoint rate limiter whether this request may proceed. The
 * limiter is a Durable Object keyed by the client's IP (CF-Connecting-IP) so
 * one client can't starve the others. With no limiter binding configured
 * (local dev, tests) reads are allowed. A limiter that throws fails open: a
 * rate-limiter glitch should not take the whole labeler down.
 */
async function rateLimitOk(request: Request, env: LabelerEnv): Promise<boolean> {
  const limiter = env.RATE_LIMITER;
  if (!limiter) return true;
  const key = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  try {
    const res = await limiter.get(limiter.idFromName(key)).fetch('http://ratelimit/check');
    const body = (await res.json()) as { allowed: boolean };
    return body.allowed;
  } catch {
    return true;
  }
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
  if (!(await rateLimitOk(request, env))) return rateLimited();

  const url = new URL(request.url);
  const patterns = collectPatterns(url);
  if (patterns.length === 0) {
    return json({ error: 'uriPatterns is required' }, 400);
  }
  if (patterns.length > MAX_URI_PATTERNS) {
    return json({ error: `too many uriPatterns (max ${MAX_URI_PATTERNS})` }, 400);
  }
  const limit = clampInt(url.searchParams.get('limit'), 1, PAGE_LIMIT, 50);
  const cursor = parseCursor(url.searchParams.get('cursor'));
  if (cursor === null) {
    return json({ error: 'cursor must be a non-negative integer' }, 400);
  }

  const store = new LabelStore(env.DB);
  let result: { labels: StoredLabel[]; cursor?: number };
  try {
    result = await store.query(patterns, limit, cursor);
  } catch {
    // A store failure (D1 error, an over-large query, …) is a server fault,
    // not a client one: report it as a structured 5xx rather than letting it
    // escape as an unhandled 500.
    return json({ error: 'Failed to query labels' }, 500);
  }
  const did = didFor(request, env);
  return json(queryResponse(result.labels.map((l) => toAtprotoLabel(l, did)), result.cursor));
}

/**
 * Stream new labels to a subscriber over a WebSocket.
 *
 * `subscribeLabels` is an XRPC *subscription*: a WebSocket whose messages are
 * DAG-CBOR frames, each a `{op, t}` header followed by a body
 * (`{seq, labels}`). The client sends nothing; we push a frame whenever new
 * labels are issued. The client's disconnect is observed through the server
 * end's close/error events, which stops the push loop.
 */
async function handleSubscribeLabels(
  request: Request,
  env: LabelerEnv,
  ctx: CtxLike,
): Promise<Response> {
  if (!isProvisioned(env)) return notProvisioned();
  if (!(await rateLimitOk(request, env))) return rateLimited();

  // A subscription is only valid as a WebSocket upgrade handshake. Reject
  // anything else — a plain GET/HEAD, or a GET without the upgrade headers —
  // before doing any subscription work, so a non-upgrade request never creates
  // a socket or a 101 response.
  const isWsUpgrade =
    request.method === 'GET' &&
    /websocket/i.test(request.headers.get('Upgrade') ?? '') &&
    /upgrade/i.test(request.headers.get('Connection') ?? '');
  if (!isWsUpgrade) {
    return json({ error: 'WebSocket upgrade required' }, 400);
  }

  const url = new URL(request.url);
  const cursor = parseCursor(url.searchParams.get('cursor'));
  if (cursor === null) {
    return json({ error: 'cursor must be a non-negative integer' }, 400);
  }
  const startSeq = cursor ?? 0;

  const store = new LabelStore(env.DB);
  const did = didFor(request, env);

  // The Cloudflare WebSocket-server API (WebSocketPair, and the `webSocket`
  // Response option) is not part of the DOM lib this project typechecks
  // against, so it is reached through a narrow cast rather than pulling the
  // full @cloudflare/workers-types into the app's type graph.
  const WsPairCtor = (
    globalThis as unknown as { WebSocketPair: new () => [WsClientEnd, WsServerEnd] }
  ).WebSocketPair;
  const [client, server] = new WsPairCtor();

  // Accept the connection on the server end. Without this the socket never
  // opens: no frames are delivered and the client hangs on the handshake.
  server.accept();

  // The client sends nothing on a subscription, so its disconnect is the only
  // signal that the socket is gone. The Workers WebSocket is not async-iterable
  // (you cannot `for await` it), so the disconnect is observed through the
  // server end's close/error events rather than by draining a stream.
  let closed = false;
  const onGone = () => {
    closed = true;
  };
  server.addEventListener('close', onGone);
  server.addEventListener('error', onGone);

  // Push the backfill, then keep polling for new labels until the client goes
  // away or the subscription reaches its maximum lifetime. Registered with
  // waitUntil so the isolate is not recycled mid-stream.
  const pushLoop = (async () => {
    const startedAt = Date.now();
    try {
      // A cursor beyond the newest label is a client error. The subscription is
      // already established (the 101 upgrade has happened), so report it the way
      // the XRPC subscription protocol does: an error frame over the socket,
      // then close. A plain HTTP error body would never be read, because the
      // client is waiting on the upgraded socket, not an HTTP body.
      if (startSeq > (await store.latestSeq())) {
        server.send(encodeErrorFrame('FutureCursor', 'Cursor is in the future'));
        server.close();
        return;
      }
      const backfill = await store.since(startSeq, PAGE_LIMIT);
      if (backfill.length > 0) {
        server.send(
          encodeSubscribeFrame(
            backfill[backfill.length - 1].seq,
            backfill.map((l) => toAtprotoLabel(l, did)),
          ),
        );
      }
      let lastSeq = backfill.length > 0 ? backfill[backfill.length - 1].seq : startSeq;
      while (!closed) {
        if (Date.now() - startedAt >= MAX_SUBSCRIBE_LIFETIME_MS) break;
        await sleep(SUBSCRIBE_POLL_MS);
        if (closed) break;
        const fresh = await store.since(lastSeq, PAGE_LIMIT);
        if (fresh.length > 0) {
          server.send(
            encodeSubscribeFrame(
              fresh[fresh.length - 1].seq,
              fresh.map((l) => toAtprotoLabel(l, did)),
            ),
          );
          lastSeq = fresh[fresh.length - 1].seq;
        }
      }
      // If the loop ended because the lifetime cap was hit (rather than the
      // client disconnecting), close our side so the client reconnects and
      // resumes from its last cursor. Bounding the lifetime stops one
      // subscription from pinning an isolate and D1 reads indefinitely.
      if (!closed) {
        try {
          server.close(1000, 'subscription lifetime limit reached');
        } catch {
          /* already closed */
        }
      }
    } catch {
      // A transient store error (or a send to a vanished client) ends the
      // stream. Close our side so the client sees the close and reconnects
      // with its cursor, instead of being left on a live-but-silent socket.
      try {
        server.close(1011, 'labeler error; please reconnect');
      } catch {
        /* already closed */
      }
    }
  })();
  ctx.waitUntil(pushLoop);

  return new Response(
    null,
    {
      status: 101,
      headers: { connection: 'Upgrade', upgrade: 'websocket' },
      // Cloudflare Workers extension: attach the *client* end of the socket to
      // the 101 response. We keep the server end for sending frames and for
      // observing the client's disconnect.
      webSocket: client,
    } as ResponseInit,
  );
}

// Minimal shapes for the Cloudflare WebSocket-server API, which the DOM lib
// this project typechecks against does not describe.
interface WsServerEnd {
  accept(): void;
  send(data: Uint8Array | string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'close' | 'error' | 'message', listener: () => void): void;
}
/** Opaque client end of the socket pair, handed to the 101 response. */
type WsClientEnd = object;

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
  const { src, val, cts, neg } = body as {
    src: string;
    val: string;
    cts?: string;
    neg?: boolean;
  };
  const isNegation = neg === true;

  const did = didFor(request, env);
  const keypair = await Secp256k1Keypair.import(
    base64ToBytes(env.LABELER_PRIVATE_KEY as string),
  );
  const payload: LabelPayload = {
    did,
    uri: src,
    val,
    cts: cts ?? new Date().toISOString(),
    neg: isNegation,
  };
  const sig = await signLabel(keypair, payload);

  const store = new LabelStore(env.DB);
  const seq = await store.add({ src, val, cts: payload.cts, neg: isNegation, sig });

  // Shape the response through toLabelJson so `sig` comes back in the XRPC
  // `bytes` form ({"$bytes": …}) rather than a raw Uint8Array, which would
  // serialise to a numeric-keyed object.
  const created = toAtprotoLabel(
    { seq, src, val, cts: payload.cts, neg: isNegation, sig },
    did,
  );
  return json({ seq, ...toLabelJson(created) }, 201);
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
          return handleSubscribeLabels(request, env, _ctx);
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

/**
 * Per-client rate limiter, one Durable Object instance per client IP.
 *
 * A fixed-window counter: each instance counts requests within a rolling window
 * and reports whether the caller is still under the limit. The counter lives in
 * instance memory; if the isolate is recycled the counter simply resets, which
 * is an acceptable failure mode for a DoS backstop (it only ever lets a little
 * extra traffic through, never blocks legitimate clients).
 */
export class RateLimiterDO {
  private count = 0;
  private windowStart = 0;

  async fetch(_request: Request): Promise<Response> {
    const now = Date.now();
    if (this.windowStart === 0 || now - this.windowStart >= RATE_LIMIT_WINDOW_MS) {
      this.windowStart = now;
      this.count = 0;
    }
    this.count += 1;
    const allowed = this.count <= RATE_LIMIT_MAX;
    return new Response(JSON.stringify({ allowed }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
}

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

// The only label values this labeler may issue: the slugs of
// YOUTUBE_CATEGORIES in src/lib/tags.ts (categoryToSlug in
// src/lib/show-topics.ts), which scripts/labeler-publish-service.mjs publishes
// as the labeler's labelValues. atproto label values are lowercase ASCII with
// hyphens. tests/labeler/admin-labels.test.ts fails CI if the lists drift.
export const ALLOWED_LABEL_VALUES: readonly string[] = [
  'autos-vehicles',
  'comedy',
  'education',
  'entertainment',
  'film-animation',
  'gaming',
  'howto-style',
  'music',
  'news-politics',
  'nonprofits-activism',
  'people-blogs',
  'pets-animals',
  'science-technology',
  'sports',
  'travel-events',
];

// AT URIs look like `at://did:plc:…/app.bsky.feed.post/3abc`. The DID part
// contains colons, so the WHATWG URL parser cannot parse them; this check
// keeps the Worker free of the full @atproto/api client.
const AT_URI_RE = /^at:\/\/[A-Za-z0-9._~:-]+(?:\/[A-Za-z0-9._~-]+)*\/?$/;

// A DID (did:<method>:<method-specific-id>), e.g. the host's own `did:plc:…`
// account, which is the subject of the account-level rollup label.
const DID_RE = /^did:[a-z][a-z0-9+.-]*:[A-Za-z0-9._~:-]+$/;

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
  // A retraction (neg) is a first-class label (issue #1057); it must be a real
  // boolean, never silently dropped. An expiry (exp) is still unsupported:
  // silently ignoring it would persist a label meaning something different from
  // what the caller asked for, and the store has no delete path to fix it.
  if (neg !== undefined && typeof neg !== 'boolean') {
    return '"neg" must be a boolean';
  }
  if (exp) {
    return '"exp" (expiry) is not supported: this labeler only issues permanent labels';
  }
  if (!isValidSubject(src)) return '"src" must be an AT URI (at://…) or a DID (did:…)';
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

function isDid(value: unknown): value is string {
  return typeof value === 'string' && DID_RE.test(value);
}

// A label subject is either an AT URI (a record in a host's repo) or a DID
// (the host's own account, for the account-level rollup label).
function isValidSubject(value: unknown): value is string {
  return isAtUri(value) || isDid(value);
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
