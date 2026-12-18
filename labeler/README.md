# Rabble atproto labeler

A small, self-contained Cloudflare Worker that runs Rabble's own atproto
labeler. It is a **separate Worker** from the main app — it has its own D1
database, its own domain, and its own `did:web:` identity derived from its
hostname.

It serves:

- `GET /.well-known/did.json` — the labeler's DID Document (Ed25519 key + service)
- `GET /xrpc/com.atproto.label.queryLabels` — pull labels by AT-URI pattern
- `GET /xrpc/com.atproto.label.subscribeLabels` — SSE stream of new labels
- `POST /admin/labels` — emit a new label (gated by `LABELER_ADMIN_TOKEN`)
- `GET /healthz` — liveness / provisioning status

Until the Ed25519 key pair is provisioned as Worker secrets, the label
endpoints (DID document, `queryLabels`, `subscribeLabels`, `POST /admin/labels`)
return `503` and the labeler is effectively **off**. `/healthz` and `/` still
respond (with a `provisioned: false` status) so the service's state can be
checked.

## Secrets

| Secret                | Value                                                        |
| --------------------- | ------------------------------------------------------------ |
| `LABELER_PRIVATE_KEY` | Ed25519 private key, PKCS#8 DER, base64. **Secret.**         |
| `LABELER_PUBLIC_KEY`  | Ed25519 public key, raw 32 bytes, base64. (Not secret.)      |
| `LABELER_ADMIN_TOKEN` | Shared token authorising `POST /admin/labels`. **Secret.**   |

## Setup

1. Create the D1 database and note its id:

   ```sh
   wrangler d1 create rabble-labeler
   ```

   Paste the printed `database_id` into `wrangler.jsonc`.

2. Apply the schema:

   ```sh
   wrangler d1 migrations apply rabble-labeler --config labeler/wrangler.jsonc
   ```

3. Generate a key pair and set the secrets:

   ```sh
   node scripts/labeler-gen-keys.mjs
   wrangler secret put LABELER_PRIVATE_KEY --config labeler/wrangler.jsonc
   wrangler secret put LABELER_PUBLIC_KEY  --config labeler/wrangler.jsonc
   wrangler secret put LABELER_ADMIN_TOKEN --config labeler/wrangler.jsonc
   ```

4. Deploy:

   ```sh
   wrangler deploy --config labeler/wrangler.jsonc
   ```

The DID is `did:web:<hostname>` (e.g. `did:web:labeler.rabble.radio`), so the
Worker must be reachable at a stable hostname for the DID to resolve. Pin
`LABELER_DID` / `LABELER_URL` in `wrangler.jsonc` if you want to fix the
identity independent of the request host.
