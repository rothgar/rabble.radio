# Rabble atproto labeler

A small, self-contained Cloudflare Worker that runs Rabble's own atproto
labeler. It is a **separate Worker** from the main app — it has its own D1
database and its own domain.

The labeler's identity is a dedicated Bluesky account (a `did:plc` DID, e.g.
`@labeler.rabble.radio`). Its public key and service endpoint live in that
account's DID document (managed via the PLC), so this Worker only needs the
private key and the DID at runtime. See [`docs/LABELER.md`](../docs/LABELER.md)
for the full owner setup runbook.

It serves:

- `GET /xrpc/com.atproto.label.queryLabels` — pull labels by AT-URI pattern
- `GET /xrpc/com.atproto.label.subscribeLabels` — SSE stream of new labels
- `POST /admin/labels` — emit a new label (gated by `LABELER_ADMIN_TOKEN`)
- `GET /healthz` — liveness / provisioning status

> **Note on `subscribeLabels`:** the atproto spec describes this as a
> WebSocket stream of binary DRISL-CBOR frames. This Worker deliberately
> serves it as a Server-Sent Events (JSON text) stream instead — enough for a
> labeler that only ever appends labels, and simpler to run on a Worker (no
> WebSocket upgrade or binary framing). A spec-exact WebSocket/binary
> implementation is a documented follow-up, not a blocker for the labeler to
> issue and serve labels.

Labels are signed with a **secp256k1** key (one of the two key types atproto
accepts, alongside P-256). The signature is the 64-byte compact ECDSA form
(low-S) over the SHA-256 of the label's DRISL (deterministic CBOR) encoding.

Until the key material is provisioned, the label endpoints return `503` and
the labeler is effectively **off**. `/healthz` and `/` still respond (with a
`provisioned: false` status) so the service's state can be checked.

## Limits

The public read endpoints are bounded so anonymous callers can't drive D1 read
load or Worker time:

- `queryLabels` accepts at most **50** `uriPatterns` per request (more returns
  `400` before any query runs).
- `queryLabels` and `subscribeLabels` are rate limited to **60 requests per
  60 s per client IP** by the `RateLimiterDO` Durable Object (bound as
  `RATE_LIMITER` in `wrangler.jsonc`); over the limit returns `429`.

See [`docs/LABELER.md`](../docs/LABELER.md) for the full rationale and how to
tune the rate.

## Secrets / config

| Variable              | Value                                  | Secret? |
| --------------------- | -------------------------------------- | :-----: |
| `LABELER_PRIVATE_KEY` | base64 secp256k1 private scalar (32 B) |   yes   |
| `LABELER_DID`         | the account's `did:plc:…`             |   no    |
| `LABELER_ADMIN_TOKEN` | token authorising `POST /admin/labels` |   yes  |

Generate a key pair with:

```sh
node scripts/labeler-gen-keys.mjs
```
