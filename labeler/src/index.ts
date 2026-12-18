// Rabble atproto labeler — Cloudflare Worker entrypoint.
//
// A small, self-contained Worker that runs Rabble's own atproto labeler:
//   * serves the labeler's DID document at /.well-known/did.json
//   * serves the XRPC endpoints com.atproto.label.queryLabels and
//     com.atproto.label.subscribeLabels (SSE)
//   * issues (emits) new labels through an authenticated admin endpoint
//
// Until its Ed25519 key pair is provisioned as Worker secrets the labeler is
// "off": the label endpoints return 503 (only /healthz and / still respond).

import { importPrivateKey } from './ed25519.js';
import { buildDidDocument } from './did.js';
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
  /** PKCS#8 (base64) Ed25519 private key. Secret. */
  LABELER_PRIVATE_KEY?: string;
  /** Raw 32-byte Ed25519 public key (base64). Not secret, kept with the keys. */
  LABELER_PUBLIC_KEY?: string;
  /** Shared token authorising the label-creation endpoint. */
  LABELER_ADMIN_TOKEN?: string;
  /** Override the DID; defaults to did:web:<request host>. */
  LABELER_DID?: string;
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
  return Boolean(env.LABELER_PRIVATE_KEY && env.LABELER_PUBLIC_KEY);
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
  return `did:web:${new URL(request.url).host}`;
}

function serviceEndpoint(request: Request, env: LabelerEnv): string {
  if (env.LABELER_URL) return env.LABELER_URL.replace(/\/$/, '');
  const u = new URL(request.url);
  return `${u.protocol}//${u.host}`;
}

async function didDocumentResponse(request: Request, env: LabelerEnv): Promise<Response> {
  if (!isProvisioned(env)) return notProvisioned();
  const pubRaw = Uint8Array.from(atob(env.LABELER_PUBLIC_KEY as string), (c) =>
    c.charCodeAt(0),
  );
  const doc = buildDidDocument({
    did: didFor(request, env),
    publicKeyRaw: pubRaw,
    serviceEndpoint: serviceEndpoint(request, env),
  });
  return json(doc);
}

async function handleQueryLabels(request: Request, env: LabelerEnv): Promise<Response> {
  if (!isProvisioned(env)) return notProvisioned();

  const url = new URL(request.url);
  const patterns = collectPatterns(url);
  if (patterns.length === 0) {
    return json({ error: 'uriPatterns is required' }, 400);
  }
  const limit = clampInt(url.searchParams.get('limit'), 1, PAGE_LIMIT, 50);
  const cursorParam = url.searchParams.get('cursor');
  const cursor =
    cursorParam !== null && cursorParam !== '' ? Number(cursorParam) : undefined;

  const store = new LabelStore(env.DB);
  const { labels, cursor: nextCursor } = await store.query(patterns, limit, cursor);
  const did = didFor(request, env);
  return json(queryResponse(labels.map((l) => toAtprotoLabel(l, did)), nextCursor));
}

async function handleSubscribeLabels(request: Request, env: LabelerEnv): Promise<Response> {
  if (!isProvisioned(env)) return notProvisioned();

  const url = new URL(request.url);
  const cursorParam = url.searchParams.get('cursor');
  const startSeq = cursorParam !== null && cursorParam !== '' ? Number(cursorParam) : 0;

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

  let body: { src?: string; val?: string; cts?: string };
  try {
    body = (await request.json()) as { src?: string; val?: string; cts?: string };
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }
  if (!body.src || !body.val) {
    return json({ error: 'Both "src" (AT URI) and "val" are required' }, 400);
  }

  const privKey = await importPrivateKey(
    Uint8Array.from(atob(env.LABELER_PRIVATE_KEY as string), (c) => c.charCodeAt(0)),
  );
  const payload: LabelPayload = {
    src: body.src,
    val: body.val,
    cts: body.cts ?? new Date().toISOString(),
  };
  const sig = await signLabel(privKey, payload);

  const store = new LabelStore(env.DB);
  const seq = await store.add({
    src: body.src,
    val: body.val,
    cts: payload.cts,
    sig,
  });

  const did = didFor(request, env);
  return json(
    {
      seq,
      ...toAtprotoLabel({ seq, src: body.src, val: body.val, cts: payload.cts, sig }, did),
    },
    201,
  );
}

/**
 * The Worker entrypoint. Routes to the DID document, the two XRPC read
 * endpoints, the admin label-creation endpoint, and a health check.
 */
const worker = {
  async fetch(request: Request, env: LabelerEnv, _ctx: CtxLike): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'GET' || request.method === 'HEAD') {
      switch (path) {
        case '/.well-known/did.json':
        case '/.well-known/did':
          return didDocumentResponse(request, env);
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
              '/.well-known/did.json',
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Re-exported for tests and for consumers that want to verify a label directly
// against the labeler's public key.
export { verifyLabel };
export type { LabelPayload };
