# Rabble atproto labeler

A small, self-contained Cloudflare Worker that runs Rabble's own atproto
labeler. It is a **separate Worker** from the main app — it has its own D1
database and its own domain.

The labeler's identity is a dedicated Bluesky account (a `did:plc` DID, e.g.
`@labels.rabble.radio`). Its public key and service endpoint live in that
account's DID document (managed via the PLC), so this Worker only needs the
private key and the DID at runtime. See [`docs/LABELER.md`](../docs/LABELER.md)
for the full owner setup runbook.

It serves:

- `GET /xrpc/com.atproto.label.queryLabels` — pull labels by AT-URI pattern
- `GET /xrpc/com.atproto.label.subscribeLabels` — SSE stream of new labels
- `POST /admin/labels` — emit a new label (gated by `LABELER_ADMIN_TOKEN`)
- `GET /healthz` — liveness / provisioning status

Labels are signed with a **secp256k1** key (one of the two key types atproto
accepts, alongside P-256). The signature is the 64-byte compact ECDSA form
(low-S) over the SHA-256 of the label's DRISL (deterministic CBOR) encoding.

Until the key material is provisioned, the label endpoints return `503` and
the labeler is effectively **off**. `/healthz` and `/` still respond (with a
`provisioned: false` status) so the service's state can be checked.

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
